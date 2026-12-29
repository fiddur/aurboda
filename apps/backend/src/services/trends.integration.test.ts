import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import { insertCustomMetricDefinition } from '../db/custom-metrics.ts'
import {
  addActivityPeople,
  insertActivity,
  insertNote,
  insertPerson,
  upsertUserSettings,
} from '../db/index.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from '../db/time-series.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { dayKeysEndingAt } from './day-keys.ts'
import { calculateMetricTrend, computeEma, firstPeriodWeight, getTrend } from './trends.ts'

const CONTAINER_TIMEOUT = 120_000

describe('getTrend metric integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a cumulative metric trend counts only allowed sources and non-deleted rows', async () => {
    const user = getTestUser()
    const yesterday = new Date()
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    const at = (hour: number) => {
      const d = new Date(yesterday)
      d.setUTCHours(hour, 0, 0, 0)
      return d
    }

    await insertTimeSeries(user, [
      { metric: 'steps', source: 'health_connect_aggregate', time: at(12), value: 1000 },
      { metric: 'steps', source: 'aurboda', time: at(12), value: 200 },
      { metric: 'steps', source: 'garmin', time: at(12), value: 5000 },
      { metric: 'steps', source: 'aurboda', time: at(13), value: 300 },
    ])
    await deleteTimeSeriesPoint(user, 'steps', at(13), 'aurboda')

    const result = await getTrend(user, {
      aggregation: 'sum',
      display_period: 'daily',
      lookback_days: 7,
      missing_days: 'skip',
      pattern: 'steps',
      source_type: 'metric',
    })

    expect(result.current_value).toBeCloseTo(1200)
  })

  test('a trend anchored to a past day ends on that day', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'steps', source: 'aurboda', time: new Date('2026-03-10T12:00:00Z'), value: 4000 },
      { metric: 'steps', source: 'aurboda', time: new Date('2026-03-20T12:00:00Z'), value: 9000 },
    ])

    const result = await getTrend(user, {
      aggregation: 'sum',
      display_period: 'daily',
      end: new Date('2026-03-15T12:00:00Z'),
      lookback_days: 7,
      missing_days: 'skip',
      pattern: 'steps',
      source_type: 'metric',
      tz: 'UTC',
    })

    expect(result.history.at(-1)?.date).toBe('2026-03-15')
    expect(result.history[0]?.date).toBe('2026-03-10')
    expect(result.current_value).toBeCloseTo(4000)
  })

  describe('missing days', () => {
    const daysAgo = (days: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - days)
      d.setUTCHours(12, 0, 0, 0)
      return d
    }
    const ibuprofen = { aggregation: 'sum' as const, name: 'ibuprofen_mg', unit: 'mg' }
    const ibuprofenTrend = (user: string, extra: { aggregation: 'count' | 'sum'; missing_days?: 'skip' }) =>
      getTrend(user, {
        custom_metrics: [ibuprofen],
        display_period: 'daily',
        lookback_days: 7,
        pattern: 'ibuprofen_mg',
        source_type: 'metric',
        ...extra,
      })

    beforeEach(async () => {
      const user = getTestUser()
      await insertCustomMetricDefinition(user, ibuprofen)
      await insertTimeSeries(user, [
        { metric: 'ibuprofen_mg', source: 'aurboda', time: daysAgo(7), unit: 'mg', value: 400 },
      ])
    })

    test('an amount metric falls toward zero on days without samples', async () => {
      const result = await ibuprofenTrend(getTestUser(), { aggregation: 'sum' })

      expect(result.missing_days).toBe('zero')
      expect(result.display_unit).toBe('mg per day')
      expect(result.current_value).toBeGreaterThan(0)
      expect(result.current_value).toBeLessThan(100)
    })

    test('skipping missing days keeps the amount of the sampled day', async () => {
      const result = await ibuprofenTrend(getTestUser(), { aggregation: 'sum', missing_days: 'skip' })

      expect(result.current_value).toBeCloseTo(400)
    })

    test('count is samples per day, zero-filled', async () => {
      const result = await ibuprofenTrend(getTestUser(), { aggregation: 'count' })

      expect(result.aggregation).toBe('count')
      expect(result.current_value).toBeGreaterThan(0)
      expect(result.current_value).toBeLessThan(1)
    })

    test('a level metric is never pulled toward zero', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: daysAgo(14), value: 70 },
        { metric: 'weight', source: 'aurboda', time: daysAgo(7), value: 72 },
      ])

      const result = await getTrend(user, {
        aggregation: 'mean',
        display_period: 'daily',
        lookback_days: 7,
        pattern: 'weight',
        source_type: 'metric',
      })

      expect(result.missing_days).toBe('skip')
      expect(result.current_value).toBeGreaterThan(70)
      expect(result.current_value).toBeLessThan(72)
    })
  })

  describe('computeEma against the SQL', () => {
    const lastDay = '2026-04-30'
    const end = new Date(`${lastDay}T12:00:00Z`)
    const halfLife = 15
    const lookback = 40
    const warmup = 45
    const days = dayKeysEndingAt(end, lookback + warmup + 1, 'UTC')
    // Gaps of different lengths, the first value inside the warm-up and none on the last days.
    const daily = new Map(
      days.flatMap((day, i) =>
        i >= 12 && i < 80 && i % 7 < 3 ? [[day, 50 + ((i * 13) % 29)] as const] : [],
      ),
    )
    const emptiedDay = days.find((day, i) => i > 60 && !daily.has(day))!
    const flagged = [
      {
        activity_id: '00000000-0000-4000-8000-000000000001',
        activity_type: 'gathering',
        end: new Date(`${emptiedDay}T18:00:00Z`),
        start: new Date(`${emptiedDay}T08:00:00Z`),
      },
    ]

    test.each([
      { aggregation: 'mean', missing: 'zero', multiplier: 1 },
      { aggregation: 'mean', missing: 'skip', multiplier: 1 },
      { aggregation: 'sum', missing: 'zero', multiplier: 7 },
      { aggregation: 'sum', missing: 'skip', multiplier: 7 },
    ] as const)(
      'the same $aggregation series, missing days $missing',
      async ({ aggregation, missing, multiplier }) => {
        const user = getTestUser()
        await insertTimeSeries(
          user,
          [...daily].map(([day, value]) => ({
            metric: 'weight',
            source: 'aurboda',
            time: new Date(`${day}T12:00:00Z`),
            value,
          })),
        )
        for (const windows of [[], flagged]) {
          const { history } = await calculateMetricTrend(
            user,
            'weight',
            halfLife,
            lookback,
            'weekly',
            aggregation,
            missing,
            'UTC',
            lastDay,
            windows,
          )
          const computed = computeEma(daily, days, halfLife, multiplier, {
            displayStartIdx: warmup,
            firstDay: [...daily.keys()][0],
            missing,
            skippedDays: new Set(windows.length > 0 ? [emptiedDay] : []),
          })

          expect(history).toHaveLength(lookback + 1)
          expect(computed.map((p) => p.date)).toEqual(history.map((p) => p.date))
          computed.forEach((p, i) => expect(p.value).toBeCloseTo(history[i].value, 6))
        }
      },
    )
  })

  describe('metrics worked out when they are read', () => {
    const end = new Date('2026-03-15T12:00:00Z')
    const zoneTwo = { hr_zone_start: { 1: 100, 2: 120, 3: 140, 4: 160, 5: 180 } }
    /** `minutes` of heart rate a sample a minute from `start`. */
    const heartRate = (start: string, minutes: number, value: number) =>
      Array.from({ length: minutes }, (_, i) => ({
        metric: 'heart_rate' as const,
        source: 'garmin' as const,
        time: new Date(new Date(start).getTime() + i * 60_000),
        value,
      }))
    const trendOf = (pattern: string, extra: Record<string, unknown> = {}) =>
      getTrend(getTestUser(), {
        display_period: 'daily',
        end,
        lookback_days: 7,
        pattern,
        source_type: 'metric',
        tz: 'UTC',
        ...extra,
      })
    const valueOn = (history: { date: string; value: number }[], date: string) =>
      history.find((p) => p.date === date)?.value

    test('a heart-rate zone: its seconds per day, a day without samples as zero, from the first heart rate', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, zoneTwo)
      await insertTimeSeries(user, [
        ...heartRate('2026-03-11T08:00:00Z', 30, 130),
        ...heartRate('2026-03-11T08:30:00Z', 10, 90),
        ...heartRate('2026-03-13T08:00:00Z', 10, 130),
      ])

      const result = await trendOf('hr_zone_2_sec', { aggregation: 'sum' })

      expect(result).toMatchObject({ display_unit: 'sec per day', missing_days: 'zero' })
      expect(result.history.map((p) => p.date)).toEqual(
        ['11', '12', '13', '14', '15'].map((day) => `2026-03-${day}`),
      )
      expect(result.history[0].value).toBeCloseTo(1800, 6)
      const weight = 2 ** (-1 / 15)
      expect(result.history[1].value).toBeCloseTo((1800 * weight) / (1 + weight), 2)
      expect(result.history[2].value).toBeCloseTo((600 + 1800 * weight ** 2) / (1 + weight + weight ** 2), 2)
      expect(result.current_value).toBe(result.history.at(-1)?.value)

      const skipping = await trendOf('hr_zone_2_sec', { aggregation: 'sum', missing_days: 'skip' })
      expect(valueOn(skipping.history, '2026-03-12')).toBeCloseTo(1800, 6)
      const count = await trendOf('hr_zone_2_sec', { aggregation: 'count' })
      expect(count.history[0].value).toBeCloseTo(40, 6)
      const allTime = await trendOf('hr_zone_2_sec', { aggregation: 'sum', lookback_days: 0 })
      expect(allTime.lookback_days).toBe(4)
      expect(allTime.history).toEqual(result.history)
    })

    test('hrv_sleep: the HRV during sleep only, a night without samples skipped', async () => {
      const user = getTestUser()
      for (const day of ['11', '13']) {
        await insertActivity(user, {
          activity_type: 'sleep',
          end_time: new Date(`2026-03-${day}T06:00:00Z`),
          source: 'oura',
          start_time: new Date(`2026-03-${day}T00:30:00Z`),
        })
      }
      await insertTimeSeries(
        user,
        (
          [
            ['2026-03-09T12:00:00Z', 15],
            ['2026-03-11T02:00:00Z', 40],
            ['2026-03-11T03:00:00Z', 60],
            ['2026-03-11T12:00:00Z', 10],
            ['2026-03-13T02:00:00Z', 80],
          ] as const
        ).map(([time, value]) => ({ metric: 'hrv_rmssd', source: 'oura', time: new Date(time), value })),
      )

      const result = await trendOf('hrv_sleep')

      expect(result).toMatchObject({ aggregation: 'mean', display_unit: 'ms', missing_days: 'skip' })
      expect(result.history[0]).toEqual({ date: '2026-03-11', value: 50 })
      expect(valueOn(result.history, '2026-03-12')).toBeCloseTo(50, 6)
      const weight = 2 ** (-2 / 15)
      expect(valueOn(result.history, '2026-03-13')).toBeCloseTo((80 + 50 * weight) / (1 + weight), 3)

      const count = await trendOf('hrv_sleep', { aggregation: 'count' })
      expect(count.history[0]).toEqual({ date: '2026-03-09', value: 0 })
      const sum = await trendOf('hrv_sleep', { aggregation: 'sum' })
      expect(sum.history[0].value).toBeCloseTo(100, 6)
      expect((await trendOf('hrv_awake')).history[0]).toEqual({ date: '2026-03-09', value: 15 })
      expect((await trendOf('hrv_activity')).history).toEqual([])
    })

    test('no samples of the metric behind it, no points', async () => {
      for (const pattern of ['hr_zone_2_sec', 'hrv_sleep']) {
        for (const missing_days of ['skip', 'zero']) {
          expect(await trendOf(pattern, { missing_days })).toMatchObject({ current_value: 0, history: [] })
        }
      }
    })
  })

  describe('calendar days in a timezone', () => {
    const utcDayKey = (d: Date) => d.toISOString().slice(0, 10)
    const at = (daysBack: number, hour: number, minute: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - daysBack)
      d.setUTCHours(hour, minute, 0, 0)
      return d
    }

    test('a metric sample counts for the local day it falls on', async () => {
      const user = getTestUser()
      const late = at(3, 23, 30)
      const early = at(2, 0, 30)
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'aurboda', time: late, value: 100 },
        { metric: 'steps', source: 'aurboda', time: early, value: 200 },
      ])
      const stepsTrend = (tz?: string) =>
        getTrend(user, {
          aggregation: 'sum',
          display_period: 'daily',
          lookback_days: 7,
          missing_days: 'skip',
          pattern: 'steps',
          source_type: 'metric',
          ...(tz ? { tz } : {}),
        })

      const local = await stepsTrend('Pacific/Kiritimati')
      expect(local.history[0]).toEqual({ date: utcDayKey(early), value: 300 })

      const utc = await stepsTrend()
      expect(utc.history[0]).toEqual({ date: utcDayKey(late), value: 100 })
      expect(utc.history[1]?.date).toBe(utcDayKey(early))
    })

    test('an activity counts for the local day it starts on', async () => {
      const user = getTestUser()
      const start = at(3, 23, 30)
      await insertActivity(user, {
        activity_type: 'strength_training',
        end_time: new Date(start.getTime() + 600_000),
        source: 'aurboda',
        start_time: start,
      })
      const strengthTrend = (tz?: string) =>
        getTrend(user, {
          aggregation: 'count',
          display_period: 'daily',
          lookback_days: 7,
          pattern: 'strength_training',
          source_type: 'activity_type',
          ...(tz ? { tz } : {}),
        })
      const valueOn = (history: { date: string; value: number }[], key: string) =>
        history.find((p) => p.date === key)?.value
      const utcDay = utcDayKey(start)
      const nextDay = utcDayKey(at(2, 12, 0))

      const local = await strengthTrend('Pacific/Kiritimati')
      expect(valueOn(local.history, utcDay)).toBeUndefined()
      expect(local.history[0]?.date).toBe(nextDay)
      expect(valueOn(local.history, nextDay)).toBeGreaterThan(0)

      const utc = await strengthTrend()
      expect(valueOn(utc.history, utcDay)).toBeGreaterThan(0)
    })
  })

  describe('zero-filled trends start at their own first sample', () => {
    const daysAgo = (days: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - days)
      d.setUTCHours(12, 0, 0, 0)
      return d
    }
    const dayKey = (d: Date) => d.toISOString().slice(0, 10)
    const run = (start: Date, data?: Record<string, unknown>) =>
      insertActivity(getTestUser(), {
        activity_type: 'running',
        ...(data ? { data } : {}),
        end_time: new Date(start.getTime() + 3_600_000),
        source: 'aurboda',
        start_time: start,
      })
    const runningTrend = (extra: Record<string, unknown> = {}) =>
      getTrend(getTestUser(), {
        aggregation: 'sum',
        display_period: 'weekly',
        lookback_days: 30,
        pattern: 'running',
        source_type: 'activity_type',
        tz: 'UTC',
        ...extra,
      })

    test('a lone one-hour run reads about an hour per week from its own day on, with no points before it', async () => {
      await run(daysAgo(10))

      const result = await runningTrend()

      expect(result.history).toHaveLength(11)
      expect(result.history[0].date).toBe(dayKey(daysAgo(10)))
      expect(result.history[0].value).toBeCloseTo(7 / firstPeriodWeight(15, 7), 6)
    })

    test('a run count trend starts at the first run too', async () => {
      await run(daysAgo(3))

      const result = await runningTrend({ aggregation: 'count', display_period: 'daily' })

      expect(result.history.map((p) => p.date)).toEqual([3, 2, 1, 0].map((n) => dayKey(daysAgo(n))))
      expect(result.history[0].value).toBeCloseTo(1, 6)
    })

    test('no samples, no points', async () => {
      const result = await runningTrend()

      expect(result.history).toEqual([])
      expect(result.current_value).toBe(0)
    })

    test('a first sample before the window still counts the empty days in it as zeros', async () => {
      await run(daysAgo(200))
      await run(daysAgo(5))

      const result = await runningTrend()

      expect(result.history).toHaveLength(31)
      expect(result.history[0]).toEqual({ date: dayKey(daysAgo(30)), value: 0 })
    })

    test('a steady daily amount is flat from its first day', async () => {
      const user = getTestUser()
      await insertTimeSeries(
        user,
        [9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((n) => ({
          metric: 'steps' as const,
          source: 'aurboda',
          time: daysAgo(n),
          value: 1000,
        })),
      )

      const result = await getTrend(user, {
        aggregation: 'sum',
        display_period: 'daily',
        lookback_days: 30,
        pattern: 'steps',
        source_type: 'metric',
        tz: 'UTC',
      })

      expect(result.missing_days).toBe('zero')
      expect(result.history).toHaveLength(10)
      for (const point of result.history) expect(point.value).toBeCloseTo(1000, 6)
    })

    test('a screentime category trend starts at its first span', async () => {
      await insertActivity(getTestUser(), {
        activity_type: 'screentime',
        data: { category_path: 'Work > Programming' },
        end_time: new Date(daysAgo(4).getTime() + 7_200_000),
        source: 'aurboda',
        start_time: daysAgo(4),
      })

      const result = await getTrend(getTestUser(), {
        display_period: 'daily',
        lookback_days: 30,
        pattern: 'Work',
        source_type: 'productivity_category',
        tz: 'UTC',
      })

      expect(result.history[0]).toEqual({ date: dayKey(daysAgo(4)), value: 2 })
      expect(result.history).toHaveLength(5)
    })

    test('a series older than the window reads a full period from its oldest displayed point', async () => {
      for (let n = 0; n < 60; n++) await run(daysAgo(n))

      const result = await runningTrend({
        aggregation: 'count',
        display_period: 'monthly',
        half_life_days: 1,
        lookback_days: 5,
      })

      expect(result.history).toHaveLength(6)
      for (const point of result.history) expect(point.value).toBeCloseTo(30, 6)
    })

    test("a category's sub-category match escapes LIKE metacharacters in the path", async () => {
      const span = (path: string, start: Date) =>
        insertActivity(getTestUser(), {
          activity_type: 'screentime',
          data: { category_path: path },
          end_time: new Date(start.getTime() + 3_600_000),
          source: 'aurboda',
          start_time: start,
        })
      await span('AxB > C', daysAgo(6))
      await span('A_B%', daysAgo(5))
      await span('A_B > C', daysAgo(2))

      const trend = () =>
        getTrend(getTestUser(), {
          display_period: 'daily',
          lookback_days: 30,
          pattern: 'A_B',
          source_type: 'productivity_category',
          tz: 'UTC',
        })

      expect((await trend()).history[0]).toEqual({ date: dayKey(daysAgo(2)), value: 1 })

      await span('A_B', daysAgo(3))
      expect((await trend()).history[0]).toEqual({ date: dayKey(daysAgo(3)), value: 1 })
    })

    test('breakdown series share one x-axis from the earliest first sample', async () => {
      await run(daysAgo(10), { partner: 'alice' })
      await run(daysAgo(5), { partner: 'bob' })

      const result = await runningTrend({ breakdown_fields: ['partner'] })
      const alice = result.breakdown_histories!['alice']
      const bob = result.breakdown_histories!['bob']

      expect(alice[0].date).toBe(dayKey(daysAgo(10)))
      expect(bob.map((p) => p.date)).toEqual(alice.map((p) => p.date))
      expect(bob).toHaveLength(11)
      expect(bob.slice(0, 5).every((p) => p.value === 0)).toBe(true)
      expect(alice[0].value).toBeCloseTo(7 / firstPeriodWeight(15, 7), 6)
    })
    test('@people breaks the trend down per person, merge groups once, sharing the x-axis', async () => {
      const user = getTestUser()
      const anna = await insertPerson(user, { name: 'Anna' })
      const bo = await insertPerson(user, { name: 'Bo' })
      await addActivityPeople(user, await run(daysAgo(10)), [anna.id])
      const winner = await run(daysAgo(5))
      const superseded = await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date(daysAgo(5).getTime() + 3_600_000),
        source: 'garmin',
        start_time: daysAgo(5),
      })
      await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [winner, superseded])
      await addActivityPeople(user, winner, [bo.id])
      await addActivityPeople(user, superseded, [anna.id, bo.id])
      await run(daysAgo(3))

      const result = await runningTrend({ aggregation: 'count', breakdown_fields: ['@people'] })
      const histories = result.breakdown_histories!

      expect(result.breakdown_series).toEqual(['(none)', 'Anna', 'Bo'])
      expect(histories['Bo'].map((p) => p.date)).toEqual(histories['Anna'].map((p) => p.date))
      expect(histories['Anna'][0].date).toBe(dayKey(daysAgo(10)))
      expect(histories['Bo'].find((p) => p.date === dayKey(daysAgo(5)))!.value).toBeCloseTo(
        histories['Anna'].find((p) => p.date === dayKey(daysAgo(10)))!.value,
        6,
      )
    })
  })

  describe('measure trends (decaying best)', () => {
    const daysAgo = (days: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - days)
      d.setUTCHours(12, 0, 0, 0)
      return d
    }
    const dayKey = (d: Date) => d.toISOString().slice(0, 10)
    const set = (exercise: string, weight: number, reps: number) => ({
      distance: null,
      exercise,
      order: 0,
      reps,
      rpe: null,
      set_type: 'normal',
      time: null,
      weight,
    })
    const lift = (start: Date, sets: Record<string, unknown>[]) =>
      insertActivity(getTestUser(), {
        activity_type: 'strength_training',
        data: { sets },
        end_time: new Date(start.getTime() + 3_600_000),
        source: 'gravl',
        start_time: start,
      })
    const squatTrend = (lookbackDays: number) =>
      getTrend(getTestUser(), {
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        half_life_days: 10,
        lookback_days: lookbackDays,
        measure: 'e1rm',
        pattern: 'strength_training',
        source_type: 'activity_type',
      })

    test("one exercise's best e1RM, carried down by its half-life and lifted by a stronger session", async () => {
      await lift(daysAgo(70), [set('Squat', 200, 3)])
      await lift(daysAgo(20), [set('Squat', 100, 3), set('Bench Press', 80, 5)])
      await lift(daysAgo(10), [set('Squat', 40, 3)])
      await lift(daysAgo(5), [set('Squat', 100, 6), set('Bench Press', 150, 3)])

      const result = await squatTrend(30)
      const valueOn = (d: Date) => result.history.find((p) => p.date === dayKey(d))?.value

      expect(result.history[0]).toEqual({ date: dayKey(daysAgo(20)), value: 110 })
      expect(result.history).toHaveLength(21)
      expect(valueOn(daysAgo(10))).toBe(55)
      expect(valueOn(daysAgo(5))).toBe(120)
      expect(result.history.at(-1)).toEqual({ date: dayKey(daysAgo(0)), value: 84.9 })
      expect(result.current_value).toBe(84.9)
      expect(result).toMatchObject({
        aggregation: 'max',
        display_unit: 'kg',
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        measure: 'e1rm',
        source_type: 'activity_type',
      })
    })

    test('a session in the warm-up carries into the lookback', async () => {
      await lift(daysAgo(25), [set('Squat', 100, 3)])

      const result = await squatTrend(10)

      expect(result.history).toHaveLength(11)
      expect(result.history[0]).toEqual({ date: dayKey(daysAgo(10)), value: 38.9 })
      expect(result.current_value).toBe(19.4)
    })

    test('no sessions, no history', async () => {
      const result = await squatTrend(30)

      expect(result.history).toEqual([])
      expect(result.current_value).toBe(0)
    })
  })
})

describe('getTrend journal integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const end = new Date('2024-03-20T12:00:00Z')
  const base = {
    display_period: 'weekly' as const,
    end,
    half_life_days: 15,
    lookback_days: 10,
    source_type: 'journal' as const,
    tz: 'UTC',
  }

  test('the EMA of entries per day from the first entry, as a weekly rate', async () => {
    const user = getTestUser()
    await insertNote(user, 'time', null, 'one', new Date('2024-03-15T10:00:00Z'))
    await insertNote(user, 'time', null, 'two words', new Date('2024-03-15T11:00:00Z'))

    const result = await getTrend(user, base)
    expect(result).toMatchObject({
      aggregation: 'count',
      display_unit: 'per week',
      pattern: '',
      source_type: 'journal',
    })
    expect(result.history[0]?.date).toBe('2024-03-15')
    expect(result.history.at(-1)?.date).toBe('2024-03-20')
    expect(result.history[0]?.value).toBeCloseTo((7 * 2) / firstPeriodWeight(15, 7), 6)
    expect(result.current_value).toBe(result.history.at(-1)?.value)

    const words = await getTrend(user, { ...base, aggregation: 'sum' })
    expect(words.display_unit).toBe('words per week')
    expect(words.history[0]?.value).toBeCloseTo((7 * 3) / firstPeriodWeight(15, 7), 6)
  })

  test('starts at the first matching entry, also one before the window', async () => {
    const user = getTestUser()
    await insertNote(user, 'time', null, 'early', new Date('2024-01-02T10:00:00Z'), undefined, {
      tags: ['travel'],
    })
    await insertNote(user, 'time', null, 'late', new Date('2024-03-18T10:00:00Z'), undefined, {
      tags: ['work'],
    })

    const all = await getTrend(user, base)
    expect(all.history).toHaveLength(11)
    expect(all.history[0]?.date).toBe('2024-03-10')

    const work = await getTrend(user, { ...base, journal_tags: 'work' })
    expect(work.history[0]?.date).toBe('2024-03-18')
    expect(await getTrend(user, { ...base, journal_tags: 'family' })).toMatchObject({
      current_value: 0,
      history: [],
    })
  })

  test('a breakdown gives one EMA per series', async () => {
    const user = getTestUser()
    const alex = await insertPerson(user, { name: 'Alex' })
    await insertNote(user, 'time', null, 'a', new Date('2024-03-15T10:00:00Z'), undefined, {
      related: [{ entity_id: alex.id, entity_type: 'person' }],
    })
    await insertNote(user, 'time', null, 'b', new Date('2024-03-16T10:00:00Z'))

    const result = await getTrend(user, { ...base, breakdown_fields: ['@people'] })
    expect(result).toMatchObject({ breakdown_series: ['(none)', 'Alex'], current_value: 0, history: [] })
    expect(result.breakdown_histories?.Alex?.[0]).toEqual({
      date: '2024-03-15',
      value: expect.closeTo(7 / firstPeriodWeight(15, 7), 6),
    })
    expect(result.breakdown_histories?.['(none)']?.[0]).toEqual({ date: '2024-03-15', value: 0 })
  })
})
