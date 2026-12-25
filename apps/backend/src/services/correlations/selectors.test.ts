import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as db from '../../db/index.ts'
import { inProcessUserRegex } from '../../test/in-process-user-regex.ts'
import { getUserTimezone } from '../settings.ts'
import { computeContinuous } from './continuous.ts'
import { resolveSelector, unionMinutesPerDay } from './selectors.ts'

vi.mock('../../db', () => ({
  getEffectiveActivitiesInRange: vi.fn(),
  getDailyNutrientTotals: vi.fn(),
  getMealFlagsInRange: vi.fn(),
  getMealLogCompletedInRange: vi.fn(),
  getNutritionCompleteDaysInRange: vi.fn(),
  getProductivity: vi.fn(),
  getTimeSeries: vi.fn(),
  listActivityIntervalsWithPeople: vi.fn(),
  resolveLivePersonIds: vi.fn(),
}))

vi.mock('../settings.ts', () => ({ getUserTimezone: vi.fn() }))

const start = new Date('2024-01-01T00:00:00Z')
const end = new Date('2024-01-05T23:59:59Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([])
  vi.mocked(db.getDailyNutrientTotals).mockResolvedValue([])
  vi.mocked(db.getMealFlagsInRange).mockResolvedValue([])
  vi.mocked(db.getMealLogCompletedInRange).mockResolvedValue([])
  vi.mocked(db.getNutritionCompleteDaysInRange).mockResolvedValue([])
  vi.mocked(db.getProductivity).mockResolvedValue([])
  vi.mocked(db.getTimeSeries).mockResolvedValue([])
  vi.mocked(db.listActivityIntervalsWithPeople).mockResolvedValue([])
  vi.mocked(db.resolveLivePersonIds).mockImplementation(async (_user, ids) =>
    ids.map((id) => ({ id, live_id: id })),
  )
  vi.mocked(getUserTimezone).mockResolvedValue('UTC')
})

describe('resolveSelector - tag', () => {
  test('every day is known; event days are days with a match', async () => {
    vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
      { source: 'manual', start_time: new Date('2024-01-02T10:00:00Z'), activity_type: 'sauna' },
      { source: 'manual', start_time: new Date('2024-01-04T18:00:00Z'), activity_type: 'sauna' },
      { source: 'manual', start_time: new Date('2024-01-04T19:00:00Z'), activity_type: 'coffee' },
    ] as unknown as db.Activity[])

    const resolved = await resolveSelector('user', { kind: 'tag', pattern: 'sauna' }, start, end)

    // Absence of a tag is a known no-event, so all 5 days are known.
    expect(resolved.knownDays).toHaveLength(5)
    expect(resolved.eventDays.sort()).toEqual(['2024-01-02', '2024-01-04'])
    // Daily count: one sauna on the 2nd, one on the 4th.
    expect(resolved.daily.get('2024-01-04')).toBe(1)
  })
})

describe('resolveSelector - a pattern that is no valid regular expression', () => {
  test('is searched for as plain text in activities and productivity', async () => {
    vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
      { activity_type: 'Tea (green)', source: 'manual', start_time: new Date('2024-01-02T10:00:00Z') },
      { activity_type: 'tea', source: 'manual', start_time: new Date('2024-01-03T10:00:00Z') },
    ])
    vi.mocked(db.getProductivity).mockResolvedValue([
      { activity: 'c++ (ide)', duration_sec: 60, start_time: new Date('2024-01-04T10:00:00Z') },
      { activity: 'c', duration_sec: 60, start_time: new Date('2024-01-05T10:00:00Z') },
    ] as unknown as Awaited<ReturnType<typeof db.getProductivity>>)

    const tag = await resolveSelector(
      'user',
      { kind: 'tag', pattern: 'tea (' },
      start,
      end,
      inProcessUserRegex,
    )
    const app = await resolveSelector(
      'user',
      { kind: 'productivity_app', pattern: 'C++ (' },
      start,
      end,
      inProcessUserRegex,
    )

    expect(tag.eventDays).toEqual(['2024-01-02'])
    expect(app.eventDays).toEqual(['2024-01-04'])
  })
})

describe('resolveSelector - metric event mode', () => {
  test('known days are only days with entries; events pass the threshold', async () => {
    vi.mocked(db.getTimeSeries).mockResolvedValue([
      [new Date('2024-01-02T08:00:00Z'), 3],
      [new Date('2024-01-04T08:00:00Z'), 0],
    ])

    const resolved = await resolveSelector('user', { kind: 'metric', metric: 'back_pain' }, start, end)

    // Only logged days are known (the 0 on the 4th is a known zero, not absence).
    expect(resolved.knownDays.sort()).toEqual(['2024-01-02', '2024-01-04'])
    // Default threshold > 0 -> only the value-3 day is an event.
    expect(resolved.eventDays).toEqual(['2024-01-02'])
  })

  test('agg avg averages multiple entries per day', async () => {
    vi.mocked(db.getTimeSeries).mockResolvedValue([
      [new Date('2024-01-02T08:00:00Z'), 10],
      [new Date('2024-01-02T20:00:00Z'), 20],
    ])

    const resolved = await resolveSelector(
      'user',
      { kind: 'metric', metric: 'weight', agg: 'avg' },
      start,
      end,
    )
    expect(resolved.daily.get('2024-01-02')).toBe(15)
  })

  test('agg avg of an instantaneous-sample metric weighs every 5-minute bin alike', async () => {
    const dense = Array.from({ length: 300 }, (_, i): [Date, number] => [
      new Date(Date.parse('2024-01-02T10:00:00Z') + i * 1000),
      80,
    ])
    vi.mocked(db.getTimeSeries).mockResolvedValue([[new Date('2024-01-02T08:00:00Z'), 20], ...dense])

    const resolved = await resolveSelector(
      'user',
      { kind: 'metric', metric: 'heart_rate', agg: 'avg' },
      start,
      end,
    )
    expect(resolved.daily.get('2024-01-02')).toBe(50)
  })
})

describe('resolveSelector - nutrition', () => {
  test('meal-log-completed zero days are known', async () => {
    vi.mocked(db.getDailyNutrientTotals).mockResolvedValue([
      { date: '2024-01-02', nutrient: 'carbs', total: 120 },
    ])
    vi.mocked(db.getMealLogCompletedInRange).mockResolvedValue(['2024-01-02', '2024-01-03'])

    const resolved = await resolveSelector('user', { kind: 'nutrition', nutrient: 'carbs' }, start, end)

    // Day 3 was marked complete with no meal -> known zero.
    expect(resolved.knownDays.sort()).toEqual(['2024-01-02', '2024-01-03'])
    expect(resolved.daily.get('2024-01-03')).toBe(0)
    // Only the day with carbs > 0 is an event.
    expect(resolved.eventDays).toEqual(['2024-01-02'])
  })
})

describe('resolveSelector - sensitivity', () => {
  const GLUTEN = '11111111-1111-4111-8111-111111111111'
  const DAIRY = '22222222-2222-4222-8222-222222222222'
  const meal = (time: string, flag_ids: string[]) => ({ flag_ids, id: time, time: new Date(time) })

  beforeEach(() => {
    vi.mocked(db.getMealFlagsInRange).mockResolvedValue([
      meal('2024-01-01T08:00:00Z', [GLUTEN]),
      meal('2024-01-01T12:00:00Z', [GLUTEN, DAIRY]),
      meal('2024-01-02T12:00:00Z', [DAIRY]),
      meal('2024-01-04T23:30:00Z', [GLUTEN]),
    ])
    vi.mocked(db.getMealLogCompletedInRange).mockResolvedValue(['2024-01-02', '2024-01-03'])
  })

  test('counts flagged meals per local day; days with a meal or marked complete are known, others unknown', async () => {
    const resolved = await resolveSelector('user', { flag: GLUTEN, kind: 'sensitivity' }, start, end)

    expect(Object.fromEntries(resolved.daily)).toEqual({
      '2024-01-01': 2,
      '2024-01-02': 0,
      '2024-01-03': 0,
      '2024-01-04': 1,
    })
    expect(resolved.knownDays.sort()).toEqual(['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04'])
    expect(resolved.daily.has('2024-01-05')).toBe(false)
    expect(resolved.eventDays.sort()).toEqual(['2024-01-01', '2024-01-04'])
    expect(resolved.completeDays).toEqual(['2024-01-02', '2024-01-03'])
  })

  test("counts a meal on the user's local day, the day meal_log_completed marks", async () => {
    vi.mocked(getUserTimezone).mockResolvedValue('Europe/Stockholm')
    vi.mocked(db.getMealFlagsInRange).mockResolvedValue([
      meal('2023-12-31T23:30:00Z', [GLUTEN]),
      meal('2024-01-04T23:30:00Z', [GLUTEN]),
      meal('2024-01-05T23:30:00Z', [GLUTEN]),
    ])
    vi.mocked(db.getMealLogCompletedInRange).mockResolvedValue([])

    const resolved = await resolveSelector('user', { flag: GLUTEN, kind: 'sensitivity' }, start, end)

    expect(Object.fromEntries(resolved.daily)).toEqual({ '2024-01-01': 1, '2024-01-05': 1 })
    expect(db.getMealLogCompletedInRange).toHaveBeenCalledWith('user', '2024-01-01', '2024-01-05')
  })

  test('a threshold picks the event days from the daily count', async () => {
    const resolved = await resolveSelector(
      'user',
      { flag: GLUTEN, kind: 'sensitivity', threshold: { op: 'gte', value: 2 } },
      start,
      end,
    )
    expect(resolved.eventDays).toEqual(['2024-01-01'])
  })
})

describe('sensitivity vs the next night', () => {
  test("lag_days 1 pairs a day's flagged meals with the sleep that follows, stamped on the wake-up day", async () => {
    const GLUTEN = '11111111-1111-4111-8111-111111111111'
    vi.mocked(db.getMealFlagsInRange).mockResolvedValue(
      ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04'].map((day, i) => ({
        flag_ids: i % 2 === 0 ? [GLUTEN] : [],
        id: day,
        time: new Date(`${day}T18:00:00Z`),
      })),
    )
    // A night's sleep_score is stamped on the day it ends (Garmin's calendarDate at 12:00 UTC, Oura's day).
    vi.mocked(db.getTimeSeries).mockResolvedValue([
      [new Date('2024-01-02T12:00:00Z'), 60],
      [new Date('2024-01-03T12:00:00Z'), 80],
      [new Date('2024-01-04T12:00:00Z'), 60],
      [new Date('2024-01-05T12:00:00Z'), 80],
    ])
    const trigger = await resolveSelector('user', { flag: GLUTEN, kind: 'sensitivity' }, start, end)
    const outcome = await resolveSelector('user', { kind: 'metric', metric: 'sleep_score' }, start, end)
    const correlate = (lagDays: number) =>
      computeContinuous({
        lagDays,
        outcomeDaily: outcome.daily,
        outcomeKnown: outcome.knownDays,
        triggerDaily: trigger.daily,
        triggerKnown: trigger.knownDays,
      }).group_comparison

    expect(correlate(1)).toMatchObject({ mean_with: 60, mean_without: 80, n_with: 2, n_without: 2 })
    expect(correlate(0)).toMatchObject({ mean_with: 80, mean_without: 60 })
  })
})

const interval = (from: string, to: string) => ({ end_time: new Date(to), start_time: new Date(from) })

describe('unionMinutesPerDay', () => {
  test('overlapping activities count their union once', () => {
    const daily = unionMinutesPerDay(
      [
        interval('2024-01-02T10:00:00Z', '2024-01-02T11:00:00Z'),
        interval('2024-01-02T10:30:00Z', '2024-01-02T12:00:00Z'),
        interval('2024-01-02T10:40:00Z', '2024-01-02T10:50:00Z'),
        interval('2024-01-03T08:00:00Z', '2024-01-03T08:15:00Z'),
      ],
      start,
      end,
    )
    expect(Object.fromEntries(daily)).toEqual({ '2024-01-02': 120, '2024-01-03': 15 })
  })

  test('an activity over midnight is split between its days, and time outside the range is dropped', () => {
    const daily = unionMinutesPerDay(
      [
        interval('2023-12-31T23:00:00Z', '2024-01-01T00:30:00Z'),
        interval('2024-01-02T23:30:00Z', '2024-01-03T00:45:00Z'),
        interval('2024-01-05T23:00:00Z', '2024-01-06T02:00:00Z'),
      ],
      start,
      end,
    )
    expect(Object.fromEntries(daily)).toEqual({
      '2024-01-01': 30,
      '2024-01-02': 30,
      '2024-01-03': 45,
      '2024-01-05': 60,
    })
  })

  test('an empty or inverted interval counts nothing', () => {
    expect(
      unionMinutesPerDay([interval('2024-01-02T10:00:00Z', '2024-01-02T10:00:00Z')], start, end).size,
    ).toBe(0)
  })
})

describe('resolveSelector - people', () => {
  test('minutes per day with people, every day known', async () => {
    vi.mocked(db.listActivityIntervalsWithPeople).mockResolvedValue([
      interval('2024-01-02T10:00:00Z', '2024-01-02T11:30:00Z'),
    ])
    const resolved = await resolveSelector('user', { kind: 'people' }, start, end)
    expect(db.listActivityIntervalsWithPeople).toHaveBeenCalledWith('user', start, end, undefined)
    expect(Object.fromEntries(resolved.daily)).toEqual({ '2024-01-02': 90 })
    expect(resolved.eventDays).toEqual(['2024-01-02'])
    expect(resolved.knownDays).toHaveLength(5)
  })

  test('one person: asks for that person, and a threshold picks the event days', async () => {
    const personId = '11111111-1111-4111-8111-111111111111'
    vi.mocked(db.listActivityIntervalsWithPeople).mockResolvedValue([
      interval('2024-01-02T10:00:00Z', '2024-01-02T10:20:00Z'),
      interval('2024-01-03T10:00:00Z', '2024-01-03T12:00:00Z'),
    ])
    const resolved = await resolveSelector(
      'user',
      { kind: 'people', person_id: personId, threshold: { op: 'gte', value: 60 } },
      start,
      end,
    )
    expect(db.listActivityIntervalsWithPeople).toHaveBeenCalledWith('user', start, end, personId)
    expect(resolved.eventDays).toEqual(['2024-01-03'])
  })

  test('a person merged into another reads as the person it was merged into', async () => {
    const source = '22222222-2222-4222-8222-222222222222'
    const target = '11111111-1111-4111-8111-111111111111'
    vi.mocked(db.resolveLivePersonIds).mockResolvedValue([{ id: source, live_id: target }])
    vi.mocked(db.listActivityIntervalsWithPeople).mockResolvedValue([
      interval('2024-01-02T10:00:00Z', '2024-01-02T10:30:00Z'),
    ])
    const resolved = await resolveSelector('user', { kind: 'people', person_id: source }, start, end)
    expect(db.listActivityIntervalsWithPeople).toHaveBeenCalledWith('user', start, end, target)
    expect(Object.fromEntries(resolved.daily)).toEqual({ '2024-01-02': 30 })
  })

  test('a deleted or unknown person reads as no time on every known day', async () => {
    vi.mocked(db.resolveLivePersonIds).mockResolvedValue([])
    const resolved = await resolveSelector(
      'user',
      { kind: 'people', person_id: '99999999-9999-4999-8999-999999999999' },
      start,
      end,
    )
    expect(resolved.daily.size).toBe(0)
    expect(resolved.knownDays).toHaveLength(5)
  })
})
