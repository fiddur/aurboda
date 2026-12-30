import type { GoalProgress } from '@aurboda/api-spec'

import { getMetricDisplayName } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { NotificationRecord } from '../db/types.ts'

import {
  goalOutOfRangeDedupeKey,
  goalOutOfRangeText,
  goalRangeStep,
  goalRangeWindowDay,
  isOverMax,
  outOfRangeData,
} from './goal-out-of-range.ts'

const zoneId = 'a0000002-0000-4000-8000-000000000002'
const stepsId = 'a0000003-0000-4000-8000-000000000003'
const benchId = 'b0000001-0000-4000-8000-000000000001'
const rhrId = 'c0000001-0000-4000-8000-000000000001'

const zone5 = (current: number, extra: Partial<GoalProgress> = {}): GoalProgress =>
  ({
    current,
    goal_type: 'metric',
    id: zoneId,
    losing_tomorrow: 0,
    max: 600,
    metric: 'hr_zone_5_sec',
    min: 300,
    unit: 'sec',
    window: '7d',
    ...extra,
  }) as GoalProgress

const steps = (current: number, extra: Partial<GoalProgress> = {}): GoalProgress =>
  ({
    current,
    goal_type: 'metric',
    id: stepsId,
    losing_tomorrow: 0,
    max: 100000,
    metric: 'steps',
    unit: 'count',
    window: '7d',
    ...extra,
  }) as GoalProgress

const bench = (current: number): GoalProgress => ({
  activity_type: 'strength_training',
  activity_type_name: 'Strength Training',
  aggregation: 'max',
  current,
  filter_field: 'sets.exercise',
  filter_value: 'Bench Press',
  goal_type: 'measure',
  id: benchId,
  losing_tomorrow: 0,
  max: 100,
  measure: 'e1rm',
  unit: 'kg',
  window: '30d',
})

const rhrTrend = (current: number, extra: Partial<GoalProgress> = {}): GoalProgress =>
  ({
    current,
    display_period: 'day',
    display_unit: 'bpm',
    goal_type: 'trend',
    id: rhrId,
    max: 60,
    pattern: 'resting_heart_rate',
    source_type: 'metric',
    ...extra,
  }) as GoalProgress

describe('isOverMax', () => {
  test('exactly the max is in range, below the min is in range', () => {
    expect(isOverMax(zone5(600))).toBe(false)
    expect(isOverMax(zone5(601))).toBe(true)
    expect(isOverMax(zone5(100))).toBe(false)
  })

  test('a goal with only a min is never over', () => {
    expect(isOverMax(zone5(5000, { max: undefined }))).toBe(false)
  })
})

describe('goalRangeStep', () => {
  test('no stored row and over: stored as over, nothing raised', () => {
    expect(goalRangeStep([zone5(720)], [])).toEqual({
      drop: [],
      raise: [],
      save: [{ goal_id: zoneId, max: 600, over: true }],
    })
  })

  test('no stored row and in range: stored as in range', () => {
    expect(goalRangeStep([zone5(400)], [])).toEqual({
      drop: [],
      raise: [],
      save: [{ goal_id: zoneId, max: 600, over: false }],
    })
  })

  test('in range to over raises and stores over', () => {
    const now = zone5(720)
    expect(goalRangeStep([now], [{ goal_id: zoneId, max: 600, over: false }])).toEqual({
      drop: [],
      raise: [now],
      save: [{ goal_id: zoneId, max: 600, over: true }],
    })
  })

  test('over to in range stores in range and raises nothing', () => {
    expect(goalRangeStep([zone5(500)], [{ goal_id: zoneId, max: 600, over: true }])).toEqual({
      drop: [],
      raise: [],
      save: [{ goal_id: zoneId, max: 600, over: false }],
    })
  })

  test('no change does nothing', () => {
    const none = { drop: [], raise: [], save: [] }
    expect(goalRangeStep([zone5(720)], [{ goal_id: zoneId, max: 600, over: true }])).toEqual(none)
    expect(goalRangeStep([zone5(400)], [{ goal_id: zoneId, max: 600, over: false }])).toEqual(none)
  })

  test('a changed max takes a new baseline without raising', () => {
    expect(goalRangeStep([zone5(720)], [{ goal_id: zoneId, max: 900, over: false }])).toEqual({
      drop: [],
      raise: [],
      save: [{ goal_id: zoneId, max: 600, over: true }],
    })
  })

  test('a goal with only a min is ignored and its stored row dropped', () => {
    expect(
      goalRangeStep([zone5(720, { max: undefined })], [{ goal_id: zoneId, max: 600, over: false }]),
    ).toEqual({ drop: [zoneId], raise: [], save: [] })
  })

  test('a stored row whose goal is gone is dropped', () => {
    expect(goalRangeStep([], [{ goal_id: zoneId, max: 600, over: true }])).toEqual({
      drop: [zoneId],
      raise: [],
      save: [],
    })
  })

  test('below the min and exactly the max both count as in range', () => {
    const stored = [{ goal_id: zoneId, max: 600, over: false }]
    expect(goalRangeStep([zone5(100)], stored).raise).toEqual([])
    expect(goalRangeStep([zone5(600)], stored).raise).toEqual([])
  })

  test('measure and trend goals go the same way', () => {
    const stored = [
      { goal_id: benchId, max: 100, over: false },
      { goal_id: rhrId, max: 60, over: false },
    ]
    const step = goalRangeStep([bench(105), rhrTrend(62)], stored)
    expect(step.raise.map((p) => p.id)).toEqual([benchId, rhrId])
    expect(step.save).toEqual([
      { goal_id: benchId, max: 100, over: true },
      { goal_id: rhrId, max: 60, over: true },
    ])
  })
})

describe('goalRangeWindowDay', () => {
  test('a 7d goal: the window’s first day', () => {
    expect(goalRangeWindowDay(zone5(720), new Date('2026-05-04T10:00:00Z'), 'UTC')).toBe('2026-04-28')
  })

  test('follows the local date where it differs from UTC', () => {
    expect(goalRangeWindowDay(zone5(720), new Date('2026-05-04T23:30:00Z'), 'Europe/Stockholm')).toBe(
      '2026-04-29',
    )
  })

  test('a 24h window starts on the previous local day', () => {
    expect(goalRangeWindowDay(zone5(720, { window: '24h' }), new Date('2026-05-04T10:00:00Z'), 'UTC')).toBe(
      '2026-05-03',
    )
  })

  test('a trend goal uses today', () => {
    expect(goalRangeWindowDay(rhrTrend(62), new Date('2026-05-04T23:30:00Z'), 'Europe/Stockholm')).toBe(
      '2026-05-05',
    )
  })
})

test('goalOutOfRangeDedupeKey', () => {
  expect(goalOutOfRangeDedupeKey(zoneId, '2026-04-28')).toBe(`goal_out_of_range:${zoneId}:2026-04-28`)
})

describe('goalOutOfRangeText', () => {
  test('a Zone 5 goal in minutes', () => {
    expect(goalOutOfRangeText(zone5(720))).toEqual({
      title: `${getMetricDisplayName('hr_zone_5_sec')}: 12 min, over your 10 min`,
    })
  })

  test('an hour or more in hours and minutes', () => {
    expect(goalOutOfRangeText(zone5(4500, { max: 3600 })).title).toBe('Zone 5: 1h 15m, over your 1h 0m')
  })

  test('steps with thousands separators', () => {
    expect(goalOutOfRangeText(steps(123456)).title).toBe('Steps: 123,456, over your 100,000')
  })

  test('distance in km', () => {
    expect(goalOutOfRangeText(steps(52340, { max: 50000, metric: 'distance', unit: 'm' })).title).toBe(
      'Distance: 52.3 km, over your 50.0 km',
    )
  })

  test('a measure goal in kg', () => {
    expect(goalOutOfRangeText(bench(105.25)).title).toBe(
      'Bench Press · Best e1RM: 105.3 kg, over your 100 kg',
    )
  })

  test('a trend goal with its display unit, named by the metric', () => {
    expect(goalOutOfRangeText(rhrTrend(62.456)).title).toBe(
      `${getMetricDisplayName('resting_heart_rate')}: 62.46 bpm, over your 60 bpm`,
    )
  })

  test('a trend goal not from a metric names its source in words', () => {
    expect(
      goalOutOfRangeText(
        rhrTrend(5, { display_unit: 'per week', max: 4, pattern: 'coffee', source_type: 'activity_type' }),
      ).title,
    ).toBe('Coffee: 5 per week, over your 4 per week')
  })

  test('equal rounded texts leave out the value', () => {
    expect(goalOutOfRangeText(zone5(610)).title).toBe('Zone 5: over your 10 min')
  })
})

describe('outOfRangeData', () => {
  const row = (data: unknown) => ({ data }) as NotificationRecord

  test('reads an over row', () => {
    expect(outOfRangeData(row({ goal_id: zoneId, kind: 'over', max: 600 }))).toEqual({ goal_id: zoneId })
  })

  test('rejects other kinds and malformed data', () => {
    expect(outOfRangeData(row({ goal_id: zoneId, kind: 'nudge' }))).toBeNull()
    expect(outOfRangeData(row({ goal_id: 4, kind: 'over' }))).toBeNull()
    expect(outOfRangeData(row(null))).toBeNull()
  })
})
