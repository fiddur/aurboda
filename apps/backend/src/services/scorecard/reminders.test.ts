import { type ScorecardComputedRow, scorecardRowSchema } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { ScorecardRecord } from '../../db/index.ts'
import type { NotificationRecord } from '../../db/types.ts'
import type { RaiseNotificationInput } from '../notifications.ts'
import type { LoadedScorecard } from './load.ts'
import type { MetricSample, RecordCandidate } from './values.ts'

import {
  joinNames,
  raiseScorecardRetests,
  type RetestItem,
  retestText,
  type ScorecardReminderDeps,
  settledRetests,
} from './reminders.ts'

const NOW = new Date('2026-06-15T10:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000

const sample = (time: string, value: number): MetricSample => ({
  source: 'manual',
  time: new Date(time),
  value,
})

const row = (r: Record<string, unknown>) => scorecardRowSchema.parse(r)

const vo2 = row({
  id: 'vo2',
  name: 'VO2 max',
  source: { metric: 'vo2_max', pick: 'best', type: 'metric' },
})
const rhr = row({
  better: 'lower',
  id: 'rhr',
  name: 'Resting HR',
  source: { metric: 'resting_hr', type: 'metric' },
})
const hang = row({
  id: 'hang',
  name: 'Dead hang',
  source: { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' },
})

const record = (rows = [vo2], id = 'sc'): ScorecardRecord => ({
  areas: [{ id: 'a', name: 'A', rows }],
  created_at: new Date('2025-01-01T00:00:00.000Z'),
  id,
  name: 'Mine',
  updated_at: new Date('2025-01-01T00:00:00.000Z'),
})

interface Data {
  metrics?: Record<string, MetricSample[]>
  records?: Record<string, RecordCandidate[]>
}

/** VO2 max: its best (50) from 1 July 2025 leaves on 1 July 2026, within the 30-day lead; 45 stays after. */
const vo2Samples = [sample('2025-07-01T00:00:00.000Z', 50), sample('2025-09-01T00:00:00.000Z', 45)]

const loaded = (data: Data): LoadedScorecard => ({
  inputs: {
    metrics: new Map(Object.entries(data.metrics ?? {})),
    records: new Map(Object.entries(data.records ?? {})),
  },
  subjectAt: () => ({}),
  unitOf: ({ source }) =>
    source.type === 'record' ? 's' : source.metric === 'vo2_max' ? 'ml/kg/min' : undefined,
})

const fake = (
  over: {
    data?: Data
    enabled?: boolean
    now?: Date
    reminded?: Record<string, string>
    scorecard?: ScorecardRecord | null
    timezone?: string
    unread?: NotificationRecord[]
  } = {},
) => {
  const state = {
    data: over.data ?? { metrics: { vo2_max: vo2Samples } },
    loads: 0,
    now: over.now ?? NOW,
    raised: [] as RaiseNotificationInput[],
    reminded: over.reminded ?? ({} as Record<string, string>),
    remindedWrites: 0,
    revised: [] as string[],
    scorecard: over.scorecard === undefined ? record() : over.scorecard,
    unread: over.unread ?? [],
  }
  const deps: ScorecardReminderDeps = {
    getReminded: async () => state.reminded,
    getScorecard: async () => state.scorecard,
    getTimezone: async () => over.timezone ?? 'UTC',
    handledDays: new Map(),
    isEnabled: async () => over.enabled ?? true,
    listUnread: async () => state.unread,
    load: async () => {
      state.loads++
      return loaded(state.data)
    },
    now: () => state.now,
    raise: async (_user, input) => {
      state.raised.push(input)
      return null
    },
    revise: async (_user, key) => {
      state.revised.push(key)
      return null
    },
    setReminded: async (_user, reminded) => {
      state.remindedWrites++
      state.reminded = reminded
    },
  }
  return { deps, state }
}

const unread = (dedupe_key: string, rows: { id: string; at: string }[]): NotificationRecord => ({
  actions: [],
  body: null,
  created_at: NOW,
  data: { rows: rows.map((r) => ({ ...r, expires_at: '2026-07-01T00:00:00.000Z' })) },
  dedupe_key,
  id: dedupe_key,
  in_app: true,
  link: null,
  push: true,
  read_at: null,
  title: 't',
  type: 'scorecard_retest',
})

describe('raiseScorecardRetests: when it runs', () => {
  test('nothing before 08:00 local', async () => {
    const { deps, state } = fake({ now: new Date('2026-06-15T05:00:00.000Z'), timezone: 'Europe/Stockholm' })
    await raiseScorecardRetests(deps, 'u')
    expect(state.loads).toBe(0)
    expect(deps.handledDays.size).toBe(0)
  })

  test('from 08:00 local it runs once a day', async () => {
    const { deps, state } = fake({ now: new Date('2026-06-15T06:00:00.000Z'), timezone: 'Europe/Stockholm' })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toHaveLength(1)
    state.reminded = {}
    await raiseScorecardRetests(deps, 'u')
    expect(state.loads).toBe(1)
    state.now = new Date('2026-06-16T06:00:00.000Z')
    await raiseScorecardRetests(deps, 'u')
    expect(state.loads).toBe(2)
  })

  test('a pass that throws does not mark the day handled', async () => {
    const { deps, state } = fake()
    deps.load = async () => {
      throw new Error('db gone')
    }
    await expect(raiseScorecardRetests(deps, 'u')).rejects.toThrow('db gone')
    expect(deps.handledDays.size).toBe(0)
    deps.load = async () => loaded(state.data)
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toHaveLength(1)
  })

  test('off means nothing computed and nothing recorded, and the day handled', async () => {
    const { deps, state } = fake({ enabled: false })
    await raiseScorecardRetests(deps, 'u')
    expect(state.loads).toBe(0)
    expect(state.raised).toEqual([])
    expect(state.remindedWrites).toBe(0)
    expect(deps.handledDays.get('u')).toBe('2026-06-15')
  })

  test('no scorecard: the day handled, nothing else', async () => {
    const { deps, state } = fake({ scorecard: null })
    await raiseScorecardRetests(deps, 'u')
    expect(state.loads).toBe(0)
    expect(state.raised).toEqual([])
    expect(deps.handledDays.get('u')).toBe('2026-06-15')
  })
})

describe('raiseScorecardRetests: what it raises', () => {
  test('a row inside its lead raises, falling back to the next best in the window', async () => {
    const { deps, state } = fake()
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toEqual([
      {
        body: 'Your best of 12 months, 50 ml/kg/min on 1 Jul 2025, leaves the scorecard in 15 days. After that it falls back to 45 ml/kg/min.',
        data: {
          rows: [{ at: '2025-07-01T00:00:00.000Z', expires_at: '2026-07-01T00:00:00.000Z', id: 'vo2' }],
        },
        dedupe_key: 'scorecard_retest:vo2:2025-07-01T00:00:00.000Z',
        link: '/fitness#test-vo2',
        title: 'VO2 max: time to retest',
        type: 'scorecard_retest',
      },
    ])
    expect(state.reminded).toEqual({ vo2: '2025-07-01T00:00:00.000Z' })
    expect(deps.handledDays.get('u')).toBe('2026-06-15')
  })

  test('a row outside its lead does not raise, and nothing is recorded', async () => {
    const { deps, state } = fake({
      data: { metrics: { vo2_max: [sample('2026-01-01T00:00:00.000Z', 50)] } },
    })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toEqual([])
    expect(state.remindedWrites).toBe(0)
    expect(deps.handledDays.get('u')).toBe('2026-06-15')
  })

  test('a row already reminded for that result does not raise; a newer result that later comes due does', async () => {
    const { deps, state } = fake({ reminded: { vo2: '2025-07-01T00:00:00.000Z' } })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toEqual([])

    state.data = { metrics: { vo2_max: [...vo2Samples, sample('2026-06-20T00:00:00.000Z', 52)] } }
    state.now = new Date('2027-06-01T10:00:00.000Z')
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised.map((r) => r.dedupe_key)).toEqual(['scorecard_retest:vo2:2026-06-20T00:00:00.000Z'])
    expect(state.raised[0]?.body).toContain('After that the test has no result.')
    expect(state.reminded).toEqual({ vo2: '2026-06-20T00:00:00.000Z' })
  })

  test('folds every row whose lead starts within 7 days, by when it leaves, and records them all', async () => {
    const { deps, state } = fake({
      data: {
        metrics: {
          resting_hr: [sample('2025-07-05T00:00:00.000Z', 50)],
          vo2_max: vo2Samples,
        },
        records: {
          'key:dead_hang\u0000max_time': [{ time: new Date('2025-08-01T00:00:00.000Z'), value: 90 }],
        },
      },
      scorecard: record([hang, rhr, vo2]),
    })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toHaveLength(1)
    expect(state.raised[0]).toMatchObject({
      body: 'VO2 max and Resting HR leave the scorecard soon, the first in 15 days.',
      data: {
        rows: [
          { at: '2025-07-01T00:00:00.000Z', expires_at: '2026-07-01T00:00:00.000Z', id: 'vo2' },
          { at: '2025-07-05T00:00:00.000Z', expires_at: '2026-07-05T00:00:00.000Z', id: 'rhr' },
        ],
      },
      dedupe_key: 'scorecard_retest:vo2:2025-07-01T00:00:00.000Z',
      link: '/fitness',
      title: '2 tests to retest on your fitness scorecard',
    })
    expect(state.reminded).toEqual({ rhr: '2025-07-05T00:00:00.000Z', vo2: '2025-07-01T00:00:00.000Z' })
  })

  test('a row with remind false never raises', async () => {
    const { deps, state } = fake({ scorecard: record([{ ...vo2, remind: false }]) })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toEqual([])
  })

  test('a custom remind_days_before moves the lead', async () => {
    const short = fake({ scorecard: record([{ ...vo2, remind_days_before: 10 }]) })
    await raiseScorecardRetests(short.deps, 'u')
    expect(short.state.raised).toEqual([])

    const long = fake({
      data: { metrics: { vo2_max: [sample('2025-09-01T00:00:00.000Z', 50)] } },
      scorecard: record([{ ...vo2, remind_days_before: 90 }]),
    })
    await raiseScorecardRetests(long.deps, 'u')
    expect(long.state.raised.map((r) => r.dedupe_key)).toEqual([
      'scorecard_retest:vo2:2025-09-01T00:00:00.000Z',
    ])
  })

  test('a 1-month row without a lead is not due the day after its result, and is due 7 days before it leaves', async () => {
    const monthly = { ...vo2, window_months: 1 }
    const data = { metrics: { vo2_max: [sample('2026-06-14T10:00:00.000Z', 50)] } }
    const early = fake({ data, scorecard: record([monthly]) })
    await raiseScorecardRetests(early.deps, 'u')
    expect(early.state.raised).toEqual([])

    const due = fake({ data, now: new Date('2026-07-07T10:00:00.000Z'), scorecard: record([monthly]) })
    await raiseScorecardRetests(due.deps, 'u')
    expect(due.state.raised.map((r) => r.dedupe_key)).toEqual([
      'scorecard_retest:vo2:2026-06-14T10:00:00.000Z',
    ])

    const before = fake({ data, now: new Date('2026-07-07T09:00:00.000Z'), scorecard: record([monthly]) })
    await raiseScorecardRetests(before.deps, 'u')
    expect(before.state.raised).toEqual([])
  })

  test('an expired row (no value) never raises', async () => {
    const { deps, state } = fake({
      data: { metrics: { vo2_max: [sample('2025-01-01T00:00:00.000Z', 50)] } },
    })
    await raiseScorecardRetests(deps, 'u')
    expect(state.raised).toEqual([])
  })

  test('drops ids no longer in the scorecard from the reminded map', async () => {
    const { deps, state } = fake({ reminded: { gone: '2025-01-01T00:00:00.000Z' } })
    await raiseScorecardRetests(deps, 'u')
    expect(state.reminded).toEqual({ vo2: '2025-07-01T00:00:00.000Z' })
  })
})

describe('settling', () => {
  const computed = (over: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow => ({
    ...vo2,
    at: '2025-07-01T00:00:00.000Z',
    expires_at: '2026-07-01T00:00:00.000Z',
    value: 50,
    ...over,
  })
  const notification = unread('k', [{ at: '2025-07-01T00:00:00.000Z', id: 'vo2' }])

  test('leaves a notification whose row still stands on that result', () => {
    expect(settledRetests([notification], [computed()])).toEqual([])
  })

  test('marks read when the row stands on another result, is gone or has no value', () => {
    expect(settledRetests([notification], [computed({ at: '2026-06-01T00:00:00.000Z' })])).toEqual(['k'])
    expect(settledRetests([notification], [])).toEqual(['k'])
    expect(settledRetests([notification], [computed({ at: undefined, value: undefined })])).toEqual(['k'])
  })

  test('leaves a folded notification while any of its rows still stands', () => {
    const both = unread('k', [
      { at: '2025-07-01T00:00:00.000Z', id: 'vo2' },
      { at: '2025-07-05T00:00:00.000Z', id: 'rhr' },
    ])
    expect(settledRetests([both], [computed()])).toEqual([])
    expect(settledRetests([both], [computed({ at: '2026-06-01T00:00:00.000Z' })])).toEqual(['k'])
  })

  test('a pass settles even when nothing is due', async () => {
    const { deps, state } = fake({
      data: { metrics: { vo2_max: [sample('2026-06-01T00:00:00.000Z', 55)] } },
      unread: [notification],
    })
    await raiseScorecardRetests(deps, 'u')
    expect(state.revised).toEqual(['k'])
    expect(state.raised).toEqual([])
  })
})

describe('retestText', () => {
  const asRow = (over: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow => ({
    ...vo2,
    at: '2026-01-12T09:00:00.000Z',
    expires_at: '2027-01-12T09:00:00.000Z',
    unit: 'ml/kg/min',
    value: 48.25,
    ...over,
  })
  const item = (over: Partial<ScorecardComputedRow> = {}, extra: Partial<RetestItem> = {}): RetestItem => {
    const r = asRow(over)
    return { expires_at: new Date(r.expires_at as string), row: r, ...extra }
  }
  const now = new Date('2026-12-13T09:00:00.000Z')

  test('best of the window, with a fallback, plural days and months', () => {
    expect(retestText([item({}, { fallback: 45 })], now, 'UTC')).toEqual({
      body: 'Your best of 12 months, 48.3 ml/kg/min on 12 Jan 2026, leaves the scorecard in 30 days. After that it falls back to 45 ml/kg/min.',
      title: 'VO2 max: time to retest',
    })
  })

  test('best of a 1-month window, without a fallback, in 1 day', () => {
    const r = item({ expires_at: '2026-12-14T12:00:00.000Z', window_months: 1 })
    expect(retestText([r], now, 'UTC').body).toBe(
      'Your best of 1 month, 48.3 ml/kg/min on 12 Jan 2026, leaves the scorecard in 1 day. After that the test has no result.',
    )
  })

  test('at least 1 day even when less is left', () => {
    const r = item({ expires_at: '2026-12-13T12:00:00.000Z' })
    expect(retestText([r], now, 'UTC').body).toContain('in 1 day.')
  })

  test('a strength record reads as a best, with a value without unit standing alone', () => {
    const r = item({ ...hang, unit: undefined, value: 90 }, { fallback: 80 })
    expect(retestText([r], now, 'UTC')).toEqual({
      body: 'Your best of 12 months, 90 on 12 Jan 2026, leaves the scorecard in 30 days. After that it falls back to 80.',
      title: 'Dead hang: time to retest',
    })
  })

  test('the latest value of a metric', () => {
    const r = item({ ...rhr, unit: 'bpm', value: 52 }, { fallback: 60 })
    expect(retestText([r], now, 'Pacific/Auckland')).toEqual({
      body: 'Your latest value, 52 bpm from 12 Jan 2026, leaves the scorecard in 30 days. After that the test has no result.',
      title: 'Resting HR: time to retest',
    })
  })

  test('the date is the user’s local day', () => {
    const r = item({ at: '2026-01-12T23:00:00.000Z' })
    expect(retestText([r], now, 'Europe/Stockholm').body).toContain('on 13 Jan 2026')
  })

  test('several rows: the count, the names and the first', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F']
    const items = names.map((name, i) =>
      item({
        expires_at: new Date(now.getTime() + (3 + i) * DAY).toISOString(),
        id: name.toLowerCase(),
        name,
      }),
    )
    expect(retestText(items.slice(0, 2), now, 'UTC')).toEqual({
      body: 'A and B leave the scorecard soon, the first in 3 days.',
      title: '2 tests to retest on your fitness scorecard',
    })
    expect(retestText(items.slice(0, 3), now, 'UTC').body).toBe(
      'A, B and C leave the scorecard soon, the first in 3 days.',
    )
    expect(retestText(items, now, 'UTC')).toEqual({
      body: 'A, B, C, D and 2 more leave the scorecard soon, the first in 3 days.',
      title: '6 tests to retest on your fitness scorecard',
    })
  })

  test('joinNames', () => {
    expect(joinNames(['A'])).toBe('A')
    expect(joinNames(['A', 'B', 'C', 'D'])).toBe('A, B, C and D')
    expect(joinNames(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D and 1 more')
  })
})
