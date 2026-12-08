import type { ActivitySessionGroup, ActivitySessions } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { Activity } from '../../state/api'

import {
  buildActivityStatRows,
  buildFieldRows,
  buildListTables,
  buildMetricRows,
  buildTimeRows,
  formatListCell,
  garminConnectActivityUrl,
  isSleepType,
  sourceDataEntries,
  typicalAvgHr,
} from './activityStats'

const baseActivity = (overrides: Partial<Activity> = {}): Activity =>
  ({
    id: 'a1',
    activity_type: 'running',
    start_time: new Date('2026-06-01T09:57:00Z'),
    ...overrides,
  }) as Activity

const input = (overrides: Partial<Parameters<typeof buildActivityStatRows>[0]> = {}) => ({
  activity: baseActivity(),
  displayStart: new Date('2026-06-01T09:57:00Z'),
  displayEnd: new Date('2026-06-01T10:28:00Z'),
  durationLabel: 'Duration',
  totalCalories: undefined,
  sleepMinutes: undefined,
  ...overrides,
})

describe('buildActivityStatRows', () => {
  test('always emits a Time row', () => {
    const rows = buildActivityStatRows(input({ displayEnd: undefined }))
    expect(rows[0]?.label).toBe('Time')
    expect(rows.find((r) => r.label === 'Duration')).toBeUndefined()
  })

  test('emits Duration row only when displayEnd is present', () => {
    const rows = buildActivityStatRows(input())
    expect(rows.find((r) => r.label === 'Duration')?.value).toBe('31m')
  })

  test('uses custom duration label (e.g. "In Bed" for sleep)', () => {
    const rows = buildActivityStatRows(input({ durationLabel: 'In Bed' }))
    expect(rows.find((r) => r.label === 'In Bed')).toBeDefined()
    expect(rows.find((r) => r.label === 'Duration')).toBeUndefined()
  })

  test('emits all populated metric rows in order', () => {
    const rows = buildActivityStatRows(
      input({
        activity: baseActivity({
          distance: 2770,
          avg_pace: 651,
          avg_cadence: 153,
          avg_hr: 122,
          max_hr: 136,
          avg_hrv: 45,
        }),
        totalCalories: 193,
      }),
    )
    expect(rows.map((r) => r.label)).toEqual([
      'Time',
      'Duration',
      'Distance',
      'Avg Pace',
      'Avg Cadence',
      'Avg HR',
      'Max HR',
      'Active Calories',
      'Avg HRV',
    ])
    expect(rows.find((r) => r.label === 'Distance')?.value).toBe('2.77 km')
    expect(rows.find((r) => r.label === 'Avg Cadence')?.value).toBe('153 spm')
    expect(rows.find((r) => r.label === 'Avg HR')?.value).toBe('122 bpm')
    expect(rows.find((r) => r.label === 'Max HR')?.value).toBe('136 bpm')
    expect(rows.find((r) => r.label === 'Active Calories')?.value).toBe('193 kcal')
  })

  test('omits rows whose underlying data is missing', () => {
    const rows = buildActivityStatRows(input())
    expect(rows.find((r) => r.label === 'Distance')).toBeUndefined()
    expect(rows.find((r) => r.label === 'Avg Pace')).toBeUndefined()
    expect(rows.find((r) => r.label === 'Avg Cadence')).toBeUndefined()
    expect(rows.find((r) => r.label === 'Active Calories')).toBeUndefined()
  })

  test('emits Asleep row when sleepMinutes provided', () => {
    const rows = buildActivityStatRows(input({ sleepMinutes: 425 }))
    expect(rows.find((r) => r.label === 'Asleep')?.value).toBe('7h 5m')
  })
})

describe('buildActivityStatRows: source summary fields', () => {
  test('total calories with the active part, steps only when walked, body battery and elevation', () => {
    const rows = buildActivityStatRows(
      input({
        activity: baseActivity({
          body_battery_after: 54,
          body_battery_before: 56,
          calories: 51,
          elevation_gain: 120.4,
          elevation_loss: 118,
          steps: 0,
        }),
        totalCalories: 12,
      }),
    )
    const value = (label: string) => rows.find((r) => r.label === label)?.value
    expect(value('Calories')).toBe('51 kcal · 12 active')
    expect(value('Active Calories')).toBeUndefined()
    expect(value('Steps')).toBeUndefined()
    expect(value('Body Battery')).toBe('56 → 54')
    expect(value('Elevation')).toBe('+120 m / −118 m')
  })

  test('steps summed from Health Connect step records are marked as estimated', () => {
    const steps = (activity: Activity) =>
      buildMetricRows({ activity, sleepMinutes: undefined, totalCalories: undefined }).find(
        (r) => r.label === 'Steps',
      )
    expect(steps(baseActivity({ steps: 3324, steps_estimated: true }))).toEqual({
      label: 'Steps',
      title: 'Summed from the step records the recording app wrote to Health Connect during the activity',
      value: '≈ 3324',
    })
    expect(steps(baseActivity({ steps: 3360 }))).toEqual({ label: 'Steps', value: '3360' })
  })
})

describe('buildMetricRows: typical Avg HR', () => {
  const activity = baseActivity({ avg_hr: 124.6 })

  test("without a typical value the row is the activity's own", () => {
    const row = buildMetricRows({ activity, sleepMinutes: undefined, totalCalories: undefined }).find(
      (r) => r.label === 'Avg HR',
    )
    expect(row).toEqual({ label: 'Avg HR', value: '125 bpm' })
  })

  test('with a typical value it follows, with the group and how it was built', () => {
    const row = buildMetricRows({
      activity,
      sleepMinutes: undefined,
      totalCalories: undefined,
      typicalAvgHr: { count: 12, field_label: 'Session name', median: 117.6, value: 'Yin yoga' },
    }).find((r) => r.label === 'Avg HR')
    expect(row).toEqual({
      label: 'Avg HR',
      title: 'Median average heart rate over 12 sessions with the same Session name',
      value: '125 bpm · typically 118 (12 Yin yoga)',
    })
  })

  test("a typical value equal to the activity's is still shown", () => {
    const row = buildMetricRows({
      activity,
      sleepMinutes: undefined,
      totalCalories: undefined,
      typicalAvgHr: { count: 3, field_label: 'Session name', median: 125, value: 'Flow' },
    }).find((r) => r.label === 'Avg HR')
    expect(row?.value).toBe('125 bpm · typically 125 (3 Flow)')
  })
})

describe('typicalAvgHr', () => {
  const group = (overrides: Partial<ActivitySessionGroup>): ActivitySessionGroup => ({
    avg_hr_count: 5,
    count: 5,
    first_start_time: '2026-01-01T10:00:00Z',
    last_start_time: '2026-10-01T10:00:00Z',
    session_ids: [],
    value: 'Yin',
    ...overrides,
  })
  const sessions = (groups: ActivitySessionGroup[], group_by = 'session_name'): ActivitySessions => ({
    activity_type: 'yoga',
    group_by,
    groups,
    sessions: [],
  })

  test('the median of the group with the same value, and how many sessions with HR it is from', () => {
    const data = sessions([
      group({ avg_hr_count: 5, avg_hr_median: 90, value: 'Flow' }),
      group({ avg_hr_count: 4, avg_hr_median: 80, count: 6 }),
    ])
    expect(typicalAvgHr(data, 'session_name', 'Yin')).toEqual({ count: 4, median: 80 })
  })

  test('matches a non-string group value by its string form', () => {
    const data = sessions([group({ avg_hr_count: 5, avg_hr_median: 80, value: 2 })], 'level')
    expect(typicalAvgHr(data, 'level', '2')).toEqual({ count: 5, median: 80 })
  })

  test('nothing for a group of fewer than three sessions', () => {
    expect(
      typicalAvgHr(
        sessions([group({ avg_hr_count: 2, avg_hr_median: 80, count: 2 })]),
        'session_name',
        'Yin',
      ),
    ).toBe(undefined)
  })

  test('nothing when fewer than three of the sessions have an Avg HR (#1228)', () => {
    expect(
      typicalAvgHr(
        sessions([group({ avg_hr_count: 1, avg_hr_median: 118, count: 3 })]),
        'session_name',
        'Yin',
      ),
    ).toBeUndefined()
  })

  test('nothing for a group without a median', () => {
    expect(typicalAvgHr(sessions([group({})]), 'session_name', 'Yin')).toBeUndefined()
  })

  test('nothing without a matching group, or for groups by another field', () => {
    const data = sessions([
      group({ avg_hr_median: 80, value: 'Flow' }),
      group({ avg_hr_median: 70, value: null }),
    ])
    expect(typicalAvgHr(data, 'session_name', 'Yin')).toBeUndefined()
    expect(typicalAvgHr(sessions([group({ avg_hr_median: 80 })]), 'partner', 'Yin')).toBeUndefined()
    expect(typicalAvgHr(undefined, 'session_name', 'Yin')).toBeUndefined()
  })
})

describe('garminConnectActivityUrl', () => {
  test('links to the activity on Garmin Connect', () => {
    expect(garminConnectActivityUrl(24637616891)).toBe(
      'https://connect.garmin.com/modern/activity/24637616891',
    )
  })
})

describe('buildFieldRows', () => {
  const schema = {
    fields: [
      { is_categorical: true, label: 'Session name', name: 'session_name', type: 'string' as const },
      { name: 'props', type: 'boolean' as const },
      { name: 'weight', type: 'number' as const, unit: 'kg' },
      { is_categorical: true, name: 'partner', type: 'string' as const },
    ],
  }

  test('declared values in schema order, an empty categorical field to fill in, and rule links', () => {
    const rows = buildFieldRows(
      schema,
      {
        _enriched_by: 'rule-1234567890',
        _titled_by: 'rule-abcdef1234',
        partner: '  ',
        props: true,
        session_name: 'Flow',
        weight: 4,
      },
      { 'rule-1234567890': 'Morning yoga', 'rule-abcdef1234': 'Yoga title from session' },
    )
    expect(rows).toEqual([
      { label: 'Session name', value: 'Flow' },
      { label: 'Props', value: 'Yes' },
      { label: 'Weight', value: '4 kg' },
      { label: 'Partner', missingField: 'partner', value: '' },
      { href: '/deduction-rules/rule-1234567890', label: 'Enriched by', value: 'Morning yoga' },
      { href: '/deduction-rules/rule-abcdef1234', label: 'Titled by', value: 'Yoga title from session' },
    ])
  })

  test('no schema and no rules: nothing', () => {
    expect(buildFieldRows(undefined, { anything: 1 }, undefined)).toEqual([])
  })

  test('skips list fields, which render as their own table', () => {
    const withSets = {
      fields: [
        { name: 'props', type: 'boolean' as const },
        { item_fields: [{ name: 'exercise', type: 'string' as const }], name: 'sets', type: 'list' as const },
      ],
    }
    expect(buildFieldRows(withSets, { props: false, sets: [{ exercise: 'Squat' }] }, undefined)).toEqual([
      { label: 'Props', value: 'No' },
    ])
  })
})

describe('buildListTables', () => {
  const setsField = {
    item_fields: [
      { name: 'exercise', required: true, type: 'string' as const },
      { name: 'weight', type: 'number' as const, unit: 'kg' },
      { name: 'reps', type: 'number' as const },
      { name: 'time', type: 'number' as const, unit: 's' },
    ],
    label: 'Sets',
    name: 'sets',
    type: 'list' as const,
  }
  const schema = { fields: [{ name: 'notes_ok', type: 'boolean' as const }, setsField] }
  const [exercise, weight, reps, time] = setsField.item_fields

  test('Gravl-shaped sets: columns with a value, nulls and undeclared keys left as they are', () => {
    const sets = [
      {
        distance: null,
        exercise: 'Bench press',
        exercise_id: 'g1',
        order: 0,
        reps: 10,
        rpe: null,
        set_type: 'normal',
        time: null,
        weight: 80,
      },
      {
        distance: null,
        exercise: 'Bench press',
        exercise_id: 'g1',
        order: 1,
        reps: 8,
        rpe: 8,
        set_type: 'normal',
        time: null,
        weight: 85,
      },
    ]
    expect(buildListTables(schema, { sets })).toEqual([
      { columns: [exercise, weight, reps], field: setsField, label: 'Sets', rows: sets },
    ])
  })

  test('a time-only set keeps the required exercise column and the time column', () => {
    const sets = [{ exercise: '', time: 60 }]
    expect(buildListTables(schema, { sets })).toEqual([
      { columns: [exercise, time], field: setsField, label: 'Sets', rows: sets },
    ])
  })

  test('skips non-object items, empty arrays, non-arrays and a missing schema', () => {
    expect(buildListTables(schema, { sets: ['x', null, [1], { reps: 5 }] })).toEqual([
      { columns: [exercise, reps], field: setsField, label: 'Sets', rows: [{ reps: 5 }] },
    ])
    expect(buildListTables(schema, { sets: [] })).toEqual([])
    expect(buildListTables(schema, { sets: ['x'] })).toEqual([])
    expect(buildListTables(schema, { sets: 'Bench 10x80' })).toEqual([])
    expect(buildListTables(schema, undefined)).toEqual([])
    expect(buildListTables(undefined, { sets: [{ reps: 5 }] })).toEqual([])
  })
})

describe('formatListCell', () => {
  test('booleans, units and blanks', () => {
    expect(formatListCell(80, 'kg')).toBe('80 kg')
    expect(formatListCell(true)).toBe('Yes')
    expect(formatListCell('Squat')).toBe('Squat')
    expect(formatListCell(null, 'kg')).toBe('')
    expect(formatListCell(undefined)).toBe('')
    expect(formatListCell('  ')).toBe('')
  })
})

describe('sourceDataEntries', () => {
  test('drops declared fields, values the summary shows and blanks; formats objects and long arrays', () => {
    const entries = sourceDataEntries(
      {
        average_hr: 71,
        calories: 51,
        detail_synced: true,
        endTime: '2026-10-07T10:25:31.094Z',
        garmin_activity_id: 24637616891,
        garmin_sets_synced: true,
        max_hr: 97,
        metadata: { device: { type: 1 } },
        note: '',
        run_categories: [{ category: 'low_hr', reasons: [] }],
        run_categories_excluded: ['tempo'],
        session_name: 'Flow',
        sets_source: 'garmin',
        stages: Array.from({ length: 40 }, (_, i) => i),
        startTime: '2026-10-07T10:05:01Z',
        steps: 0,
        _titled_by: 'rule-1234567890',
        _titled_value: 'Flow',
      },
      { fields: [{ name: 'session_name', type: 'string' }] },
    )
    expect(entries).toEqual([
      { key: 'garmin_activity_id', label: 'Garmin activity id', value: '24637616891' },
      { key: 'metadata', label: 'Metadata', value: '{\n  "device": {\n    "type": 1\n  }\n}' },
      { key: 'sets_source', label: 'Sets source', value: 'garmin' },
      { key: 'stages', label: 'Stages', value: '40 items' },
    ])
  })
})

describe('isSleepType', () => {
  test('a night and a nap are sleep, anything else is not', () => {
    expect(isSleepType('sleep')).toBe(true)
    expect(isSleepType('nap')).toBe(true)
    expect(isSleepType('running')).toBe(false)
    expect(isSleepType('rest')).toBe(false)
  })
})

describe('buildTimeRows', () => {
  const start = new Date(2026, 11, 7, 12, 33)
  const end = new Date(2026, 11, 7, 13, 50)

  test('a finished activity shows its end time and duration', () => {
    expect(buildTimeRows({ displayEnd: end, displayStart: start, durationLabel: 'Duration' })).toEqual([
      { label: 'Time', value: '2026-12-07 12:33 – 13:50' },
      { label: 'Duration', value: '1h 17m' },
    ])
  })

  test('a running activity ends at now and its duration is so far', () => {
    expect(
      buildTimeRows({ displayEnd: end, displayStart: start, durationLabel: 'Duration', running: true }),
    ).toEqual([
      { label: 'Time', value: '2026-12-07 12:33 – now' },
      { label: 'Duration', value: '1h 17m so far' },
    ])
  })

  test('without an end only the start shows', () => {
    expect(buildTimeRows({ displayEnd: undefined, displayStart: start, durationLabel: 'Duration' })).toEqual([
      { label: 'Time', value: '2026-12-07 12:33' },
    ])
  })
})
