import type { ActivitySession, ActivityTypeDefinition, StoredExerciseCatalogEntry } from '@aurboda/api-spec'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { MergedActivity } from '../../db/types.ts'

import * as db from '../../db/index.ts'
import { fieldValue } from '../activity-measures.ts'
import {
  buildSessions,
  groupKey,
  groupSessions,
  groupSessionsByItem,
  queryActivitySessions,
  sessionsOptionsFromQuery,
  withPlace,
} from './activity-sessions.ts'

vi.mock('../../db', () => ({
  expandActivityTypes: vi.fn().mockImplementation((_user: string, types: string[]) => Promise.resolve(types)),
  getActivities: vi.fn(),
  getActivityTypeDefinition: vi.fn().mockResolvedValue(undefined),
  getActivityTypeDefinitions: vi.fn(),
  getHrZoneSecsForWindows: vi.fn(),
  getValueHistogramsForWindows: vi.fn(),
  listItemValueIdentities: vi.fn().mockResolvedValue([]),
  getUserSettings: vi.fn().mockResolvedValue(null),
}))

const at = (iso: string) => new Date(iso)

const activity = (
  id: string,
  startIso: string,
  minutes: number,
  data?: Record<string, unknown>,
  extra: Partial<MergedActivity> = {},
): MergedActivity => ({
  activity_type: 'yoga',
  data,
  end_time: new Date(at(startIso).getTime() + minutes * 60_000),
  id,
  source: 'garmin',
  start_time: at(startIso),
  ...extra,
})

const dist = (min: number, q1: number, median: number, q3: number, max: number, avg = median) => ({
  avg,
  max,
  median,
  min,
  q1,
  q3,
  sample_count: 10,
})

const zones = (z1: number, z2: number) => ({ 0: 0, 1: z1, 2: z2, 3: 0, 4: 0, 5: 0 })

const yogaDef: ActivityTypeDefinition = {
  aliases: [],
  color: '#000000',
  data_schema: {
    fields: [
      { is_categorical: true, name: 'session_name', type: 'string' },
      { name: 'props', type: 'boolean' },
    ],
  },
  display_category: 'exercise',
  display_name: 'Yoga',
  is_builtin: true,
  name: 'yoga',
  show_on_timeline: true,
  timers: [],
}

describe('fieldValue', () => {
  test('keeps non-empty trimmed strings, finite numbers and booleans', () => {
    expect(fieldValue('  Flow ')).toBe('Flow')
    expect(fieldValue('   ')).toBeUndefined()
    expect(fieldValue(3)).toBe(3)
    expect(fieldValue(Number.NaN)).toBeUndefined()
    expect(fieldValue(false)).toBe(false)
    expect(fieldValue(null)).toBeUndefined()
    expect(fieldValue({ a: 1 })).toBeUndefined()
    expect(fieldValue([{ exercise: 'Squat', reps: 5 }])).toBeUndefined()
  })
})

describe('sessionsOptionsFromQuery', () => {
  test('maps dates, the group field and the (none) filter', () => {
    expect(
      sessionsOptionsFromQuery({
        filter_field: 'session_name',
        filter_value: '(none)',
        group_by: 'session_name',
        start: '2026-01-01T00:00:00Z',
      }),
    ).toEqual({
      end: undefined,
      filter: { field: 'session_name', value: null },
      groupBy: 'session_name',
      start: at('2026-01-01T00:00:00Z'),
    })
    expect(sessionsOptionsFromQuery({ filter_field: 'x', filter_value: 'a' }).filter).toEqual({
      field: 'x',
      value: 'a',
    })
    expect(sessionsOptionsFromQuery({ category: 'low_hr' }).category).toBe('low_hr')
  })
})

describe('buildSessions', () => {
  test('newest first, with schema fields, zones, and HR from data before samples', () => {
    const older = activity('a', '2026-09-01T07:00:00Z', 26, {
      average_hr: 120,
      max_hr: 160,
      props: true,
      session_name: 'Mobility Flow',
      unrelated: 'x',
    })
    const newer = activity(
      'b',
      '2026-09-02T07:00:00Z',
      40,
      { calories: 90, session_name: '' },
      { source_ids: ['b', 'c'] },
    )

    const sessions = buildSessions(
      [older, newer],
      ['session_name', 'props'],
      new Map([[older, zones(60, 120)]]),
      new Map([
        ['a', dist(80, 100, 110, 130, 170)],
        ['merged:b', dist(60, 70.04, 75.26, 80, 114, 76.4)],
      ]),
    )

    expect(sessions.map((s) => s.id)).toEqual(['merged:b', 'a'])
    expect(sessions[1]).toMatchObject({
      avg_hr: 120,
      duration: 26,
      fields: { props: true, session_name: 'Mobility Flow' },
      hr: { max: 170, median: 110, min: 80, q1: 100, q3: 130, sample_count: 10 },
      hr_zone_secs: zones(60, 120),
      max_hr: 160,
    })
    expect(sessions[0]).toMatchObject({
      avg_hr: 76,
      calories: 90,
      duration: 40,
      fields: {},
      hr: { median: 75.3, q1: 70 },
      max_hr: 114,
    })
    expect(sessions[0]!.hr_zone_secs).toBeUndefined()
  })

  test('HR from samples rounds both the average and the maximum to whole bpm', () => {
    const [session] = buildSessions(
      [activity('a', '2026-09-01T07:00:00Z', 26)],
      [],
      new Map(),
      new Map([['a', dist(60, 70, 75, 80, 151.6, 98.4)]]),
    )
    expect(session).toMatchObject({ avg_hr: 98, max_hr: 152 })
  })

  test('an open-ended session has no duration and no HR, and a NULL title is omitted', () => {
    const [session] = buildSessions(
      [
        {
          ...activity('a', '2026-09-01T07:00:00Z', 0),
          end_time: undefined,
          title: null as unknown as string,
        },
      ],
      [],
      new Map(),
      new Map(),
    )
    expect(session).toMatchObject({ duration: undefined, hr: undefined, id: 'a' })
    expect(session).toHaveProperty('title', undefined)
  })
})

describe('withPlace', () => {
  test('the resolved place replaces a data field named place, and no place drops it', () => {
    expect(withPlace({ place: 'mat', session_name: 'Yin' }, 'Studio')).toEqual({
      place: 'Studio',
      session_name: 'Yin',
    })
    expect(withPlace({ place: 'mat', session_name: 'Yin' }, null)).toEqual({ session_name: 'Yin' })
  })
})

describe('groupSessions', () => {
  const sessions = buildSessions(
    [
      activity('1', '2026-09-01T07:00:00Z', 20, { average_hr: 100, max_hr: 130, session_name: 'Flow' }),
      activity('2', '2026-09-03T07:00:00Z', 30, { average_hr: 120, max_hr: 150, session_name: 'Flow' }),
      activity('3', '2026-09-05T07:00:00Z', 26, { average_hr: 115, max_hr: 140, session_name: 'Flow' }),
      activity('4', '2026-09-02T07:00:00Z', 40, { average_hr: 80, session_name: 'Yin' }),
      activity('5', '2026-09-06T07:00:00Z', 10, {}),
    ],
    ['session_name'],
    new Map(),
    new Map(),
  ).map((s) => (s.id === '1' || s.id === '2' ? { ...s, hr_zone_secs: zones(60, s.id === '1' ? 0 : 30) } : s))

  test('one group per value, most recently done first, the no-value group last', () => {
    const groups = groupSessions(
      sessions,
      'session_name',
      new Map([[groupKey('Flow'), dist(70, 95, 110, 125, 150)]]),
    )

    expect(groups.map((g) => g.value)).toEqual(['Flow', 'Yin', null])
    expect(groups[0]).toEqual({
      avg_hr_count: 3,
      avg_hr_median: 115,
      count: 3,
      duration_max: 30,
      duration_median: 26,
      duration_min: 20,
      first_start_time: '2026-09-01T07:00:00.000Z',
      hr: { max: 150, median: 110, min: 70, q1: 95, q3: 125, sample_count: 10 },
      hr_zone_secs: { 0: 0, 1: 120, 2: 30, 3: 0, 4: 0, 5: 0 },
      last_start_time: '2026-09-05T07:00:00.000Z',
      max_hr: 150,
      session_ids: ['3', '2', '1'],
      value: 'Flow',
    })
    expect(groups[1]).toMatchObject({ count: 1, duration_median: 40, hr: undefined, hr_zone_secs: undefined })
    expect(groups[1]!.max_hr).toBeUndefined()
    expect(groups[2]).toMatchObject({ count: 1, session_ids: ['5'], value: null })
  })

  test('avg_hr_count counts only the sessions that have an average HR (#1228)', () => {
    const [flow] = groupSessions(
      sessions.map((s) => (s.id === '1' || s.id === '2' ? { ...s, avg_hr: undefined } : s)),
      'session_name',
      new Map(),
    )
    expect(flow).toMatchObject({ avg_hr_count: 1, avg_hr_median: 115, count: 3 })
    const nullGroup = groupSessions(sessions, 'session_name', new Map()).at(-1)
    expect(nullGroup).toMatchObject({ avg_hr_count: 0, avg_hr_median: undefined })
  })

  test('even counts take the mean of the middle two', () => {
    const [flow] = groupSessions(
      sessions.filter((s) => s.id !== '3'),
      'session_name',
      new Map(),
    )
    expect(flow).toMatchObject({ avg_hr_median: 110, duration_median: 25 })
  })
})

describe('queryActivitySessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValue([yogaDef])
  })

  test("queries all time by default, and pools each group from its sessions' histograms", async () => {
    const a = activity('a', '2026-09-01T07:00:00Z', 26, { session_name: 'Flow' })
    const b = activity('b', '2026-09-02T07:00:00Z', 30, { session_name: 'Flow' })
    const open = { ...activity('c', '2026-09-03T07:00:00Z', 0), end_time: undefined }
    vi.mocked(db.getActivities).mockResolvedValue([a, b, open])
    vi.mocked(db.getHrZoneSecsForWindows).mockResolvedValue([zones(60, 0), undefined])
    vi.mocked(db.getValueHistogramsForWindows).mockResolvedValue([
      new Map([
        [80, 1],
        [100, 2],
        [120, 1],
      ]),
      new Map([[130, 1]]),
    ])

    const result = await queryActivitySessions('u', 'yoga', { groupBy: 'session_name' })

    const [, types, start, , filters, , categoryMap] = vi.mocked(db.getActivities).mock.calls[0]!
    expect(types).toEqual(['yoga'])
    expect(start).toEqual(new Date(0))
    expect(filters).toBeUndefined()
    expect(categoryMap?.get('yoga')).toBe('exercise')

    const windows = [
      { end: a.end_time, start: a.start_time },
      { end: b.end_time, start: b.start_time },
    ]
    expect(vi.mocked(db.getHrZoneSecsForWindows).mock.calls[0]![1]).toEqual(windows)
    expect(vi.mocked(db.getValueHistogramsForWindows).mock.calls[0]!.slice(1)).toEqual([
      'heart_rate',
      windows,
    ])

    expect(result.sessions.map((s) => [s.id, s.hr_zone_secs?.[1], s.hr?.median, s.hr?.max])).toEqual([
      ['c', undefined, undefined, undefined],
      ['b', undefined, 130, 130],
      ['a', 60, 100, 120],
    ])
    expect(
      result.groups?.map((g) => [g.value, g.count, g.hr?.sample_count, g.hr?.median, g.hr?.max]),
    ).toEqual([
      ['Flow', 2, 5, 100, 130],
      [null, 1, undefined, undefined, undefined],
    ])
  })

  test('filters on the merged value, and returns no groups without group_by', async () => {
    vi.mocked(db.getActivities).mockResolvedValue([
      activity('a', '2026-09-01T07:00:00Z', 20, { session_name: 'Flow' }),
      activity('b', '2026-09-02T07:00:00Z', 20, { session_name: 'Yin' }),
      activity('c', '2026-09-03T07:00:00Z', 20, { session_name: ' ' }),
    ])
    vi.mocked(db.getHrZoneSecsForWindows).mockResolvedValue([])
    vi.mocked(db.getValueHistogramsForWindows).mockResolvedValue([])

    const flow = await queryActivitySessions('u', 'yoga', {
      end: at('2026-09-26T00:00:00Z'),
      filter: { field: 'session_name', value: 'Flow' },
      start: at('2026-01-01T00:00:00Z'),
    })

    expect(vi.mocked(db.getActivities).mock.calls[0]!.slice(2, 5)).toEqual([
      at('2026-01-01T00:00:00Z'),
      at('2026-09-26T00:00:00Z'),
      undefined,
    ])
    expect(flow.sessions.map((s) => s.id)).toEqual(['a'])
    expect(flow.groups).toBeUndefined()

    const none = await queryActivitySessions('u', 'yoga', { filter: { field: 'session_name', value: null } })
    expect(none.sessions.map((s) => s.id)).toEqual(['c'])
  })

  test('nothing timed → no zone query', async () => {
    vi.mocked(db.getActivities).mockResolvedValue([])
    vi.mocked(db.getValueHistogramsForWindows).mockResolvedValue([])

    const result = await queryActivitySessions('u', 'yoga')

    expect(db.getHrZoneSecsForWindows).not.toHaveBeenCalled()
    expect(result).toEqual({ activity_type: 'yoga', group_by: undefined, groups: undefined, sessions: [] })
  })
})

describe('queryActivitySessions over list items', () => {
  const strengthDef: ActivityTypeDefinition = {
    ...yogaDef,
    data_schema: {
      fields: [
        { name: 'location', type: 'string' },
        {
          item_fields: [
            { is_categorical: true, name: 'exercise', type: 'string' },
            { name: 'weight', type: 'number' },
            { name: 'reps', type: 'number' },
          ],
          name: 'sets',
          type: 'list',
        },
      ],
    },
    display_name: 'Strength',
    name: 'strength_training',
  }

  const lift = (
    id: string,
    startIso: string,
    sets: Record<string, unknown>[],
    extra: Partial<MergedActivity> = {},
  ) => activity(id, startIso, 45, { location: 'Gym', sets }, { activity_type: 'strength_training', ...extra })

  const bench = (weight: number, reps: number, extra = {}) => ({
    exercise: 'Bench Press',
    reps,
    weight,
    ...extra,
  })
  const squat = (weight: number, reps: number) => ({ exercise: 'squat', reps, weight })

  const s1 = lift('s1', '2026-08-01T17:00:00Z', [
    bench(40, 10, { set_type: 'warmup' }),
    bench(80, 5),
    squat(100, 5),
  ])
  const s2 = lift('s2', '2026-09-01T17:00:00Z', [bench(75, 5)])
  const s3 = lift('s3', '2026-09-08T17:00:00Z', [
    { exercise: ' bench press ', reps: 3, weight: 85 },
    { exercise: 'Squat', reps: 3, weight: 100 },
    { exercise: 'squat ', reps: 5, weight: 105 },
  ])
  const s4 = lift('s4', '2026-09-10T17:00:00Z', [{ exercise: '', reps: 10, weight: 20 }])

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValue([strengthDef])
    vi.mocked(db.getActivities).mockResolvedValue([s1, s2, s3, s4])
    vi.mocked(db.getHrZoneSecsForWindows).mockResolvedValue([])
    vi.mocked(db.getValueHistogramsForWindows).mockResolvedValue([])
  })

  test('every session carries measures over its list, and only scalar fields', async () => {
    const result = await queryActivitySessions('u', 'strength_training')
    const byId = new Map(result.sessions.map((s) => [s.id, s]))
    expect(byId.get('s1')).toMatchObject({
      fields: { location: 'Gym' },
      measures: { e1rm: 116.7, max_weight: 100, set_count: 2, volume: 900 },
    })
    expect(byId.get('s1')!.items).toBeUndefined()
    expect(byId.get('s1')!.records).toBeUndefined()
    expect(byId.get('s4')!.measures).toEqual({
      e1rm: 26.7,
      max_reps: 10,
      max_weight: 20,
      set_count: 1,
      total_reps: 10,
      volume: 200,
    })
  })

  test('a type without a list field has no measures', async () => {
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValue([yogaDef])
    vi.mocked(db.getActivities).mockResolvedValue([
      activity('a', '2026-09-01T07:00:00Z', 20, { session_name: 'Flow' }),
    ])
    const result = await queryActivitySessions('u', 'yoga')
    expect(result.sessions[0]!.measures).toBeUndefined()
  })

  test('an item filter keeps the matching sessions with their items, measures and records, judged before start too', async () => {
    const result = await queryActivitySessions('u', 'strength_training', {
      filter: { field: 'sets.exercise', value: 'BENCH PRESS' },
      start: at('2026-08-15T00:00:00Z'),
    })

    expect(vi.mocked(db.getActivities).mock.calls[0]![2]).toEqual(new Date(0))
    expect(result.sessions.map((s) => s.id)).toEqual(['s3', 's2'])
    expect(result.sessions[0]).toMatchObject({
      items: [{ exercise: ' bench press ', reps: 3, weight: 85 }],
      measures: { e1rm: 93.5, max_weight: 85, set_count: 1, volume: 255 },
      records: ['e1rm', 'max_weight'],
    })
    expect(result.sessions[1]).toMatchObject({
      items: [bench(75, 5)],
      measures: { e1rm: 87.5, max_weight: 75, set_count: 1, volume: 375 },
      records: [],
    })
    expect(result.sessions[0]!.fields).toEqual({ location: 'Gym' })
  })

  test('the first session with a value sets its records', async () => {
    const result = await queryActivitySessions('u', 'strength_training', {
      filter: { field: 'sets.exercise', value: 'squat' },
    })
    expect(result.sessions.map((s) => [s.id, s.records, s.measures?.set_count])).toEqual([
      ['s3', ['e1rm', 'max_weight'], 2],
      ['s1', ['e1rm', 'max_weight', 'max_reps'], 1],
    ])
  })

  test('an item filter on (none) keeps the sessions without an item value', async () => {
    const result = await queryActivitySessions('u', 'strength_training', {
      filter: { field: 'sets.exercise', value: null },
    })
    expect(result.sessions.map((s) => s.id)).toEqual(['s4'])
    expect(result.sessions[0]!.items).toBeUndefined()
  })

  test('a scalar group_by outside the schema with an item filter groups by its value', async () => {
    vi.mocked(db.getActivities).mockResolvedValue([
      activity(
        'a',
        '2026-09-01T17:00:00Z',
        45,
        { gym: 'North', sets: [bench(80, 5)] },
        { activity_type: 'strength_training' },
      ),
      activity(
        'b',
        '2026-09-08T17:00:00Z',
        45,
        { gym: 'South', sets: [bench(85, 3)] },
        { activity_type: 'strength_training' },
      ),
    ])

    const result = await queryActivitySessions('u', 'strength_training', {
      filter: { field: 'sets.exercise', value: 'Bench Press' },
      groupBy: 'gym',
    })

    expect(result.groups?.map((g) => [g.value, g.session_ids])).toEqual([
      ['South', ['b']],
      ['North', ['a']],
    ])
  })

  test('group_by an item path: a group per value, combined measures, most recent spelling, (none) last', async () => {
    vi.mocked(db.getHrZoneSecsForWindows).mockResolvedValue([undefined, undefined, undefined, undefined])
    vi.mocked(db.getValueHistogramsForWindows).mockResolvedValue([
      new Map([[100, 1]]),
      new Map([[120, 1]]),
      new Map([[140, 1]]),
      new Map([[90, 1]]),
    ])

    const result = await queryActivitySessions('u', 'strength_training', { groupBy: 'sets.exercise' })

    expect(result.group_by).toBe('sets.exercise')
    expect(
      result.groups?.map((g) => [g.value, g.session_ids, g.count, g.hr?.sample_count, g.hr?.max]),
    ).toEqual([
      ['bench press', ['s3', 's2', 's1'], 3, 3, 140],
      ['Squat', ['s3', 's1'], 2, 2, 140],
      [null, ['s4'], 1, 1, 90],
    ])
    expect(result.groups![0]!.measures).toEqual({
      e1rm: 93.5,
      max_reps: 5,
      max_weight: 85,
      set_count: 3,
      total_reps: 13,
      volume: 1030,
    })
    expect(result.groups![1]!.measures).toEqual({
      e1rm: 122.5,
      max_reps: 5,
      max_weight: 105,
      set_count: 3,
      total_reps: 13,
      volume: 1325,
    })
    expect(result.groups![2]!.measures).toBeUndefined()
    expect(result.groups?.map((g) => g.best_set)).toEqual([
      { reps: 3, weight: 85 },
      { reps: 5, weight: 105 },
      undefined,
    ])
    expect(result.groups![0]).toMatchObject({
      first_start_time: '2026-08-01T17:00:00.000Z',
      last_start_time: '2026-09-08T17:00:00.000Z',
    })

    const s3Session = result.sessions.find((s) => s.id === 's3')!
    expect(s3Session.measures).toEqual({
      e1rm: 122.5,
      max_reps: 5,
      max_weight: 105,
      set_count: 3,
      total_reps: 11,
      volume: 1080,
    })
    expect(s3Session.fields).toEqual({ location: 'Gym' })
  })
})

describe('groupSessionsByItem', () => {
  const session = (id: string, startIso: string): ActivitySession => ({
    activity_type: 'strength_training',
    fields: {},
    id,
    start_time: at(startIso).toISOString(),
  })
  const sets = (exercise: string, ...pairs: [number | null, number | null, string?][]) => ({
    items: pairs.map(([weight, reps, set_type]) => ({ exercise, reps, set_type, weight })),
    normalized: exercise.toLowerCase(),
    value: exercise,
  })
  const pushdown: StoredExerciseCatalogEntry = {
    aliases: [],
    category: 'strength',
    equipment: ['cable'],
    key: 'triceps_pushdown',
    muscles: { forearms: 0.25, triceps: 1 },
    name: 'Triceps Pushdown',
    same_as: { bodybuild: 'x' },
    search_terms: [],
  }
  const resolve = (value: string) => (value.toLowerCase() === 'pushdown' ? pushdown : undefined)

  const a = session('a', '2026-09-01T17:00:00Z')
  const b = session('b', '2026-09-08T17:00:00Z')
  const c = session('c', '2026-09-09T17:00:00Z')
  const itemGroups = new Map([
    ['a', [sets('Pushdown', [40, 12], [50, 9]), sets('Cable fly', [null, 12])]],
    ['b', [sets('Pushdown', [60, 15, 'warmup'], [50, 11], [45, 12])]],
    ['c', []],
  ])
  const groups = groupSessionsByItem([c, b, a], itemGroups, new Map(), resolve)
  const of = (value: string | null) => groups.find((g) => g.value === value)!

  test('a matched value says what exercise it is, with the best set of all its sessions', () => {
    expect(of('Pushdown')).toMatchObject({
      best_set: { reps: 11, weight: 50 },
      catalog_key: 'triceps_pushdown',
      equipment: ['cable'],
      muscle_groups: [
        { muscle_group: 'triceps', weight: 1 },
        { muscle_group: 'forearms', weight: 0.25 },
      ],
    })
  })

  test('an unmatched value has no catalogue fields, nor a best set without a weighted set', () => {
    const fly = of('Cable fly')
    expect(fly.catalog_key).toBeUndefined()
    expect(fly.muscle_groups).toBeUndefined()
    expect(fly.equipment).toBeUndefined()
    expect(fly.best_set).toBeUndefined()
  })

  test('the no-value group has neither', () => {
    const none = of(null)
    expect(none.catalog_key).toBeUndefined()
    expect(none.best_set).toBeUndefined()
    expect(none.measures).toBeUndefined()
  })

  test('without a catalogue the groups still get their best set', () => {
    const plain = groupSessionsByItem([c, b, a], itemGroups, new Map()).find((g) => g.value === 'Pushdown')!
    expect(plain.catalog_key).toBeUndefined()
    expect(plain.muscle_groups).toBeUndefined()
    expect(plain.best_set).toEqual({ reps: 11, weight: 50 })
  })
})
