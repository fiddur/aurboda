import { describe, expect, it } from 'vitest'

import type { Activity } from '../../state/api'
import type { ChartItem } from './types'

import {
  ancestorChain,
  buildActivityColumnItems,
  collapseToParentType,
  EXCLUDED_ACTIVITY_PREFIXES,
  EXCLUDED_ACTIVITY_SOURCES,
  formatCollapsedTypesLine,
  formatWithPeopleLine,
  isDurationActivityLike,
  mergeAdjacentByKey,
  mergeScreentimeActivities,
  overlapMinutes,
  resolveCollapseTarget,
  rootTypeOf,
  tryMergeActivityIntoItem,
} from './activityMerge'

const makeActivity = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'holosync',
  end_time: new Date('2026-01-01T09:00:00Z'),
  id: 'act-1',
  source: 'manual',
  start_time: new Date('2026-01-01T08:00:00Z'),
  ...overrides,
})

const makeBuiltinActivity = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'meditation',
  end_time: new Date('2026-01-01T09:00:00Z'),
  id: 'act-1',
  start_time: new Date('2026-01-01T08:00:00Z'),
  ...overrides,
})

const makeChartItem = (overrides: Partial<ChartItem> = {}): ChartItem => ({
  activity_type: 'meditation',
  color: '#a855f7',
  column: 'Activity',
  end: new Date('2026-01-01T09:00:00Z'),
  entity_id: 'act-1',
  entity_type: 'activity',
  isPoint: false,
  label: 'Meditation',
  start: new Date('2026-01-01T08:00:00Z'),
  tooltip: { details: [], time: '08:00 – 09:00', title: 'Meditation' },
  ...overrides,
})

describe('isDurationActivityLike', () => {
  it('returns false for point activities (no end_time)', () => {
    expect(isDurationActivityLike(makeActivity({ end_time: undefined }))).toBe(false)
  })

  it('returns false for lastfm source', () => {
    expect(isDurationActivityLike(makeActivity({ source: 'lastfm' }))).toBe(false)
  })

  it('returns false for computer: prefix activity types', () => {
    expect(isDurationActivityLike(makeActivity({ activity_type: 'computer:idle' }))).toBe(false)
  })

  it('returns true for a normal duration activity', () => {
    expect(isDurationActivityLike(makeActivity({ source: 'manual' }))).toBe(true)
  })

  it('EXCLUDED_ACTIVITY_SOURCES covers lastfm', () => {
    expect(EXCLUDED_ACTIVITY_SOURCES.has('lastfm')).toBe(true)
  })

  it('EXCLUDED_ACTIVITY_PREFIXES covers computer:', () => {
    expect(EXCLUDED_ACTIVITY_PREFIXES).toContain('computer:')
  })
})

describe('overlapMinutes', () => {
  const h = (hour: number) => new Date(`2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`)

  it('returns 0 for non-overlapping intervals', () => {
    expect(overlapMinutes(h(8), h(9), h(10), h(11))).toBe(0)
  })

  it('returns full duration for identical intervals', () => {
    expect(overlapMinutes(h(8), h(9), h(8), h(9))).toBe(60)
  })

  it('returns partial overlap', () => {
    // 08:00-09:00 and 08:30-10:00 -> overlap 30 min
    expect(overlapMinutes(h(8), h(9), new Date('2026-01-01T08:30:00Z'), h(10))).toBe(30)
  })

  it('returns 0 for adjacent intervals', () => {
    expect(overlapMinutes(h(8), h(9), h(9), h(10))).toBe(0)
  })
})

describe('tryMergeActivityIntoItem', () => {
  it('merges holosync activity into meditation item with >50% overlap', () => {
    const item = makeChartItem()
    const activity = makeActivity({ activity_type: 'holosync' }) // 100% overlap
    const result = tryMergeActivityIntoItem(activity, [item])
    expect(result).toBe(true)
    expect(item.tooltip.details).toContain('Also tagged: Holosync')
  })

  it('does not merge when overlap is <=50%', () => {
    // Activity: 08:00-09:00 (60 min), item: 08:31-09:30 -> overlap ~29 min < 50%
    const item = makeChartItem({
      end: new Date('2026-01-01T09:30:00Z'),
      start: new Date('2026-01-01T08:31:00Z'),
    })
    const activity = makeActivity({ activity_type: 'holosync' }) // 08:00-09:00
    const result = tryMergeActivityIntoItem(activity, [item])
    expect(result).toBe(false)
  })

  it('does not merge when activity type not in ACTIVITY_TYPE_MERGE_MAP', () => {
    const item = makeChartItem()
    const activity = makeActivity({ activity_type: 'some_unknown_type' })
    expect(tryMergeActivityIntoItem(activity, [item])).toBe(false)
  })

  it('does not merge when item activity type does not match', () => {
    const item = makeChartItem({ activity_type: 'exercise' })
    const activity = makeActivity({ activity_type: 'breathwork' }) // maps to meditation only
    const result = tryMergeActivityIntoItem(activity, [item])
    expect(result).toBe(false)
  })

  it('merges holosync into nap activity type', () => {
    const item = makeChartItem({ activity_type: 'nap', label: 'Nap' })
    const activity = makeActivity({ activity_type: 'holosync' }) // maps to ['meditation', 'nap']
    expect(tryMergeActivityIntoItem(activity, [item])).toBe(true)
  })
})

describe('buildActivityColumnItems', () => {
  const activityColors = {
    exercise: '#10b981',
    meditation: '#a855f7',
    nap: '#60a5fa',
    rest: '#86efac',
    sleep: '#3b82f6',
  }
  const itemIcons: Record<string, string> = {}
  const sleepMetricsByDate = new Map<string, Record<string, number>>()
  const buildSleepDetails = () => ['8h sleep']
  const getExerciseTypeName = () => 'Running'
  const exerciseColor = () => '#10b981'
  const scrobbles: { artist: string; recorded_at: Date; track: string }[] = []

  it('converts a meditation activity to a ChartItem', () => {
    const { items } = buildActivityColumnItems(
      [makeBuiltinActivity()],
      [],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items).toHaveLength(1)
    expect(items[0].label).toBe('Meditation')
    expect(items[0].column).toBe('Activity')
  })

  it('says who an activity was with', () => {
    const { items } = buildActivityColumnItems(
      [
        makeBuiltinActivity({
          people: [
            { id: 'p1', name: 'Anna' },
            { id: 'p2', name: 'Bo' },
          ],
        }),
      ],
      [makeActivity({ activity_type: 'sauna', id: 'act-2', people: [{ id: 'p1', name: 'Anna' }] })],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items[0].tooltip.details).toContain('With Anna, Bo')
    expect(items[1].tooltip.details).toContain('With Anna')
  })

  it('draws a running activity up to its display end and says it runs to now', () => {
    const end = new Date('2026-01-01T08:40:00Z')
    const { items } = buildActivityColumnItems(
      [makeBuiltinActivity({ end_time: end, running: true })],
      [makeActivity({ activity_type: 'sauna', end_time: end, id: 'act-2', running: true })],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items.map((item) => item.end)).toEqual([end, end])
    expect(items.map((item) => item.isPoint)).toEqual([false, false])
    expect(items[0].tooltip.time).toMatch(/ – now \(running\)$/)
    expect(items[1].tooltip.time).toMatch(/ – now \(running\)$/)
  })

  it('has no With line for an activity with no one', () => {
    expect(formatWithPeopleLine(undefined)).toBeUndefined()
    expect(formatWithPeopleLine([])).toBeUndefined()
  })

  it('merges holosync activity into meditation activity', () => {
    const tagActivity = makeActivity({ activity_type: 'holosync' })
    const { items } = buildActivityColumnItems(
      [makeBuiltinActivity()],
      [tagActivity],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items).toHaveLength(1)
    expect(items[0].tooltip.details).toContain('Also tagged: Holosync')
  })

  it('keeps a duration activity as separate item when it cannot be merged', () => {
    // An activity type not in ACTIVITY_TYPE_MERGE_MAP
    const tagActivity = makeActivity({ activity_type: 'sauna' })
    const { items } = buildActivityColumnItems(
      [makeBuiltinActivity()],
      [tagActivity],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items).toHaveLength(2)
    expect(items.map((i) => i.label)).toContain('Sauna')
  })

  it('renders the merge count in the Activity-lane tooltip', () => {
    // The user-visible half of the ×N behaviour: `collapseToParentType` keeping
    // `[{ running, 2 }]` only matters if it reaches the tooltip. Guards against a
    // filter being reintroduced downstream of the collapse.
    const merged = makeBuiltinActivity({
      activity_type: 'running',
      collapsed_types: [{ count: 2, type: 'running' }],
    })
    const { items } = buildActivityColumnItems(
      [merged],
      [],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
      new Map([['running', { color: '#10b981', display_name: 'Running' }]]),
    )

    expect(items[0].tooltip.details).toContain('Merged: Running ×2')
  })

  it('excludes lastfm-source activities from the Activity column', () => {
    const tagActivity = makeActivity({ activity_type: 'holosync', source: 'lastfm' })
    const { items } = buildActivityColumnItems(
      [makeBuiltinActivity()],
      [tagActivity],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items).toHaveLength(1)
    expect(items[0].entity_type).toBe('activity')
  })

  it('records overlap warnings when non-mergeable activities overlap', () => {
    // Sauna activity fully overlaps with meditation activity
    const tagActivity = makeActivity({ activity_type: 'sauna' })
    const { overlaps } = buildActivityColumnItems(
      [makeBuiltinActivity()],
      [tagActivity],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(overlaps.length).toBeGreaterThan(0)
    expect(overlaps[0].item1Label).toBe('Sauna')
  })

  const iconOf = (activities: Activity[], secondary: Activity[], icons: Record<string, string>) =>
    buildActivityColumnItems(
      activities,
      secondary,
      icons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    ).items[0]?.icon

  it('reads the icon of an activity by its type id key, falling back to a type name key from before', () => {
    expect(iconOf([makeBuiltinActivity()], [], { 'activity:meditation': '🧘', meditation: '🙏' })).toBe('🧘')
    expect(iconOf([makeBuiltinActivity()], [], { meditation: '🙏' })).toBe('🙏')
  })

  it('reads the icon of a duration activity by its type id key, falling back to a display name key from before', () => {
    const sauna = makeActivity({ activity_type: 'sauna' })
    expect(iconOf([], [sauna], { 'activity:sauna': '🧖', Sauna: '🔥' })).toBe('🧖')
    expect(iconOf([], [sauna], { Sauna: '🔥' })).toBe('🔥')
  })

  it('returns empty lists when given no input', () => {
    const { items, overlaps } = buildActivityColumnItems(
      [],
      [],
      itemIcons,
      activityColors,
      exerciseColor,
      getExerciseTypeName,
      sleepMetricsByDate,
      buildSleepDetails,
      scrobbles,
    )
    expect(items).toHaveLength(0)
    expect(overlaps).toHaveLength(0)
  })
})

describe('resolveCollapseTarget', () => {
  const typeDefs = new Map([
    ['running', { parent_type: 'exercise' }],
    ['exercise', {}],
    ['meditation', {}],
  ])

  it('returns immediate parent for hierarchical type', () => {
    expect(resolveCollapseTarget('running', typeDefs)).toBe('exercise')
  })

  it('returns null for top-level type with no parent', () => {
    expect(resolveCollapseTarget('exercise', typeDefs)).toBeNull()
    expect(resolveCollapseTarget('meditation', typeDefs)).toBeNull()
  })

  it('returns null for unknown type', () => {
    expect(resolveCollapseTarget('nonexistent', typeDefs)).toBeNull()
  })

  it('returns null when parent_type references a missing type', () => {
    // Orphaned parent — guards against stale data retyping activities to
    // a name that downstream rendering can't resolve.
    const orphaned = new Map([['some_type', { parent_type: 'deleted_parent' }]])
    expect(resolveCollapseTarget('some_type', orphaned)).toBeNull()
  })
})

describe('ancestorChain', () => {
  const typeDefs = new Map([
    ['running', { parent_type: 'exercise' }],
    ['exercise', { parent_type: 'fitness' }],
    ['fitness', {}],
    ['solo', {}],
  ])

  it('returns child→root chain including self', () => {
    expect(ancestorChain('running', typeDefs)).toEqual(['running', 'exercise', 'fitness'])
  })

  it('terminates on top-level type', () => {
    expect(ancestorChain('fitness', typeDefs)).toEqual(['fitness'])
  })

  it('returns just the input for unknown type', () => {
    expect(ancestorChain('mystery', typeDefs)).toEqual(['mystery'])
  })

  it('cycle-guards: a self-referential parent stops the walk', () => {
    const cyclic = new Map([['loop', { parent_type: 'loop' }]])
    expect(ancestorChain('loop', cyclic)).toEqual(['loop'])
  })

  it('cycle-guards: an A→B→A cycle stops at the first repeat', () => {
    const cyclic = new Map([
      ['a', { parent_type: 'b' }],
      ['b', { parent_type: 'a' }],
    ])
    expect(ancestorChain('a', cyclic)).toEqual(['a', 'b'])
  })

  it('terminates when the parent reference is not in the type defs (orphan)', () => {
    // resolveCollapseTarget returns null for missing parents, so the walk stops.
    const orphan = new Map([['kid', { parent_type: 'ghost' }]])
    expect(ancestorChain('kid', orphan)).toEqual(['kid'])
  })
})

describe('rootTypeOf', () => {
  const typeDefs = new Map([
    ['running', { parent_type: 'exercise' }],
    ['exercise', { parent_type: 'fitness' }],
    ['fitness', {}],
  ])

  it('walks to the top of a multi-level chain', () => {
    expect(rootTypeOf('running', typeDefs)).toBe('fitness')
  })

  it('returns input when already at the root', () => {
    expect(rootTypeOf('fitness', typeDefs)).toBe('fitness')
  })

  it('returns input for unknown type', () => {
    expect(rootTypeOf('mystery', typeDefs)).toBe('mystery')
  })
})

describe('collapseToParentType', () => {
  const typeDefs = new Map([
    ['running', { parent_type: 'exercise' }],
    ['strength_training', { parent_type: 'exercise' }],
    ['yoga', { parent_type: 'exercise' }],
    ['exercise', {}],
    ['meditation', {}],
  ])

  const d = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 1, h, m, 0))

  it('collapses adjacent exercise subtypes into one exercise bar', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'strength_training', end_time: d(11, 15), id: 'b', start_time: d(10, 35) },
      { activity_type: 'yoga', end_time: d(11, 40), id: 'c', start_time: d(11, 20) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed).toHaveLength(1)
    expect(collapsed[0].activity_type).toBe('exercise')
    expect(collapsed[0].start_time).toEqual(d(10))
    expect(collapsed[0].end_time).toEqual(d(11, 40))
  })

  it('does not merge across long gaps', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      // 2-hour gap — exceeds default 30-minute merge gap
      { activity_type: 'yoga', end_time: d(13, 30), id: 'b', start_time: d(13) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed).toHaveLength(2)
    expect(collapsed.every((a) => a.activity_type === 'exercise')).toBe(true)
  })

  it('leaves activities without parent_type unchanged', () => {
    const activities: Activity[] = [
      { activity_type: 'meditation', end_time: d(9, 30), id: 'a', start_time: d(9) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed).toEqual(activities)
  })

  it('does not merge siblings with different parents', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'meditation', end_time: d(11), id: 'b', start_time: d(10, 35) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed).toHaveLength(2)
    expect(collapsed.map((a) => a.activity_type)).toEqual(['exercise', 'meditation'])
  })

  it('does not mutate input array', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const original = [...activities]
    collapseToParentType(activities, typeDefs)
    expect(activities).toEqual(original)
  })

  it('returns empty array for empty input', () => {
    expect(collapseToParentType([], typeDefs)).toEqual([])
  })

  it('respects a custom merge gap', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'yoga', end_time: d(11, 30), id: 'b', start_time: d(11) },
    ]
    // Default 30-min gap: these are 30 min apart, should merge.
    expect(collapseToParentType(activities, typeDefs)).toHaveLength(1)
    // 10-min gap: should not merge.
    expect(collapseToParentType(activities, typeDefs, 10 * 60 * 1000)).toHaveLength(2)
  })

  it('keeps sibling sub-types distinct at depth=0 (max zoom)', () => {
    // warmup_run + strength_training stay clickable as separate items.
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'strength_training', end_time: d(11), id: 'b', start_time: d(10, 35) },
    ]
    const result = collapseToParentType(activities, typeDefs, 30 * 60 * 1000, 0)
    expect(result).toHaveLength(2)
    expect(result.map((a) => a.activity_type)).toEqual(['running', 'strength_training'])
  })

  it('still merges identical sub-types at depth=0', () => {
    // A comb of consecutive running slivers folds to one even at max zoom.
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'running', end_time: d(11), id: 'b', start_time: d(10, 35) },
    ]
    const result = collapseToParentType(activities, typeDefs, 30 * 60 * 1000, 0)
    expect(result).toHaveLength(1)
    expect(result[0].activity_type).toBe('running')
  })

  it('records collapsed_types provenance when sub-types fold into a parent (#657)', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'strength_training', end_time: d(11, 15), id: 'b', start_time: d(10, 35) },
      { activity_type: 'yoga', end_time: d(11, 40), id: 'c', start_time: d(11, 20) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed).toHaveLength(1)
    expect(collapsed[0].activity_type).toBe('exercise')
    expect(collapsed[0].collapsed_types).toEqual([
      { type: 'running', count: 1 },
      { type: 'strength_training', count: 1 },
      { type: 'yoga', count: 1 },
    ])
  })

  it('counts repeat sub-types correctly in collapsed_types', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'running', end_time: d(10, 50), id: 'b', start_time: d(10, 35) },
      { activity_type: 'yoga', end_time: d(11, 10), id: 'c', start_time: d(10, 55) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed[0].collapsed_types).toEqual([
      { type: 'running', count: 2 },
      { type: 'yoga', count: 1 },
    ])
  })

  it('keeps provenance even when only one sub-type was involved (after retype)', () => {
    // The bar is "exercise" but only running fed into it — the tooltip can
    // legitimately read "Merged: Running" so the user knows the
    // collapsed bar isn't a mixed exercise session.
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'running', end_time: d(11), id: 'b', start_time: d(10, 35) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs)
    expect(collapsed[0].activity_type).toBe('exercise')
    expect(collapsed[0].collapsed_types).toEqual([{ type: 'running', count: 2 }])
  })

  it('keeps the count when identical sub-types merge at depth=0', () => {
    // The bar stays typed as itself, so "Merged: Running" alone would be
    // redundant — but the ×2 is the only signal that one bar hides two
    // sessions and that clicking reaches just the first.
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
      { activity_type: 'running', end_time: d(11), id: 'b', start_time: d(10, 35) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs, undefined, 0)
    expect(collapsed[0].activity_type).toBe('running')
    expect(collapsed[0].collapsed_types).toEqual([{ type: 'running', count: 2 }])
  })

  it('attaches no provenance to a lone activity that was not retyped (depth=0)', () => {
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const collapsed = collapseToParentType(activities, typeDefs, undefined, 0)
    expect(collapsed[0].collapsed_types).toBeUndefined()
  })

  // Fixture includes a parent-typed activity (`exercise`) next to a child that
  // retypes onto it, which is where entry-level and list-level invariants differ.
  const mixedActivities: Activity[] = [
    { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    { activity_type: 'exercise', end_time: d(11), id: 'b', start_time: d(10, 35) },
    { activity_type: 'yoga', end_time: d(12), id: 'c', start_time: d(11, 30) },
  ]

  // The two fixtures that produce a *single-entry* provenance list, which is
  // where the invariant below actually bites.
  const sameTypePair: Activity[] = [
    { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    { activity_type: 'running', end_time: d(11), id: 'b', start_time: d(10, 35) },
  ]
  const loneChild: Activity[] = [
    { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
  ]

  it('never yields a provenance list that only restates the bar itself', () => {
    // What the removed trivial-provenance cleanup used to guard, and only at the
    // list level: `[{ type: <own type>, count: 1 }]` as the whole list. Neither
    // path that sets collapsed_types can produce it — the retype records a
    // *different* type, and a merge always totals >= 2.
    for (const activities of [mixedActivities, sameTypePair, loneChild]) {
      for (const depth of [0, 1, Number.POSITIVE_INFINITY]) {
        for (const bar of collapseToParentType(activities, typeDefs, undefined, depth)) {
          const provenance = bar.collapsed_types ?? []
          const trivial =
            provenance.length === 1 && provenance[0].type === bar.activity_type && provenance[0].count === 1
          expect(trivial).toBe(false)
        }
      }
    }
  })

  it('reaches both single-entry provenance shapes', () => {
    // Guards the guard: with only `mixedActivities`, no bar ever has a
    // single-entry list, so the assertion above passes on length alone.
    // Merged same type — length 1, type matches the bar, only count keeps it
    // non-trivial:
    expect(collapseToParentType(sameTypePair, typeDefs, undefined, 0)[0].collapsed_types).toEqual([
      { type: 'running', count: 2 },
    ])
    // Lone retyped child — length 1, count 1, only the type keeps it non-trivial:
    const retyped = collapseToParentType(loneChild, typeDefs, undefined, 1)[0]
    expect(retyped.activity_type).toBe('exercise')
    expect(retyped.collapsed_types).toEqual([{ type: 'running', count: 1 }])
  })

  it('lets a mixed bar name its own type once among others', () => {
    // The entry-level version of the invariant above is false, deliberately:
    // `running` retypes onto `exercise` carrying [{running,1}], and the
    // already-`exercise` activity contributes its own [{exercise,1}] fallback.
    // An entry restating the bar's type with count 1 is correct here.
    const bars = collapseToParentType(mixedActivities, typeDefs, undefined, 1)
    const exerciseBar = bars.find((b) => b.activity_type === 'exercise')

    // yoga retypes onto exercise too, and is inside the default merge gap
    expect(exerciseBar?.collapsed_types).toEqual([
      { type: 'running', count: 1 },
      { type: 'exercise', count: 1 },
      { type: 'yoga', count: 1 },
    ])
  })

  it('separates two same-type sessions once the merge gap is below their gap', () => {
    // The reported case: two yoga sessions 9 min apart. At the old fixed
    // 10-minute floor they welded together at every zoom level.
    const activities: Activity[] = [
      { activity_type: 'yoga', end_time: d(21, 24), id: 'a', start_time: d(21, 11) },
      { activity_type: 'yoga', end_time: d(22, 7), id: 'b', start_time: d(21, 33) },
    ]

    expect(collapseToParentType(activities, typeDefs, 10 * 60_000, 0)).toHaveLength(1)
    expect(collapseToParentType(activities, typeDefs, 30_000, 0)).toHaveLength(2)
  })

  describe('splitAbutting (Activity lane, fine zoom)', () => {
    const fineGap = 2 * 60_000
    const yoga = (id: string, start: Date, end: Date): Activity => ({
      activity_type: 'yoga',
      end_time: end,
      id,
      start_time: start,
    })

    it('keeps two exactly abutting sessions as separate bars', () => {
      const activities = [yoga('a', d(21), d(21, 30)), yoga('b', d(21, 30), d(22))]

      const bars = collapseToParentType(activities, typeDefs, fineGap, 0, { splitAbutting: true })

      expect(bars.map((b) => b.id)).toEqual(['a', 'b'])
    })

    it('still merges overlapping sessions', () => {
      const activities = [yoga('a', d(21), d(21, 35)), yoga('b', d(21, 30), d(22))]

      const bars = collapseToParentType(activities, typeDefs, fineGap, 0, { splitAbutting: true })

      expect(bars).toHaveLength(1)
      expect(bars[0].end_time).toEqual(d(22))
    })

    it('still merges a positive gap within the threshold', () => {
      const activities = [yoga('a', d(21), d(21, 30)), yoga('b', d(21, 31), d(22))]

      expect(collapseToParentType(activities, typeDefs, fineGap, 0, { splitAbutting: true })).toHaveLength(1)
    })

    it('merges abutting sessions when off (coarse zoom, and the Screen Time lane)', () => {
      const activities = [yoga('a', d(21), d(21, 30)), yoga('b', d(21, 30), d(22))]

      expect(collapseToParentType(activities, typeDefs, 60 * 60_000, 0)).toHaveLength(1)
      expect(collapseToParentType(activities, typeDefs, 0, 1)).toHaveLength(1)
    })
  })

  it('collapses one hop at depth=1 (parity with prior behaviour)', () => {
    const deepDefs = new Map([
      ['running', { parent_type: 'exercise' }],
      ['exercise', { parent_type: 'fitness' }],
      ['fitness', {}],
    ])
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const result = collapseToParentType(activities, deepDefs, undefined, 1)
    expect(result[0].activity_type).toBe('exercise')
  })

  it('walks two hops at depth=2', () => {
    const deepDefs = new Map([
      ['running', { parent_type: 'exercise' }],
      ['exercise', { parent_type: 'fitness' }],
      ['fitness', {}],
    ])
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const result = collapseToParentType(activities, deepDefs, undefined, 2)
    expect(result[0].activity_type).toBe('fitness')
  })

  it('walks to root at depth=Infinity', () => {
    const deepDefs = new Map([
      ['running', { parent_type: 'exercise' }],
      ['exercise', { parent_type: 'fitness' }],
      ['fitness', {}],
    ])
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const result = collapseToParentType(activities, deepDefs, undefined, Number.POSITIVE_INFINITY)
    expect(result[0].activity_type).toBe('fitness')
  })

  it('depth larger than chain stops at the root, not undefined', () => {
    const deepDefs = new Map([
      ['running', { parent_type: 'exercise' }],
      ['exercise', {}],
    ])
    const activities: Activity[] = [
      { activity_type: 'running', end_time: d(10, 30), id: 'a', start_time: d(10) },
    ]
    const result = collapseToParentType(activities, deepDefs, undefined, 99)
    expect(result[0].activity_type).toBe('exercise')
  })
})

describe('formatCollapsedTypesLine', () => {
  const provenance = [
    { count: 47, type: 'programming' },
    { count: 1, type: 'communications' },
  ]

  it('lists members with counts by default', () => {
    expect(formatCollapsedTypesLine([{ count: 2, type: 'yoga' }])).toBe('Merged: Yoga ×2')
    expect(formatCollapsedTypesLine(provenance)).toBe('Merged: Programming ×47, Communications')
  })

  it('drops the counts but keeps the names with withCounts: false', () => {
    expect(formatCollapsedTypesLine(provenance, { withCounts: false })).toBe(
      'Merged: Programming, Communications',
    )
  })

  it('returns undefined for an empty or missing provenance', () => {
    expect(formatCollapsedTypesLine(undefined)).toBeUndefined()
    expect(formatCollapsedTypesLine([], { withCounts: false })).toBeUndefined()
  })
})

describe('mergeAdjacentByKey', () => {
  const d = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 1, h, m, 0))
  const byType = (a: Activity) => a.activity_type

  it('a merged bar is with everyone its members were with', () => {
    const activities: Activity[] = [
      {
        activity_type: 'walking',
        end_time: d(15, 5),
        id: 'a',
        people: [{ id: 'p2', name: 'Bo' }],
        start_time: d(14, 50),
      },
      {
        activity_type: 'walking',
        end_time: d(15, 10),
        id: 'b',
        people: [
          { id: 'p1', name: 'Anna' },
          { id: 'p2', name: 'Bo' },
        ],
        start_time: d(15, 5),
      },
    ]
    const result = mergeAdjacentByKey(activities, byType, 5 * 60 * 1000)
    expect(result[0].people).toEqual([
      { id: 'p1', name: 'Anna' },
      { id: 'p2', name: 'Bo' },
    ])
    expect(activities[0].people).toEqual([{ id: 'p2', name: 'Bo' }])
  })

  it('merges adjacent activities with the same key within mergeGapMs', () => {
    const activities: Activity[] = [
      { activity_type: 'screentime', end_time: d(15, 5), id: 'a', start_time: d(14, 50) },
      { activity_type: 'screentime', end_time: d(15, 10), id: 'b', start_time: d(15, 5) },
    ]
    const result = mergeAdjacentByKey(activities, byType, 5 * 60 * 1000)
    expect(result).toHaveLength(1)
    expect(result[0].start_time).toEqual(d(14, 50))
    expect(result[0].end_time).toEqual(d(15, 10))
  })

  it('does not merge across different keys', () => {
    const activities: Activity[] = [
      { activity_type: 'a', end_time: d(15, 5), id: '1', start_time: d(14, 50) },
      { activity_type: 'b', end_time: d(15, 10), id: '2', start_time: d(15, 5) },
    ]
    expect(mergeAdjacentByKey(activities, byType, 60 * 60 * 1000)).toHaveLength(2)
  })

  it('handles overlapping spans by extending end_time to the max', () => {
    const activities: Activity[] = [
      { activity_type: 'screentime', end_time: d(16, 5), id: 'a', start_time: d(15, 50) },
      // overlaps the first by 10 min and ends later
      { activity_type: 'screentime', end_time: d(16, 20), id: 'b', start_time: d(15, 55) },
    ]
    const result = mergeAdjacentByKey(activities, byType, 0)
    expect(result).toHaveLength(1)
    expect(result[0].end_time).toEqual(d(16, 20))
  })

  it('with mergeGapMs=0 still merges touching spans (gap === 0)', () => {
    const activities: Activity[] = [
      { activity_type: 'screentime', end_time: d(15, 5), id: 'a', start_time: d(14, 50) },
      { activity_type: 'screentime', end_time: d(15, 10), id: 'b', start_time: d(15, 5) },
    ]
    expect(mergeAdjacentByKey(activities, byType, 0)).toHaveLength(1)
  })

  it('does not mutate the input array or its members', () => {
    // Deep-snapshot end_time so a regression that does
    // `prev.end_time = current.end_time` directly on the input would be caught
    // — a shallow [...activities] copy shares element references and would
    // observe the mutation symmetrically.
    const activities: Activity[] = [
      { activity_type: 'screentime', end_time: d(15, 5), id: 'a', start_time: d(14, 50) },
      { activity_type: 'screentime', end_time: d(15, 10), id: 'b', start_time: d(15, 5) },
    ]
    const snapshot = activities.map((a) => ({
      ...a,
      end_time: a.end_time ? new Date(a.end_time) : undefined,
      start_time: new Date(a.start_time),
    }))
    mergeAdjacentByKey(activities, byType, 5 * 60 * 1000)
    expect(activities).toEqual(snapshot)
  })

  it('returns empty array for empty input', () => {
    expect(mergeAdjacentByKey([], byType, 60 * 1000)).toEqual([])
  })
})

describe('mergeScreentimeActivities', () => {
  const d = (h: number, m = 0) => new Date(Date.UTC(2026, 0, 1, h, m, 0))

  const screentime = (
    start: Date,
    end: Date,
    categoryPath: string,
    id: string,
    source = 'rescuetime',
  ): Activity =>
    ({
      activity_type: 'screentime',
      data: { category_path: categoryPath },
      end_time: end,
      id,
      source,
      start_time: start,
    }) as Activity

  it('merges two adjacent same-category screentime spans (the reported bug)', () => {
    // Communication 15:50-16:05 and another Communication 16:05-16:10.
    const activities: Activity[] = [
      screentime(d(15, 50), d(16, 5), 'Communication', 'a'),
      screentime(d(16, 5), d(16, 10), 'Communication', 'b'),
    ]
    const result = mergeScreentimeActivities(activities, 10 * 60 * 1000)
    expect(result).toHaveLength(1)
    expect(result[0].start_time).toEqual(d(15, 50))
    expect(result[0].end_time).toEqual(d(16, 10))
  })

  it('merges same-category spans across different sources', () => {
    // rescuetime + activitywatch both reporting Communication for overlapping
    // windows should fold to one bar — we key only on category_path.
    const activities: Activity[] = [
      screentime(d(15, 50), d(16, 5), 'Communication', 'a', 'rescuetime'),
      screentime(d(16, 0), d(16, 10), 'Communication', 'b', 'activitywatch'),
    ]
    const result = mergeScreentimeActivities(activities, 5 * 60 * 1000)
    expect(result).toHaveLength(1)
    expect(result[0].end_time).toEqual(d(16, 10))
  })

  it('does not merge different categories', () => {
    const activities: Activity[] = [
      screentime(d(15, 50), d(16, 5), 'Communication', 'a'),
      screentime(d(16, 5), d(16, 10), 'Coding', 'b'),
    ]
    expect(mergeScreentimeActivities(activities, 60 * 60 * 1000)).toHaveLength(2)
  })

  it('does not merge same category across a long gap', () => {
    const activities: Activity[] = [
      screentime(d(10), d(10, 30), 'Communication', 'a'),
      // 30-min gap — exceeds 10-min merge gap
      screentime(d(11), d(11, 30), 'Communication', 'b'),
    ]
    expect(mergeScreentimeActivities(activities, 10 * 60 * 1000)).toHaveLength(2)
  })
})
