import type { DeductionRule, MediaPlay } from '@aurboda/api-spec'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { DeductionEngineDeps, EnrichOptions, TimeRange } from './deduction-engine.ts'

import { inProcessUserRegex } from '../test/in-process-user-regex.ts'
import { auditError, auditWarn } from './audit-log.ts'
import {
  computeEnrichPatch,
  evaluateAllRules,
  evaluateRule,
  intersectTimeRanges,
  mergeRangesWithGap,
} from './deduction-engine.ts'
import { ruleTitleChange } from './deduction-title.ts'

vi.mock('./audit-log.ts', () => ({ auditError: vi.fn(), auditWarn: vi.fn() }))

const d = (h: number, m = 0) =>
  new Date(`2024-01-15T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`)

const makeDeps = (): DeductionEngineDeps => ({
  addActivityPeople: vi.fn().mockResolvedValue([]),
  deleteStaleRuleActivities: vi.fn().mockResolvedValue(0),
  enrichActivities: vi.fn().mockResolvedValue([]),
  getActivities: vi.fn().mockResolvedValue([]),
  findActivities: vi.fn().mockResolvedValue([]),
  findActivitiesByFeature: vi.fn().mockResolvedValue([]),
  getActivitiesWithData: vi.fn().mockResolvedValue([]),
  getActivityData: vi.fn().mockResolvedValue(null),
  getActivityFeatures: vi.fn().mockResolvedValue(null),
  getCategorisableActivities: vi.fn().mockResolvedValue([]),
  getEarliestActivityTime: vi.fn().mockResolvedValue(null),
  getEnrichTargets: vi.fn().mockResolvedValue([]),
  getLocationVisits: vi.fn().mockResolvedValue([]),
  getMediaPlays: vi.fn().mockResolvedValue([]),
  getRetypedByRule: vi.fn().mockResolvedValue([]),
  getScrobbles: vi.fn().mockResolvedValue([]),
  getScreentime: vi.fn().mockResolvedValue([]),
  insertActivity: vi.fn().mockResolvedValue({ changed: true, id: undefined }),
  insertRuleRun: vi.fn().mockResolvedValue(undefined),
  listLivePersonIds: vi.fn(async (_user: string, ids: string[]) => ids),
  patchActivityData: vi.fn().mockResolvedValue(true),
  retitleActivities: vi.fn().mockResolvedValue([]),
  retypeActivity: vi.fn().mockResolvedValue(true),
})

describe('intersectTimeRanges', () => {
  test('returns empty for non-overlapping ranges', () => {
    const a: TimeRange[] = [{ end: d(10), start: d(9) }]
    const b: TimeRange[] = [{ end: d(12), start: d(11) }]
    expect(intersectTimeRanges(a, b)).toEqual([])
  })

  test('returns overlap of two overlapping ranges', () => {
    const a: TimeRange[] = [{ end: d(11), start: d(9) }]
    const b: TimeRange[] = [{ end: d(12), start: d(10) }]
    expect(intersectTimeRanges(a, b)).toEqual([{ end: d(11), start: d(10) }])
  })

  test('returns empty for empty inputs', () => {
    expect(intersectTimeRanges([], [{ end: d(10), start: d(9) }])).toEqual([])
    expect(intersectTimeRanges([{ end: d(10), start: d(9) }], [])).toEqual([])
  })

  test('handles multiple overlapping ranges', () => {
    const a: TimeRange[] = [
      { end: d(10), start: d(8) },
      { end: d(15), start: d(13) },
    ]
    const b: TimeRange[] = [
      { end: d(11), start: d(9) },
      { end: d(14), start: d(12) },
    ]
    const result = intersectTimeRanges(a, b)
    expect(result).toEqual([
      { end: d(10), start: d(9) },
      { end: d(14), start: d(13) },
    ])
  })

  test('handles one range fully containing another', () => {
    const a: TimeRange[] = [{ end: d(12), start: d(8) }]
    const b: TimeRange[] = [{ end: d(11), start: d(9) }]
    expect(intersectTimeRanges(a, b)).toEqual([{ end: d(11), start: d(9) }])
  })

  test('handles touching but not overlapping ranges', () => {
    const a: TimeRange[] = [{ end: d(10), start: d(9) }]
    const b: TimeRange[] = [{ end: d(11), start: d(10) }]
    expect(intersectTimeRanges(a, b)).toEqual([])
  })
})

describe('mergeRangesWithGap', () => {
  test('returns empty for empty input', () => {
    expect(mergeRangesWithGap([], 0)).toEqual([])
  })

  test('returns single range unchanged', () => {
    const ranges: TimeRange[] = [{ end: d(10), start: d(9) }]
    expect(mergeRangesWithGap(ranges, 0)).toEqual(ranges)
  })

  test('merges ranges within gap', () => {
    const ranges: TimeRange[] = [
      { end: d(10), start: d(9) },
      { end: d(11, 30), start: d(10, 5) }, // 5 min gap
    ]
    const result = mergeRangesWithGap(ranges, 10 * 60 * 1000) // 10 min gap
    expect(result).toEqual([{ end: d(11, 30), start: d(9) }])
  })

  test('does not merge ranges beyond gap', () => {
    const ranges: TimeRange[] = [
      { end: d(10), start: d(9) },
      { end: d(12), start: d(11) }, // 1h gap
    ]
    const result = mergeRangesWithGap(ranges, 30 * 60 * 1000) // 30 min gap
    expect(result).toHaveLength(2)
  })
})

describe('evaluateRule', () => {
  const user = 'testuser'
  let deps: DeductionEngineDeps

  beforeEach(() => {
    deps = makeDeps()
  })

  const window = { end: d(23), start: d(0) }

  const makeRule = (overrides: Partial<DeductionRule> = {}): DeductionRule => ({
    conditions: [{ activity_type: 'sauna', kind: 'activity' }],
    enabled: true,
    id: 'rule-1',
    name: 'Sauna activity rule',
    output_activity_type: 'sauna',
    priority: 0,
    ...overrides,
  })

  test('creates activities from single activity condition', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    const { affected_ids } = await evaluateRule(user, makeRule(), window, deps)

    expect(affected_ids).toHaveLength(1)
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        activity_type: 'sauna',
        end_time: d(11),
        source: 'deduction-rule',
        start_time: d(10),
      }),
    )
  })

  test('creates no activities when condition returns empty', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([])

    const { affected_ids } = await evaluateRule(user, makeRule(), window, deps)
    expect(affected_ids).toHaveLength(0)
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('reports the id the insert returns when the activity already exists', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    vi.mocked(deps.insertActivity).mockResolvedValue({ changed: false, id: 'existing-id' })

    const { affected_ids } = await evaluateRule(user, makeRule(), window, deps)

    expect(affected_ids).toEqual(['existing-id'])
  })

  test('falls back to the generated id when the insert returns nothing', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    vi.mocked(deps.insertActivity).mockResolvedValue({ changed: true, id: undefined })

    const { affected_ids } = await evaluateRule(user, makeRule(), window, deps)

    const inserted = vi.mocked(deps.insertActivity).mock.calls[0][1]
    expect(affected_ids).toEqual([inserted.id])
  })

  test('intersects multiple conditions (AND)', async () => {
    const rule = makeRule({
      conditions: [
        { activity_type: 'meditation', kind: 'activity' },
        { activity_type: 'holosync', kind: 'activity' },
      ],
      output_activity_type: 'binaural_meditation',
    })

    // Meditation from 9-10, Holosync from 9:30-10:30
    vi.mocked(deps.getActivities).mockImplementation(async (_u, type) => {
      if (type === 'meditation') return [{ end: d(10), start: d(9) }]
      if (type === 'holosync') return [{ end: d(10, 30), start: d(9, 30) }]
      return []
    })

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(1)
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        activity_type: 'binaural_meditation',
        end_time: d(10),
        start_time: d(9, 30),
      }),
    )
  })

  test('returns empty when AND conditions do not overlap', async () => {
    const rule = makeRule({
      conditions: [
        { activity_type: 'meditation', kind: 'activity' },
        { activity_type: 'holosync', kind: 'activity' },
      ],
    })

    vi.mocked(deps.getActivities).mockImplementation(async (_u, type) => {
      if (type === 'meditation') return [{ end: d(10), start: d(9) }]
      if (type === 'holosync') return [{ end: d(12), start: d(11) }]
      return []
    })

    const { affected_ids } = await evaluateRule(user, rule, window, deps)
    expect(affected_ids).toHaveLength(0)
  })

  test('applies merge_gap_seconds to coalesce nearby ranges', async () => {
    const rule = makeRule({ merge_gap_seconds: 600 }) // 10 min gap

    // Two activity occurrences 5 min apart
    vi.mocked(deps.getActivities).mockResolvedValue([
      { end: d(10), start: d(9) },
      { end: d(10, 30), start: d(10, 5) },
    ])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(1) // Merged into one
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        end_time: d(10, 30),
        start_time: d(9),
      }),
    )
  })

  test('stores rule_id and rule_name in activity data', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    await evaluateRule(user, makeRule(), window, deps)

    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        data: { rule_id: 'rule-1', rule_name: 'Sauna activity rule' },
      }),
    )
  })

  test('merges output_data into created activity data', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    const rule = makeRule({ output_data: { device: 'spanda', display: 'external_monitor' } })
    await evaluateRule(user, rule, window, deps)

    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        data: {
          device: 'spanda',
          display: 'external_monitor',
          rule_id: 'rule-1',
          rule_name: 'Sauna activity rule',
        },
      }),
    )
  })

  test('resolves activity_data condition with eq operator', async () => {
    const rule = makeRule({
      conditions: [
        {
          activity_type: 'computer_active',
          field: 'display',
          kind: 'activity_data',
          operator: 'eq',
          value: 'external',
        },
      ],
    })

    vi.mocked(deps.getActivitiesWithData).mockResolvedValue([{ end: d(11), start: d(10) }])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)
    expect(affected_ids).toHaveLength(1)
    expect(deps.getActivitiesWithData).toHaveBeenCalledWith(
      user,
      'computer_active',
      'display',
      'eq',
      'external',
      window,
    )
  })

  test('resolves activity_data condition with not_exists operator', async () => {
    const rule = makeRule({
      conditions: [{ activity_type: 'sex', field: 'partner', kind: 'activity_data', operator: 'not_exists' }],
    })

    vi.mocked(deps.getActivitiesWithData).mockResolvedValue([{ end: d(11), start: d(10) }])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)
    expect(affected_ids).toHaveLength(1)
    expect(deps.getActivitiesWithData).toHaveBeenCalledWith(
      user,
      'sex',
      'partner',
      'not_exists',
      undefined,
      window,
    )
  })

  test('resolves location condition', async () => {
    const rule = makeRule({
      conditions: [{ kind: 'location', location_name: 'Hokos' }],
    })

    vi.mocked(deps.getLocationVisits).mockResolvedValue([{ end: d(18), start: d(8) }])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)
    expect(affected_ids).toHaveLength(1)
    expect(deps.getLocationVisits).toHaveBeenCalledWith(user, 'Hokos', window)
  })

  test('enrich mode calls enrichActivities instead of insertActivity', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    vi.mocked(deps.enrichActivities).mockResolvedValue(['activity-1'])

    const rule = makeRule({
      mode: 'enrich',
      output_activity_type: 'sex',
      output_data: { partner: 'Sara' },
    })

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toEqual(['activity-1'])
    expect(deps.enrichActivities).toHaveBeenCalledWith(
      user,
      'sex',
      [{ end: d(11), start: d(10) }],
      { partner: 'Sara' },
      'rule-1',
      undefined,
    )
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('dry-run in create mode returns count without creating', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([
      { end: d(11), start: d(10) },
      { end: d(15), start: d(14) },
    ])

    const { affected_ids, would_affect } = await evaluateRule(user, makeRule(), window, deps, true)

    expect(would_affect).toBe(2)
    expect(affected_ids).toHaveLength(0)
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('dry-run in enrich mode returns count without enriching', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    const rule = makeRule({
      mode: 'enrich',
      output_activity_type: 'sex',
      output_data: { partner: 'Sara' },
    })

    const { affected_ids, would_affect } = await evaluateRule(user, rule, window, deps, true)

    expect(would_affect).toBe(1)
    expect(affected_ids).toHaveLength(0)
    expect(deps.enrichActivities).not.toHaveBeenCalled()
  })

  test('resolves scrobble condition and creates activities', async () => {
    const rule = makeRule({
      conditions: [
        {
          artist: ['Holosync'],
          duration_seconds: 1800,
          kind: 'scrobble' as const,
          match_mode: 'exact' as const,
        },
      ],
      output_activity_type: 'holosync',
    })

    vi.mocked(deps.getScrobbles).mockResolvedValue([{ end: d(10, 30), start: d(10) }])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(1)
    expect(deps.getScrobbles).toHaveBeenCalledWith(user, ['Holosync'], undefined, 'exact', 1800, window)
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        activity_type: 'holosync',
        end_time: d(10, 30),
        start_time: d(10),
      }),
    )
  })

  test('resolves scrobble condition with track and contains mode', async () => {
    const rule = makeRule({
      conditions: [
        {
          duration_seconds: 240,
          kind: 'scrobble' as const,
          match_mode: 'contains' as const,
          track: 'Warmup',
        },
      ],
      output_activity_type: 'vocal_training',
    })

    vi.mocked(deps.getScrobbles).mockResolvedValue([
      { end: d(9, 4), start: d(9) },
      { end: d(9, 8), start: d(9, 4) },
    ])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(2)
    expect(deps.getScrobbles).toHaveBeenCalledWith(user, undefined, 'Warmup', 'contains', 240, window)
  })

  test('scrobble condition combined with activity condition (AND)', async () => {
    const rule = makeRule({
      conditions: [
        { activity_type: 'meditation', kind: 'activity' },
        {
          artist: ['Holosync'],
          duration_seconds: 1800,
          kind: 'scrobble' as const,
          match_mode: 'exact' as const,
        },
      ],
      output_activity_type: 'holosync',
    })

    // Meditation 9-10, holosync scrobble 9:15-9:45
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(10), start: d(9) }])
    vi.mocked(deps.getScrobbles).mockResolvedValue([{ end: d(9, 45), start: d(9, 15) }])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(1)
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        activity_type: 'holosync',
        end_time: d(9, 45),
        start_time: d(9, 15),
      }),
    )
  })

  test('scrobble condition returns empty when no scrobbles match', async () => {
    const rule = makeRule({
      conditions: [
        {
          artist: ['Nonexistent'],
          duration_seconds: 240,
          kind: 'scrobble' as const,
          match_mode: 'exact' as const,
        },
      ],
    })

    vi.mocked(deps.getScrobbles).mockResolvedValue([])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)
    expect(affected_ids).toHaveLength(0)
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('scrobble condition defaults match_mode to exact when omitted', async () => {
    const rule = makeRule({
      conditions: [
        {
          artist: ['Artist'],
          duration_seconds: 210,
          kind: 'scrobble' as const,
          match_mode: undefined as unknown as 'exact',
        },
      ],
      output_activity_type: 'test',
    })

    vi.mocked(deps.getScrobbles).mockResolvedValue([{ end: d(10, 30), start: d(10) }])

    await evaluateRule(user, rule, window, deps)

    expect(deps.getScrobbles).toHaveBeenCalledWith(user, ['Artist'], undefined, 'exact', 210, window)
  })

  test('scrobble condition with merge_gap_seconds coalesces nearby ranges', async () => {
    const rule = makeRule({
      conditions: [
        {
          artist: ['Vocal Coach'],
          duration_seconds: 240,
          kind: 'scrobble' as const,
          match_mode: 'exact' as const,
        },
      ],
      merge_gap_seconds: 600, // 10 min gap
      output_activity_type: 'vocal_training',
    })

    // Two scrobbles 5 min apart → should merge into one
    vi.mocked(deps.getScrobbles).mockResolvedValue([
      { end: d(9, 4), start: d(9) },
      { end: d(9, 13), start: d(9, 9) }, // 5 min gap from first end
    ])

    const { affected_ids } = await evaluateRule(user, rule, window, deps)

    expect(affected_ids).toHaveLength(1) // Merged into one
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        end_time: d(9, 13),
        start_time: d(9),
      }),
    )
  })
})

describe('evaluateAllRules', () => {
  const user = 'testuser'
  let deps: DeductionEngineDeps
  const window = { end: d(23), start: d(0) }

  beforeEach(() => {
    deps = makeDeps()
  })

  test('evaluates rules in priority order', async () => {
    const callOrder: string[] = []

    // Priority 1 rule depends on priority 0 output
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-0',
        name: 'Base rule',
        output_activity_type: 'sauna',
        priority: 0,
      },
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        name: 'Chained rule',
        output_activity_type: 'wellness_session',
        priority: 1,
      },
    ]

    // Track evaluation order via insertRuleRun calls
    vi.mocked(deps.insertRuleRun).mockImplementation(async (_u, run) => {
      callOrder.push(run.rule_id)
    })

    // Activity resolver returns data for the base rule
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    await evaluateAllRules(user, rules, window, deps)

    expect(callOrder).toEqual(['rule-0', 'rule-1'])
  })

  test('returns aggregate counts', async () => {
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        name: 'Rule 1',
        output_activity_type: 'sauna',
        priority: 0,
      },
    ]

    vi.mocked(deps.getActivities).mockResolvedValue([
      { end: d(11), start: d(10) },
      { end: d(15), start: d(14) },
    ])

    const result = await evaluateAllRules(user, rules, window, deps)

    expect(result.rules_evaluated).toBe(1)
    expect(result.activities_created).toBe(2)
  })

  test('counts only the inserts that changed something, but keeps every id for the stale cleanup', async () => {
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        name: 'Rule 1',
        output_activity_type: 'sauna',
        priority: 0,
      },
    ]

    vi.mocked(deps.getActivities).mockResolvedValue([
      { end: d(11), start: d(10) },
      { end: d(15), start: d(14) },
    ])
    vi.mocked(deps.insertActivity)
      .mockResolvedValueOnce({ changed: true, id: 'new-id' })
      .mockResolvedValueOnce({ changed: false, id: 'existing-id' })

    const result = await evaluateAllRules(user, rules, window, deps)

    expect(result.activities_created).toBe(1)
    expect(deps.insertRuleRun).toHaveBeenCalledWith(user, expect.objectContaining({ activities_created: 1 }))
    expect(deps.deleteStaleRuleActivities).toHaveBeenCalledWith(user, 'rule-1', window.start, window.end, [
      'new-id',
      'existing-id',
    ])
  })

  test('cleans up stale activities after evaluation', async () => {
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        name: 'Rule 1',
        output_activity_type: 'sauna',
        priority: 0,
      },
    ]

    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])

    await evaluateAllRules(user, rules, window, deps)

    expect(deps.deleteStaleRuleActivities).toHaveBeenCalledWith(
      user,
      'rule-1',
      window.start,
      window.end,
      expect.any(Array),
    )
  })

  test('keeps the existing activity when a re-evaluation upserts onto it', async () => {
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        name: 'Rule 1',
        output_activity_type: 'sauna',
        priority: 0,
      },
    ]

    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    vi.mocked(deps.insertActivity).mockResolvedValue({ changed: false, id: 'existing-id' })

    await evaluateAllRules(user, rules, window, deps)

    expect(deps.deleteStaleRuleActivities).toHaveBeenCalledWith(user, 'rule-1', window.start, window.end, [
      'existing-id',
    ])
  })

  test('does not clean up stale activities for enrich mode rules', async () => {
    const rules: DeductionRule[] = [
      {
        conditions: [{ activity_type: 'sauna', kind: 'activity' }],
        enabled: true,
        id: 'rule-1',
        mode: 'enrich',
        name: 'Enrich rule',
        output_activity_type: 'sex',
        output_data: { partner: 'Sara' },
        priority: 0,
      },
    ]

    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    vi.mocked(deps.enrichActivities).mockResolvedValue(['a1'])

    await evaluateAllRules(user, rules, window, deps)

    expect(deps.deleteStaleRuleActivities).not.toHaveBeenCalled()
  })
})

describe('media conditions and play-title enrichment', () => {
  const user = 'testuser'
  const window = { end: d(23), start: d(0) }
  let deps: DeductionEngineDeps

  const play = (overrides: Partial<MediaPlay> = {}): MediaPlay => ({
    album: '',
    artist: '',
    device: 'laptop',
    ended_at: d(10, 32).toISOString(),
    id: 'p1',
    kind: null,
    max_position_secs: 1800,
    played_ratio: 0.95,
    played_secs: 1710,
    player: 'firefox',
    seek_count: 0,
    source: 'mpris',
    started_at: d(10, 2).toISOString(),
    title: 'Yin Yoga for Healthy Hips with Meagan — True Naked Yoga',
    track_secs: 1800,
    url: 'https://www.truenakedyoga.com/videos/yin-hips',
    ...overrides,
  })

  const skim = play({
    ended_at: d(12, 1).toISOString(),
    id: 'skim',
    played_ratio: 40 / 1800,
    played_secs: 40,
    started_at: d(12).toISOString(),
    title: 'Power Yoga — True Naked Yoga',
  })

  const yogaRule = (overrides: Partial<DeductionRule> = {}): DeductionRule => ({
    conditions: [
      { activity_type: 'yoga', kind: 'activity' },
      {
        kind: 'media',
        match_mode: 'contains',
        min_played_ratio: 0.8,
        min_played_secs: 600,
        url_host: ['truenakedyoga.com'],
      },
    ],
    enabled: true,
    id: 'rule-1',
    mode: 'enrich',
    name: 'Yoga session name',
    output_activity_type: 'yoga',
    output_media_field: { field: 'session_name', strip_pattern: '\\s*—\\s*True Naked Yoga$' },
    priority: 0,
    ...overrides,
  })

  const yogaSpan = { end: d(10, 35), start: d(10) }

  interface StoredActivity {
    id: string
    span: TimeRange
    data: Record<string, unknown>
  }

  const stored = (data: Record<string, unknown> = {}): StoredActivity[] => [
    { data, id: 'a1', span: yogaSpan },
  ]

  /** Mirrors the DB-backed enrichActivities over an in-memory list. */
  const inMemoryEnrich =
    (activities: StoredActivity[]): DeductionEngineDeps['enrichActivities'] =>
    async (_user, _type, ranges, data, ruleId, options: EnrichOptions = {}) => {
      const ids: string[] = []
      for (const activity of activities) {
        if (!ranges.some((r) => r.start < activity.span.end && r.end > activity.span.start)) continue
        const merged = options.dataFor ? { ...data, ...options.dataFor(activity.span) } : data
        const patch = computeEnrichPatch(activity.data, merged, ruleId, options.overwriteKeys)
        if (!patch) continue
        activity.data = { ...activity.data, ...patch }
        ids.push(activity.id)
      }
      return ids
    }

  beforeEach(() => {
    deps = makeDeps()
    vi.mocked(deps.getActivities).mockResolvedValue([yogaSpan])
  })

  test('media condition resolves to the ranges of matching plays', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play(), skim])
    const rule = yogaRule({
      conditions: [
        { kind: 'media', match_mode: 'contains', min_played_secs: 600, url_host: ['truenakedyoga.com'] },
      ],
      mode: undefined,
      output_media_field: undefined,
    })

    await evaluateRule(user, rule, window, deps)

    expect(deps.getMediaPlays).toHaveBeenCalledWith(user, window)
    expect(deps.insertActivity).toHaveBeenCalledTimes(1)
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ end_time: d(10, 32), start_time: d(10, 2) }),
    )
  })

  test('writes the stripped play title onto the overlapping activity', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
    const activities = stored()
    deps.enrichActivities = vi.fn(inMemoryEnrich(activities))

    const { affected_ids } = await evaluateRule(user, yogaRule(), window, deps)

    expect(affected_ids).toEqual(['a1'])
    expect(activities[0].data).toEqual({
      _enriched_by: 'rule-1',
      _enriched_values: { session_name: 'Yin Yoga for Healthy Hips with Meagan' },
      session_name: 'Yin Yoga for Healthy Hips with Meagan',
    })
  })

  test('a strip pattern that takes too long fails the rule and writes nothing', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
    deps.userRegex = {
      ...inProcessUserRegex,
      stripMatches: async (_user, _pattern, strings) => ({ failed: 'timeout', strings: [...strings] }),
    }

    await evaluateAllRules(user, [yogaRule()], window, deps)

    expect(deps.enrichActivities).not.toHaveBeenCalled()
    expect(auditError).toHaveBeenCalledWith(
      user,
      'deduction',
      'Rule "Yoga session name" failed to evaluate',
      { error: 'strip_pattern took too long on the play titles', rule_id: 'rule-1' },
    )
  })

  test('a skim does not enrich', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(12, 30), start: d(12) }])
    vi.mocked(deps.getMediaPlays).mockResolvedValue([skim])

    const { affected_ids } = await evaluateRule(user, yogaRule(), window, deps)

    expect(affected_ids).toEqual([])
    expect(deps.enrichActivities).not.toHaveBeenCalled()
  })

  test('the longest of several plays wins', async () => {
    const short = play({
      ended_at: d(10, 12).toISOString(),
      id: 'short',
      played_secs: 610,
      started_at: d(10, 1).toISOString(),
      title: 'Short Flow — True Naked Yoga',
    })
    const long = play({ id: 'long', played_secs: 1200, started_at: d(10, 13).toISOString() })
    vi.mocked(deps.getMediaPlays).mockResolvedValue([short, long])
    const activities = stored()
    deps.enrichActivities = vi.fn(inMemoryEnrich(activities))

    await evaluateRule(user, yogaRule(), window, deps)

    expect(activities[0].data.session_name).toBe('Yin Yoga for Healthy Hips with Meagan')
  })

  test('re-running after the strip pattern changes overwrites the value the rule wrote', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
    const activities = stored()
    deps.enrichActivities = vi.fn(inMemoryEnrich(activities))

    await evaluateRule(user, yogaRule({ output_media_field: { field: 'session_name' } }), window, deps)
    expect(activities[0].data.session_name).toBe('Yin Yoga for Healthy Hips with Meagan — True Naked Yoga')

    const again = await evaluateRule(user, yogaRule(), window, deps)
    expect(again.affected_ids).toEqual(['a1'])
    expect(activities[0].data.session_name).toBe('Yin Yoga for Healthy Hips with Meagan')

    const unchanged = await evaluateRule(user, yogaRule(), window, deps)
    expect(unchanged.affected_ids).toEqual([])
  })

  test('does not overwrite a value someone else set', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
    const activities = stored({ session_name: 'Hips' })
    deps.enrichActivities = vi.fn(inMemoryEnrich(activities))

    const { affected_ids } = await evaluateRule(user, yogaRule(), window, deps)

    expect(affected_ids).toEqual([])
    expect(activities[0].data).toEqual({ session_name: 'Hips' })
  })

  test('fetches media plays once per rule evaluation', async () => {
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
    deps.enrichActivities = vi.fn(inMemoryEnrich(stored()))

    await evaluateRule(user, yogaRule(), window, deps)

    expect(deps.getMediaPlays).toHaveBeenCalledTimes(1)
  })

  test('dry-run counts target activities that would get a value', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([yogaSpan, { end: d(12, 30), start: d(12) }])
    vi.mocked(deps.getMediaPlays).mockResolvedValue([play(), skim])

    const { would_affect } = await evaluateRule(user, yogaRule(), window, deps, true)

    expect(would_affect).toBe(1)
    expect(deps.enrichActivities).not.toHaveBeenCalled()
  })

  describe('output_title_field', () => {
    interface TitledStoredActivity extends StoredActivity {
      title?: string
    }

    /** Mirrors the DB-backed retitleActivities over the same in-memory list. */
    const inMemoryRetitle =
      (activities: TitledStoredActivity[]): DeductionEngineDeps['retitleActivities'] =>
      async (_user, _type, ranges, field, ruleId, dryRun = false) => {
        const ids: string[] = []
        for (const activity of activities) {
          if (!ranges.some((r) => r.start < activity.span.end && r.end > activity.span.start)) continue
          const change = ruleTitleChange(activity, field, ruleId, ['Yoga'])
          if (!change) continue
          if (!dryRun) {
            activity.title = change.title
            activity.data = { ...activity.data, ...change.data }
          }
          ids.push(activity.id)
        }
        return ids
      }

    const titled = (data: Record<string, unknown> = {}): TitledStoredActivity[] => [
      { data, id: 'a1', span: yogaSpan, title: 'Yoga' },
    ]

    test('the title step runs only when output_title_field is set', async () => {
      vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
      deps.enrichActivities = vi.fn(inMemoryEnrich(stored()))

      await evaluateRule(user, yogaRule(), window, deps)

      expect(deps.retitleActivities).not.toHaveBeenCalled()
    })

    test('titles the activity from the field the same pass wrote', async () => {
      vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
      const activities = titled()
      deps.enrichActivities = vi.fn(inMemoryEnrich(activities))
      deps.retitleActivities = vi.fn(inMemoryRetitle(activities))

      const { affected_ids } = await evaluateRule(
        user,
        yogaRule({ output_title_field: 'session_name' }),
        window,
        deps,
      )

      expect(affected_ids).toEqual(['a1'])
      expect(activities[0].title).toBe('Yin Yoga for Healthy Hips with Meagan')
      expect(deps.retitleActivities).toHaveBeenCalledWith(
        user,
        'yoga',
        [{ end: d(10, 32), start: d(10, 2) }],
        'session_name',
        'rule-1',
        false,
      )
    })

    test('affected ids are the union of both steps', async () => {
      vi.mocked(deps.getMediaPlays).mockResolvedValue([play()])
      vi.mocked(deps.enrichActivities).mockResolvedValue(['a1', 'a2'])
      vi.mocked(deps.retitleActivities).mockResolvedValue(['a2', 'a3'])

      const { affected_ids, would_affect } = await evaluateRule(
        user,
        yogaRule({ output_title_field: 'session_name' }),
        window,
        deps,
      )

      expect(affected_ids).toEqual(['a1', 'a2', 'a3'])
      expect(would_affect).toBe(3)
    })

    test('works on a rule with nothing but the title field', async () => {
      const activities = titled({ session_name: 'Hips' })
      deps.enrichActivities = vi.fn(inMemoryEnrich(activities))
      deps.retitleActivities = vi.fn(inMemoryRetitle(activities))
      const rule = yogaRule({
        conditions: [{ activity_type: 'yoga', kind: 'activity' }],
        output_media_field: undefined,
        output_title_field: 'session_name',
      })

      const { affected_ids } = await evaluateRule(user, rule, window, deps)

      expect(affected_ids).toEqual(['a1'])
      expect(activities[0]).toMatchObject({ data: { session_name: 'Hips' }, title: 'Hips' })
    })

    test('dry-run counts titles without writing and does not double-count', async () => {
      const activities = titled({ session_name: 'Hips' })
      deps.retitleActivities = vi.fn(inMemoryRetitle(activities))
      const rule = yogaRule({
        conditions: [{ activity_type: 'yoga', kind: 'activity' }],
        output_data: { style: 'yin' },
        output_media_field: undefined,
        output_title_field: 'session_name',
      })

      const { affected_ids, would_affect } = await evaluateRule(user, rule, window, deps, true)

      expect(would_affect).toBe(1)
      expect(affected_ids).toEqual([])
      expect(activities[0].title).toBe('Yoga')
      expect(deps.enrichActivities).not.toHaveBeenCalled()
      expect(deps.retitleActivities).toHaveBeenCalledWith(
        user,
        'yoga',
        [yogaSpan],
        'session_name',
        'rule-1',
        true,
      )
    })

    test('dry-run of a title-only rule counts only the activities that would be retitled', async () => {
      vi.mocked(deps.getActivities).mockResolvedValue([yogaSpan, { end: d(12, 30), start: d(12) }])
      vi.mocked(deps.retitleActivities).mockResolvedValue([])
      const rule = yogaRule({
        conditions: [{ activity_type: 'yoga', kind: 'activity' }],
        output_media_field: undefined,
        output_title_field: 'session_name',
      })

      const { would_affect } = await evaluateRule(user, rule, window, deps, true)

      expect(would_affect).toBe(0)
    })
  })
})

describe('retype mode', () => {
  const user = 'testuser'
  const window = { end: d(23), start: d(0) }
  const target = { activity_type: 'other_workout', kind: 'activity' as const, title: 'sex' }
  const retypeRule: DeductionRule = {
    conditions: [target],
    enabled: true,
    id: 'rule-retype',
    mode: 'retype',
    name: 'Sex from Garmin',
    output_activity_type: 'sex',
    priority: 0,
  }
  let deps: DeductionEngineDeps

  beforeEach(() => {
    deps = makeDeps()
  })

  test('retypes the activities the activity condition matches', async () => {
    vi.mocked(deps.findActivities).mockResolvedValue([
      { end: d(21, 30), id: 'a1', start: d(20, 50) },
      { end: d(23), id: 'a2', start: d(22) },
    ])

    const result = await evaluateRule(user, retypeRule, window, deps)

    expect(result.affected_ids).toEqual(['a1', 'a2'])
    expect(deps.findActivities).toHaveBeenCalledWith(user, target, window)
    expect(deps.findActivities).toHaveBeenCalledWith(user, target, window, 'sex')
    expect(deps.retypeActivity).toHaveBeenCalledWith(user, 'a1', {
      activity_type: 'sex',
      output_data: undefined,
      rule_id: 'rule-retype',
      title: undefined,
    })
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('only retypes activities overlapping the other conditions', async () => {
    vi.mocked(deps.findActivities).mockResolvedValue([
      { end: d(11), id: 'at-home', start: d(10) },
      { end: d(15), id: 'elsewhere', start: d(14) },
    ])
    vi.mocked(deps.getLocationVisits).mockResolvedValue([{ end: d(12), start: d(9) }])
    const rule: DeductionRule = {
      ...retypeRule,
      conditions: [target, { kind: 'location', location_name: 'Home' }],
      output_title: 'Sex',
    }

    const result = await evaluateRule(user, rule, window, deps)

    expect(result.affected_ids).toEqual(['at-home'])
    expect(deps.retypeActivity).toHaveBeenCalledWith(
      user,
      'at-home',
      expect.objectContaining({ title: 'Sex' }),
    )
  })

  test('dry run counts without retyping', async () => {
    vi.mocked(deps.findActivities).mockResolvedValue([{ end: d(11), id: 'a1', start: d(10) }])

    const result = await evaluateRule(user, retypeRule, window, deps, true)

    expect(result.would_affect).toBe(1)
    expect(deps.retypeActivity).not.toHaveBeenCalled()
  })

  test('leaves out activities that failed to retype', async () => {
    vi.mocked(deps.findActivities).mockResolvedValue([
      { end: d(11), id: 'a1', start: d(10) },
      { end: d(13), id: 'a2', start: d(12) },
    ])
    vi.mocked(deps.retypeActivity).mockImplementation(async (_u, id) => id === 'a2')

    expect((await evaluateRule(user, retypeRule, window, deps)).affected_ids).toEqual(['a2'])
  })

  test('does nothing without exactly one activity condition', async () => {
    vi.mocked(deps.findActivities).mockResolvedValue([{ end: d(11), id: 'a1', start: d(10) }])
    const rule: DeductionRule = {
      ...retypeRule,
      conditions: [target, { activity_type: 'walking', kind: 'activity' }],
    }

    expect((await evaluateRule(user, rule, window, deps)).affected_ids).toEqual([])
    expect(deps.retypeActivity).not.toHaveBeenCalled()
  })

  test('does not delete stale rule activities', async () => {
    await evaluateAllRules(user, [retypeRule], window, deps)
    expect(deps.deleteStaleRuleActivities).not.toHaveBeenCalled()
  })

  test('an activity condition without title or data filters uses the plain type lookup', async () => {
    vi.mocked(deps.getActivities).mockResolvedValue([{ end: d(11), start: d(10) }])
    const rule: DeductionRule = {
      conditions: [{ activity_type: 'sauna', kind: 'activity' }],
      enabled: true,
      id: 'r',
      name: 'Sauna',
      output_activity_type: 'wellness',
      priority: 0,
    }

    await evaluateRule(user, rule, window, deps)

    expect(deps.getActivities).toHaveBeenCalled()
    expect(deps.findActivities).not.toHaveBeenCalled()
  })
})

describe('computeEnrichPatch', () => {
  test('fills missing keys and records provenance', () => {
    expect(computeEnrichPatch({ a: 1 }, { a: 2, b: 3 }, 'r')).toEqual({ _enriched_by: 'r', b: 3 })
  })

  test('returns null when nothing changes', () => {
    expect(computeEnrichPatch({ a: 1 }, { a: 2 }, 'r')).toBeNull()
    expect(
      computeEnrichPatch({ _enriched_by: 'r', _enriched_values: { a: 1 }, a: 1 }, { a: 1 }, 'r', ['a']),
    ).toBeNull()
  })

  test('a filled overwrite key records the value the rule wrote', () => {
    expect(computeEnrichPatch({}, { a: 1, b: 2 }, 'r', ['a'])).toEqual({
      _enriched_by: 'r',
      _enriched_values: { a: 1 },
      a: 1,
      b: 2,
    })
  })

  test('an overwrite key still holding the rule’s value is replaced', () => {
    expect(
      computeEnrichPatch({ _enriched_by: 'r', _enriched_values: { a: 1 }, a: 1 }, { a: 2 }, 'r', ['a']),
    ).toEqual({ _enriched_by: 'r', _enriched_values: { a: 2 }, a: 2 })
  })

  test('an overwrite key edited since the rule wrote it is kept', () => {
    expect(
      computeEnrichPatch({ _enriched_by: 'r', _enriched_values: { a: 1 }, a: 'typed' }, { a: 2 }, 'r', ['a']),
    ).toBeNull()
  })

  test('without a record, a matching value is adopted and a differing one is kept', () => {
    expect(computeEnrichPatch({ _enriched_by: 'r', a: 1 }, { a: 1 }, 'r', ['a'])).toEqual({
      _enriched_by: 'r',
      _enriched_values: { a: 1 },
    })
    expect(computeEnrichPatch({ _enriched_by: 'r', a: 'typed' }, { a: 2 }, 'r', ['a'])).toBeNull()
  })

  test('overwrite keys are never replaced when another rule owns the enrichment', () => {
    expect(
      computeEnrichPatch({ _enriched_by: 'other', _enriched_values: { a: 1 }, a: 1 }, { a: 2 }, 'r', ['a']),
    ).toBeNull()
  })

  test('taking over from another rule drops its record', () => {
    expect(
      computeEnrichPatch({ _enriched_by: 'other', _enriched_values: { a: 1 }, a: 1 }, { b: 2 }, 'r', ['a']),
    ).toEqual({ _enriched_by: 'r', _enriched_values: {}, b: 2 })
  })

  test('static keys are never overwritten, even when owned', () => {
    expect(computeEnrichPatch({ _enriched_by: 'r', a: 1 }, { a: 2 }, 'r')).toBeNull()
  })
})

describe('output_category', () => {
  let deps: DeductionEngineDeps
  const window = { end: d(23), start: d(0) }
  const lowHrRule: DeductionRule = {
    conditions: [
      {
        activity_type: 'running',
        feature: 'low_hr_fraction',
        kind: 'activity_feature',
        operator: 'gte',
        value: 0.85,
      },
    ],
    enabled: true,
    id: 'rule-low-hr',
    mode: 'enrich',
    name: 'Low-HR run',
    output_activity_type: 'running',
    output_category: 'low_hr',
    priority: 0,
  }
  const run = (id: string, h: number, data: Record<string, unknown> | null = null, primary = true) => ({
    data,
    end: d(h, 45),
    id,
    primary,
    start: d(h),
  })

  beforeEach(() => {
    deps = makeDeps()
  })

  test('the activity_feature condition resolves to the matched activities', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([run('a', 8)])

    await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.findActivitiesByFeature).toHaveBeenCalledWith('user', lowHrRule.conditions[0], window)
    expect(deps.getCategorisableActivities).toHaveBeenCalledWith('user', 'running', 'rule-low-hr', window)
  })

  test('adds the category with reasons to matched runs and removes it from runs no longer matched', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([
      run('a', 8),
      run('b', 12, { run_categories: [{ category: 'low_hr', reasons: [], rule_id: 'rule-low-hr' }] }),
      run('c', 16),
    ])
    vi.mocked(deps.getActivityFeatures).mockResolvedValue({ low_hr_fraction: 0.9 } as never)

    const result = await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.getActivityFeatures).toHaveBeenCalledExactlyOnceWith('user', 'a')
    expect(deps.patchActivityData).toHaveBeenCalledWith(
      'user',
      'a',
      {
        run_categories: [
          {
            category: 'low_hr',
            reasons: ['time at or below the low-HR ceiling 90.0% ≥ 85.0%'],
            rule_id: 'rule-low-hr',
          },
        ],
      },
      undefined,
    )
    expect(deps.patchActivityData).toHaveBeenCalledWith('user', 'b', { run_categories: [] }, [
      { category: 'low_hr', reasons: [], rule_id: 'rule-low-hr' },
    ])
    expect(deps.patchActivityData).toHaveBeenCalledTimes(2)
    expect(result.affected_ids.sort()).toEqual(['a', 'b'])
  })

  test('with no match in the window, still removes its category', async () => {
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([
      run('b', 12, { run_categories: [{ category: 'low_hr', reasons: [], rule_id: 'rule-low-hr' }] }),
    ])

    const result = await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.patchActivityData).toHaveBeenCalledExactlyOnceWith('user', 'b', { run_categories: [] }, [
      { category: 'low_hr', reasons: [], rule_id: 'rule-low-hr' },
    ])
    expect(result.activities_created).toBe(1)
  })

  test('a row that is not primary never gets the category and loses its old entry', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    const old = { category: 'low_hr', reasons: [], rule_id: 'rule-low-hr' }
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([
      run('synced', 8, null, false),
      run('synced-old', 8, { run_categories: [old] }, false),
    ])

    await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.getActivityFeatures).not.toHaveBeenCalled()
    expect(deps.patchActivityData).toHaveBeenCalledExactlyOnceWith(
      'user',
      'synced-old',
      { run_categories: [] },
      [old],
    )
  })

  test('a write that lost a race re-reads the row and decides again once', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([run('a', 8)])
    const manual = { category: 'race', reasons: [] }
    vi.mocked(deps.patchActivityData).mockResolvedValueOnce(false)
    vi.mocked(deps.getActivityData).mockResolvedValueOnce({ run_categories: [manual] })

    const result = await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.patchActivityData).toHaveBeenCalledTimes(2)
    expect(vi.mocked(deps.patchActivityData).mock.calls[1]).toEqual([
      'user',
      'a',
      { run_categories: [manual, expect.objectContaining({ rule_id: 'rule-low-hr' })] },
      [manual],
    ])
    expect(result.affected_ids).toEqual(['a'])
  })

  test('gives up after a second lost race', async () => {
    vi.mocked(auditWarn).mockClear()
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([run('a', 8)])
    vi.mocked(deps.patchActivityData).mockResolvedValue(false)
    vi.mocked(deps.getActivityData).mockResolvedValue({})

    const result = await evaluateRule('user', lowHrRule, window, deps)

    expect(deps.patchActivityData).toHaveBeenCalledTimes(2)
    expect(auditWarn).toHaveBeenCalledOnce()
    expect(result.affected_ids).toEqual([])
  })

  test('a dry run counts the changes without writing', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    vi.mocked(deps.getCategorisableActivities).mockResolvedValue([run('a', 8), run('c', 16)])

    const result = await evaluateRule('user', lowHrRule, window, deps, true)

    expect(deps.patchActivityData).not.toHaveBeenCalled()
    expect(result.would_affect).toBe(1)
  })

  test('an enrich rule without output_category neither reads nor writes categories', async () => {
    vi.mocked(deps.findActivitiesByFeature).mockResolvedValue([
      { end: d(8, 45), id: 'a', start: d(8), value: 0.9 },
    ])
    const { output_category: _, ...rule } = lowHrRule

    await evaluateRule('user', { ...rule, output_data: { easy: true } }, window, deps)

    expect(deps.getCategorisableActivities).not.toHaveBeenCalled()
    expect(deps.patchActivityData).not.toHaveBeenCalled()
    expect(deps.enrichActivities).toHaveBeenCalled()
  })
})

describe('evaluateAllRules with a failing rule', () => {
  test('reports it, counts it as 0 and still runs the next rule', async () => {
    const deps = makeDeps()
    const window = { end: d(23), start: d(0) }
    const broken: DeductionRule = {
      conditions: [{ activity_type: 'running', kind: 'activity' }],
      enabled: true,
      id: 'broken',
      name: 'Broken',
      output_activity_type: 'x',
      priority: 0,
    }
    const working: DeductionRule = { ...broken, id: 'working', name: 'Working', output_activity_type: 'y' }
    vi.mocked(deps.getActivities)
      .mockRejectedValueOnce(new Error('invalid input syntax for type integer'))
      .mockResolvedValueOnce([{ end: d(9), start: d(8) }])
    vi.mocked(deps.insertActivity).mockResolvedValue({ changed: true, id: 'new' })

    const result = await evaluateAllRules('user', [broken, working], window, deps)

    expect(result).toEqual({ activities_created: 1, rules_evaluated: 2 })
    expect(auditError).toHaveBeenCalledWith(
      'user',
      'deduction',
      'Rule "Broken" failed to evaluate',
      expect.objectContaining({ rule_id: 'broken' }),
    )
    expect(deps.insertRuleRun).toHaveBeenCalledOnce()
  })
})

describe('output_people', () => {
  const user = 'testuser'
  const window = { end: d(23), start: d(0) }
  const anna = '11111111-1111-4111-8111-111111111111'
  const bo = '22222222-2222-4222-8222-222222222222'
  const baseRule: DeductionRule = {
    conditions: [
      { activity_type: 'fika', field: 'with_whom', kind: 'activity_data', operator: 'eq', value: 'Anna' },
    ],
    enabled: true,
    id: 'rule-people',
    mode: 'enrich',
    name: 'Fika with Anna',
    output_activity_type: 'fika',
    output_people: [anna],
    priority: 0,
  }
  let deps: DeductionEngineDeps

  beforeEach(() => {
    deps = makeDeps()
    vi.mocked(deps.getActivitiesWithData).mockResolvedValue([{ end: d(11), start: d(10) }])
  })

  test('create mode links the people on the created activity', async () => {
    vi.mocked(deps.insertActivity).mockResolvedValue({ changed: false, id: 'created-1' })
    vi.mocked(deps.addActivityPeople).mockResolvedValue(['created-1'])

    const result = await evaluateRule(user, { ...baseRule, mode: undefined }, window, deps)

    expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['created-1'], [anna], false)
    expect(result.activities_created).toBe(1)
  })

  test('an enrich rule with only output_people links and counts', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1', 'a2'])
    vi.mocked(deps.addActivityPeople).mockResolvedValue(['a1'])

    const result = await evaluateRule(user, baseRule, window, deps)

    expect(deps.getEnrichTargets).toHaveBeenCalledWith(user, 'fika', [{ end: d(11), start: d(10) }])
    expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['a1', 'a2'], [anna], false)
    expect(result).toMatchObject({ activities_created: 1, affected_ids: ['a1'] })
  })

  test('an activity that already has the people is not affected', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1'])
    vi.mocked(deps.addActivityPeople).mockResolvedValue([])

    const result = await evaluateRule(user, baseRule, window, deps)

    expect(result).toMatchObject({ activities_created: 0, affected_ids: [] })
  })

  test('a person deleted since the rule was saved is skipped', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1'])
    vi.mocked(deps.listLivePersonIds).mockResolvedValue([bo])

    await evaluateRule(user, { ...baseRule, output_people: [anna, bo] }, window, deps)

    expect(deps.listLivePersonIds).toHaveBeenCalledWith(user, [anna, bo])
    expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['a1'], [bo], false)
  })

  test('no live people means no link at all', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1'])
    vi.mocked(deps.listLivePersonIds).mockResolvedValue([])

    const result = await evaluateRule(user, baseRule, window, deps)

    expect(deps.addActivityPeople).not.toHaveBeenCalled()
    expect(result.activities_created).toBe(0)
  })

  test('the dry run counts the activities that would gain a person', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1', 'a2', 'a3'])
    vi.mocked(deps.addActivityPeople).mockResolvedValue(['a1', 'a3'])

    const result = await evaluateRule(user, baseRule, window, deps, true)

    expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['a1', 'a2', 'a3'], [anna], true)
    expect(result.would_affect).toBe(2)
    expect(deps.enrichActivities).not.toHaveBeenCalled()
  })

  test('retype mode links the people on the retyped activities', async () => {
    const rule: DeductionRule = {
      ...baseRule,
      conditions: [{ activity_type: 'other', kind: 'activity', title: 'fika' }],
      mode: 'retype',
    }
    vi.mocked(deps.findActivities).mockResolvedValue([
      { end: d(11), id: 'r1', start: d(10) },
      { end: d(13), id: 'r2', start: d(12) },
    ])
    vi.mocked(deps.retypeActivity).mockImplementation(async (_u, id) => id === 'r1')

    await evaluateRule(user, rule, window, deps)

    expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['r1'], [anna], false)
  })

  describe('a retype rule given people after it retyped', () => {
    const rule: DeductionRule = {
      ...baseRule,
      conditions: [{ activity_type: 'other', kind: 'activity', title: 'fika' }],
      mode: 'retype',
    }

    test('links them on the activities it retyped earlier, alongside those retyped now', async () => {
      vi.mocked(deps.findActivities).mockResolvedValue([{ end: d(11), id: 'new', start: d(10) }])
      vi.mocked(deps.getRetypedByRule).mockResolvedValue(['earlier'])
      vi.mocked(deps.addActivityPeople).mockResolvedValue(['earlier'])

      const result = await evaluateRule(user, rule, window, deps)

      expect(deps.findActivities).toHaveBeenCalledWith(user, rule.conditions[0], window, 'fika')
      expect(deps.getRetypedByRule).toHaveBeenCalledWith(user, 'rule-people', 'fika', window)
      expect(deps.addActivityPeople).toHaveBeenCalledWith(
        user,
        'rule-people',
        ['new', 'earlier'],
        [anna],
        false,
      )
      expect(result).toMatchObject({ activities_created: 2, affected_ids: ['new', 'earlier'] })
    })

    test('runs with no match left, since what it retyped matches its condition no more', async () => {
      vi.mocked(deps.getRetypedByRule).mockResolvedValue(['earlier'])
      vi.mocked(deps.addActivityPeople).mockResolvedValue(['earlier'])

      const result = await evaluateRule(user, rule, window, deps)

      expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['earlier'], [anna], false)
      expect(result).toMatchObject({ activities_created: 1, affected_ids: ['earlier'] })
    })

    test('a run with nothing left to retype or add affects nothing', async () => {
      vi.mocked(deps.getRetypedByRule).mockResolvedValue(['earlier'])

      const result = await evaluateRule(user, rule, window, deps)

      expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['earlier'], [anna], false)
      expect(result).toMatchObject({ activities_created: 0, affected_ids: [] })
    })

    test('the dry run counts the earlier activities that would gain a person', async () => {
      vi.mocked(deps.findActivities).mockResolvedValue([{ end: d(11), id: 'new', start: d(10) }])
      vi.mocked(deps.getRetypedByRule).mockResolvedValue(['e1', 'e2'])
      vi.mocked(deps.addActivityPeople).mockResolvedValue(['e2'])

      const result = await evaluateRule(user, rule, window, deps, true)

      expect(deps.addActivityPeople).toHaveBeenCalledWith(user, 'rule-people', ['e1', 'e2'], [anna], true)
      expect(deps.retypeActivity).not.toHaveBeenCalled()
      expect(result.would_affect).toBe(2)
    })

    test('a retype rule without people does not look for its earlier activities', async () => {
      vi.mocked(deps.findActivities).mockResolvedValue([{ end: d(11), id: 'new', start: d(10) }])

      await evaluateRule(user, { ...rule, output_people: undefined }, window, deps)
      await evaluateRule(user, { ...rule, output_people: [] }, window, deps)

      expect(deps.retypeActivity).toHaveBeenCalled()
      expect(deps.getRetypedByRule).not.toHaveBeenCalled()
    })
  })

  test('a rule without people never touches them', async () => {
    vi.mocked(deps.getEnrichTargets).mockResolvedValue(['a1'])

    await evaluateRule(user, { ...baseRule, output_data: { x: 1 }, output_people: undefined }, window, deps)

    expect(deps.getEnrichTargets).not.toHaveBeenCalled()
    expect(deps.listLivePersonIds).not.toHaveBeenCalled()
    expect(deps.addActivityPeople).not.toHaveBeenCalled()
  })
})
