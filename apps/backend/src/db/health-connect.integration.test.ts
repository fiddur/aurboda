import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getActivities, getActivityById, insertActivity, upsertActivity } from './activities/index.ts'
import { getActivityTypeDefinition, insertActivityTypeDefinition } from './activity-type-definitions.ts'
import { query } from './connection.ts'
import {
  deleteHealthConnectRecords,
  getDailyAggregateValue,
  getDailyAggregateValues,
  processDailyAggregate,
  processDailyAggregates,
  processHealthConnectBatch,
  processHealthConnectData,
} from './health-connect.ts'
import { insertNote } from './notes.ts'
import { upsertUserSettings } from './settings.ts'
import { deleteTimeSeriesPoint, getTimeSeries, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Health Connect Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('processDailyAggregate', () => {
    test('stores valid steps aggregate', async () => {
      const user = getTestUser()

      await processDailyAggregate(user, {
        data_origins: ['com.oura.ring'],
        date: '2024-01-15',
        metric: 'steps',
        value: 10000,
      })

      const result = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(result).toBe(10000)
    })

    test('rejects invalid metric with warning', async () => {
      const user = getTestUser()
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-01-15',
        metric: 'invalid_metric',
        value: 100,
      })

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid metric in daily aggregate'))
      consoleSpy.mockRestore()

      const result = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(result).toBeNull()
    })

    test('rejects non-cumulative metric with warning', async () => {
      const user = getTestUser()
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-01-15',
        metric: 'heart_rate', // Valid but not cumulative
        value: 72,
      })

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('is not a cumulative metric'))
      consoleSpy.mockRestore()
    })

    test('accepts all cumulative metrics', async () => {
      const user = getTestUser()
      const cumulativeMetrics = ['steps', 'distance', 'floors_climbed', 'calories_active', 'calories_total']

      for (const metric of cumulativeMetrics) {
        await processDailyAggregate(user, {
          data_origins: [],
          date: '2024-01-15',
          metric,
          value: 100,
        })
      }
      // The calorie totals are read only while Health Connect is the energy source.
      await upsertUserSettings(user, { energy_source: 'health_connect' })

      for (const metric of cumulativeMetrics) {
        const result = await getDailyAggregateValue(user, metric as 'steps', new Date('2024-01-15'))
        expect(result).toBe(100)
      }
    })

    test('upserts on same day', async () => {
      const user = getTestUser()

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-01-15',
        metric: 'steps',
        value: 5000,
      })

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-01-15',
        metric: 'steps',
        value: 10000,
      })

      const result = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(result).toBe(10000)
    })

    test('a date re-sent under another time zone replaces its total, so the day does not count both', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { energy_source: 'health_connect' })
      const aggregate = { data_origins: [], date: '2024-07-15', metric: 'calories_total' }

      await processDailyAggregate(user, { ...aggregate, timezone: 'Europe/Stockholm', value: 2400 })
      await processDailyAggregate(user, { ...aggregate, timezone: 'America/New_York', value: 2500 })

      const rows = await query(
        user,
        `SELECT time, value FROM time_series WHERE source = 'health_connect_aggregate'`,
      )
      expect(rows.rows).toEqual([{ time: new Date('2024-07-15T04:00:00Z'), value: 2500 }])
      expect(
        await getDailyAggregateValue(
          user,
          'calories_total',
          new Date('2024-07-15T12:00:00Z'),
          'Europe/Stockholm',
        ),
      ).toBe(2500)
    })

    describe('a total of 0', () => {
      const steps = (user: string, value: number, timezone: string) =>
        processDailyAggregate(user, {
          data_origins: [],
          date: '2024-07-15',
          metric: 'steps',
          timezone,
          value,
        })
      const stored = async (user: string) =>
        (
          await query(
            user,
            `SELECT time, value FROM time_series WHERE source = 'health_connect_aggregate' ORDER BY time`,
          )
        ).rows

      test('replaces the stored total of its date', async () => {
        const user = getTestUser()

        await steps(user, 8000, 'UTC')
        await steps(user, 0, 'UTC')

        expect(await stored(user)).toEqual([{ time: new Date('2024-07-15T00:00:00Z'), value: 0 }])
        expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T12:00:00Z'))).toBe(0)
      })

      test('under another time zone replaces the stored total of its date', async () => {
        const user = getTestUser()

        await steps(user, 8000, 'Europe/Stockholm')
        await steps(user, 0, 'America/New_York')

        expect(await stored(user)).toEqual([{ time: new Date('2024-07-15T04:00:00Z'), value: 0 }])
      })

      test('replaces a total stored at its instant before the date index existed', async () => {
        const user = getTestUser()
        await insertTimeSeries(user, [
          {
            metric: 'steps',
            source: 'health_connect_aggregate',
            time: new Date('2024-07-15T00:00:00Z'),
            value: 8000,
          },
        ])

        await steps(user, 0, 'UTC')

        expect(await stored(user)).toEqual([{ time: new Date('2024-07-15T00:00:00Z'), value: 0 }])
      })

      test('for a date without a stored total writes nothing and leaves the import deltas', async () => {
        const user = getTestUser()
        await insertTimeSeries(user, [
          { metric: 'steps', source: 'google_health', time: new Date('2024-07-15T08:00:00Z'), value: 120 },
        ])

        await steps(user, 0, 'UTC')
        await processDailyAggregates(
          user,
          [{ data_origins: [], date: '2024-07-15', metric: 'floors_climbed', timezone: 'UTC', value: 0 }],
          'health_connect_aggregate',
        )

        expect(await stored(user)).toEqual([])
        expect((await query(user, `SELECT 1 FROM daily_total_days`)).rows).toEqual([])
        expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T12:00:00Z'))).toBe(120)
      })
    })
  })

  describe('getDailyAggregateValue', () => {
    test('returns value when aggregate exists', async () => {
      const user = getTestUser()

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-01-15',
        metric: 'steps',
        value: 12500,
      })

      const result = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(result).toBe(12500)
    })

    test('returns null when no aggregate exists', async () => {
      const user = getTestUser()

      const result = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(result).toBeNull()
    })

    test('reads the local day in the given timezone', async () => {
      const user = getTestUser()
      const tz = 'Europe/Stockholm'
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'aurboda', time: new Date('2024-07-15T21:30:00Z'), value: 8000 },
      ])

      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-14T22:00:00Z'), tz)).toBe(8000)
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T22:00:00Z'), tz)).toBeNull()
    })

    test('sums the live per-sample deltas of an import source on a day only it covers', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'google_health', time: new Date('2016-05-01T08:00:00Z'), value: 120 },
        { metric: 'steps', source: 'google_health', time: new Date('2016-05-01T08:01:00Z'), value: 80 },
        { metric: 'steps', source: 'google_health', time: new Date('2016-05-01T08:02:00Z'), value: 300 },
      ])
      await query(
        user,
        `UPDATE time_series SET deleted_at = NOW() WHERE source = 'google_health' AND time = '2016-05-01T08:02:00Z'`,
      )

      expect(await getDailyAggregateValue(user, 'steps', new Date('2016-05-01T12:00:00Z'))).toBe(200)
    })

    test('a deleted daily total does not count, and a live one of the day does', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect_aggregate', time: new Date('2024-01-15'), value: 12_000 },
        { metric: 'steps', source: 'aurboda', time: new Date('2024-01-15T09:00:00Z'), value: 8000 },
      ])
      const noon = new Date('2024-01-15T12:00:00Z')
      expect(await getDailyAggregateValue(user, 'steps', noon)).toBe(12_000)

      await deleteTimeSeriesPoint(user, 'steps', new Date('2024-01-15'), 'health_connect_aggregate')
      expect(await getDailyAggregateValue(user, 'steps', noon)).toBe(8000)

      await deleteTimeSeriesPoint(user, 'steps', new Date('2024-01-15T09:00:00Z'), 'aurboda')
      expect(await getDailyAggregateValue(user, 'steps', noon)).toBeNull()
    })

    test("a daily-total source's value wins over an import's deltas for the same day", async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'google_fit', time: new Date('2024-01-15T08:00:00Z'), value: 500 },
        { metric: 'steps', source: 'google_fit', time: new Date('2024-01-15T09:00:00Z'), value: 700 },
        { metric: 'steps', source: 'aurboda', time: new Date('2024-01-15T00:00:00Z'), value: 9000 },
      ])

      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-01-15T12:00:00Z'))).toBe(9000)
    })

    describe('calories follow the energy_source setting', () => {
      const seedCalories = (user: string) =>
        insertTimeSeries(user, [
          { metric: 'calories_total', source: 'aurboda', time: new Date('2024-06-10T08:00:00Z'), value: 1.5 },
          { metric: 'calories_total', source: 'aurboda', time: new Date('2024-06-10T08:01:00Z'), value: 2.5 },
          { metric: 'calories_total', source: 'aurboda', time: new Date('2024-06-11T08:00:00Z'), value: 3 },
          { metric: 'calories_total', source: 'garmin', time: new Date('2024-06-10T00:00:00Z'), value: 2400 },
          {
            metric: 'calories_total',
            source: 'health_connect_aggregate',
            time: new Date('2024-06-10T00:00:00Z'),
            value: 2300,
          },
        ])
      const day = new Date('2024-06-10T12:00:00Z')
      const range = [new Date('2024-06-10T00:00:00Z'), new Date('2024-06-11T23:00:00Z')] as const

      test("by default a day is the sum of Aurboda's minutes", async () => {
        const user = getTestUser()
        await seedCalories(user)

        expect(await getDailyAggregateValue(user, 'calories_total', day)).toBe(4)
        expect([...(await getDailyAggregateValues(user, 'calories_total', ...range)).entries()]).toEqual([
          ['2024-06-10', 4],
          ['2024-06-11', 3],
        ])
      })

      test("with energy_source garmin a day is Garmin's total, and a day without one has none", async () => {
        const user = getTestUser()
        await seedCalories(user)
        await upsertUserSettings(user, { energy_source: 'garmin' })

        expect(await getDailyAggregateValue(user, 'calories_total', day)).toBe(2400)
        expect([...(await getDailyAggregateValues(user, 'calories_total', ...range)).entries()]).toEqual([
          ['2024-06-10', 2400],
        ])
      })

      test('a deleted row is not counted, and other metrics are read as before', async () => {
        const user = getTestUser()
        await seedCalories(user)
        await query(
          user,
          `UPDATE time_series SET deleted_at = NOW() WHERE source = 'aurboda' AND time = '2024-06-10T08:01:00Z'`,
        )
        await insertTimeSeries(user, [
          { metric: 'steps', source: 'aurboda', time: new Date('2024-06-10T00:00:00Z'), value: 9000 },
        ])

        expect(await getDailyAggregateValue(user, 'calories_total', day)).toBe(1.5)
        expect(await getDailyAggregateValue(user, 'steps', day)).toBe(9000)
      })
    })
  })

  describe('daily totals and import deltas', () => {
    test('getDailyAggregateValues sums import days and keeps the daily total elsewhere', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'google_health', time: new Date('2016-05-01T08:00:00Z'), value: 120 },
        { metric: 'steps', source: 'google_health', time: new Date('2016-05-01T18:00:00Z'), value: 80 },
      ])
      await processDailyAggregate(user, {
        data_origins: [],
        date: '2016-05-02',
        metric: 'steps',
        value: 6000,
      })

      const result = await getDailyAggregateValues(
        user,
        'steps',
        new Date('2016-05-01T00:00:00Z'),
        new Date('2016-05-02T23:00:00Z'),
      )

      expect([...result.entries()]).toEqual([
        ['2016-05-01', 200],
        ['2016-05-02', 6000],
      ])
    })

    test("a Health Connect daily total retires the import's deltas of that metric and local day only", async () => {
      const user = getTestUser()
      const tz = 'Europe/Stockholm'
      await insertTimeSeries(user, [
        // 2024-07-15 in Stockholm runs from 2024-07-14T22:00Z to 2024-07-15T22:00Z.
        { metric: 'steps', source: 'google_health', time: new Date('2024-07-14T22:30:00Z'), value: 100 },
        { metric: 'steps', source: 'google_fit', time: new Date('2024-07-15T21:30:00Z'), value: 50 },
        { metric: 'steps', source: 'polar', time: new Date('2024-07-15T12:00:00Z'), value: 30 },
        { metric: 'steps', source: 'google_health', time: new Date('2024-07-15T22:30:00Z'), value: 70 },
        { metric: 'steps', source: 'polar', time: new Date('2024-07-16T08:00:00Z'), value: 40 },
        { metric: 'distance', source: 'google_health', time: new Date('2024-07-15T10:00:00Z'), value: 900 },
      ])

      await processDailyAggregate(user, {
        data_origins: [],
        date: '2024-07-15',
        metric: 'steps',
        timezone: tz,
        value: 8000,
      })

      const live = await query(
        user,
        `SELECT metric, source, time, value FROM time_series
          WHERE source = ANY($1) AND deleted_at IS NULL ORDER BY time`,
        [['google_health', 'polar', 'google_fit']],
      )
      expect(live.rows.map((row) => [row.metric, Number(row.value)])).toEqual([
        ['distance', 900],
        ['steps', 70],
        ['steps', 40],
      ])
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T10:00:00Z'), tz)).toBe(8000)
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-16T10:00:00Z'), tz)).toBe(110)
    })
  })

  describe('processDailyAggregate as apple_health_aggregate', () => {
    test("stores the day's total under its own source and retires the apple_health deltas of that day", async () => {
      const user = getTestUser()
      const tz = 'Europe/Stockholm'
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'apple_health', time: new Date('2024-07-15T06:00:00Z'), value: 300 },
        { metric: 'steps', source: 'apple_health', time: new Date('2024-07-15T07:00:00Z'), value: 200 },
        { metric: 'steps', source: 'apple_health', time: new Date('2024-07-16T07:00:00Z'), value: 50 },
      ])

      expect(
        await processDailyAggregate(
          user,
          { data_origins: [], date: '2024-07-15', metric: 'steps', timezone: tz, value: 8000 },
          'apple_health_aggregate',
        ),
      ).toBe(tz)

      const rows = await query(
        user,
        `SELECT source, time, value, deleted_at IS NOT NULL AS deleted FROM time_series ORDER BY time, source`,
      )
      expect(
        rows.rows.map((r) => [r.source, (r.time as Date).toISOString(), Number(r.value), r.deleted]),
      ).toEqual([
        ['apple_health_aggregate', '2024-07-14T22:00:00.000Z', 8000, false],
        ['apple_health', '2024-07-15T06:00:00.000Z', 300, true],
        ['apple_health', '2024-07-15T07:00:00.000Z', 200, true],
        ['apple_health', '2024-07-16T07:00:00.000Z', 50, false],
      ])
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T10:00:00Z'), tz)).toBe(8000)
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-16T10:00:00Z'), tz)).toBe(50)
    })

    test('a corrected total replaces the first, and a zero is a real total', async () => {
      const user = getTestUser()
      const total = (value: number) =>
        processDailyAggregate(
          user,
          { data_origins: [], date: '2024-07-15', metric: 'steps', timezone: 'UTC', value },
          'apple_health_aggregate',
        )
      await total(8000)
      await total(0)
      expect(await getDailyAggregateValue(user, 'steps', new Date('2024-07-15T10:00:00Z'))).toBe(0)
    })
  })

  describe('processDailyAggregates', () => {
    test('stores each total as processDailyAggregate does, and skips one that is not of a cumulative metric', async () => {
      const user = getTestUser()
      const tz = 'Europe/Stockholm'
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'apple_health', time: new Date('2024-07-15T06:00:00Z'), value: 300 },
        { metric: 'steps', source: 'apple_health', time: new Date('2024-07-16T07:00:00Z'), value: 50 },
      ])

      await processDailyAggregates(
        user,
        [
          { data_origins: [], date: '2024-07-15', metric: 'steps', timezone: tz, value: 8000 },
          { data_origins: [], date: '2024-07-15', metric: 'calories_active', timezone: tz, value: 450 },
          { data_origins: [], date: '2024-07-15', metric: 'heart_rate', timezone: tz, value: 60 },
        ],
        'apple_health_aggregate',
      )

      const rows = await query(
        user,
        `SELECT metric, source, time, value, deleted_at IS NOT NULL AS deleted FROM time_series
          ORDER BY metric, time, source`,
      )
      expect(
        rows.rows.map((r) => [
          r.metric,
          r.source,
          (r.time as Date).toISOString(),
          Number(r.value),
          r.deleted,
        ]),
      ).toEqual([
        ['calories_active', 'apple_health_aggregate', '2024-07-14T22:00:00.000Z', 450, false],
        ['steps', 'apple_health_aggregate', '2024-07-14T22:00:00.000Z', 8000, false],
        ['steps', 'apple_health', '2024-07-15T06:00:00.000Z', 300, true],
        ['steps', 'apple_health', '2024-07-16T07:00:00.000Z', 50, false],
      ])
      expect(consoleSpy).toHaveBeenCalledWith(
        'Metric heart_rate is not a cumulative metric, skipping aggregate',
      )
      consoleSpy.mockRestore()
    })

    test('a later batch with the date under another time zone replaces its total', async () => {
      const user = getTestUser()
      const steps = (timezone: string, value: number) =>
        processDailyAggregates(
          user,
          [{ data_origins: [], date: '2024-07-15', metric: 'steps', timezone, value }],
          'apple_health_aggregate',
        )

      await steps('Europe/Stockholm', 8000)
      await steps('America/New_York', 8200)

      const rows = await query(
        user,
        `SELECT time, value FROM time_series WHERE source = 'apple_health_aggregate'`,
      )
      expect(rows.rows).toEqual([{ time: new Date('2024-07-15T04:00:00Z'), value: 8200 }])
    })

    test('no totals is no write', async () => {
      await processDailyAggregates(getTestUser(), [], 'apple_health_aggregate')
      expect((await query(getTestUser(), `SELECT 1 FROM time_series`)).rows).toEqual([])
    })
  })

  describe('getDailyAggregateValues', () => {
    test('equals getDailyAggregateValue for every day in the range', async () => {
      const user = getTestUser()
      const steps = (iso: string, value: number, source: DataSource) => ({
        metric: 'steps',
        source,
        time: new Date(iso),
        value,
      })
      await insertTimeSeries(user, [
        steps('2024-01-09T12:00:00Z', 111, 'health_connect_aggregate'),
        // Several sources on one day; garmin is not a trusted cumulative source
        steps('2024-01-10T00:00:00Z', 5000, 'health_connect_aggregate'),
        steps('2024-01-10T13:00:00Z', 7000, 'aurboda'),
        steps('2024-01-10T14:00:00Z', 90000, 'garmin'),
        // 2024-01-11 has no rows
        steps('2024-01-12T23:59:59.998Z', 4000, 'aurboda'),
        steps('2024-01-13T06:00:00Z', 3000, 'health_connect_aggregate'),
        steps('2024-01-13T07:00:00Z', 6000, 'health_connect_aggregate'),
        steps('2024-01-14T22:00:00Z', 2500, 'aurboda'),
        steps('2024-01-15T00:00:00Z', 222, 'health_connect_aggregate'),
      ])
      await deleteTimeSeriesPoint(user, 'steps', new Date('2024-01-13T07:00:00Z'), 'health_connect_aggregate')

      const start = new Date('2024-01-10T15:00:00Z')
      const end = new Date('2024-01-14T03:00:00Z')
      const actual = await getDailyAggregateValues(user, 'steps', start, end)

      const expected = new Map<string, number>()
      for (const day of ['2024-01-10', '2024-01-11', '2024-01-12', '2024-01-13', '2024-01-14']) {
        const value = await getDailyAggregateValue(user, 'steps', new Date(`${day}T12:00:00Z`))
        if (value !== null) expected.set(day, value)
      }
      expect(actual).toEqual(expected)
      expect([...actual.entries()]).toEqual([
        ['2024-01-10', 7000],
        ['2024-01-12', 4000],
        ['2024-01-13', 3000],
        ['2024-01-14', 2500],
      ])
    })

    test('is empty when no day has a value', async () => {
      const user = getTestUser()

      const result = await getDailyAggregateValues(
        user,
        'steps',
        new Date('2024-01-10T00:00:00Z'),
        new Date('2024-01-12T00:00:00Z'),
      )
      expect(result.size).toBe(0)
    })

    test('days and range bounds follow the given timezone', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-09T23:30:00Z'),
          value: 100,
        },
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-10T23:30:00Z'),
          value: 200,
        },
      ])
      const start = new Date('2024-01-10T05:00:00Z')
      const end = new Date('2024-01-11T12:00:00Z')

      expect([...(await getDailyAggregateValues(user, 'steps', start, end)).entries()]).toEqual([
        ['2024-01-10', 200],
      ])
      expect([
        ...(await getDailyAggregateValues(user, 'steps', start, end, 'Europe/Stockholm')).entries(),
      ]).toEqual([
        ['2024-01-10', 100],
        ['2024-01-11', 200],
      ])
    })

    test('a day runs to the next local midnight, its last millisecond included', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'aurboda', time: new Date('2024-01-12T23:59:59.999Z'), value: 80000 },
        { metric: 'steps', source: 'aurboda', time: new Date('2024-01-13T00:00:00Z'), value: 10 },
      ])

      const result = await getDailyAggregateValues(
        user,
        'steps',
        new Date('2024-01-12T00:00:00Z'),
        new Date('2024-01-12T12:00:00Z'),
      )
      expect([...result.entries()]).toEqual([['2024-01-12', 80000]])
    })

    test('a 25-hour fall-back day keeps its last local hour', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2026-10-25T22:30:00Z'),
          value: 4321,
        },
      ])

      const result = await getDailyAggregateValues(
        user,
        'steps',
        new Date('2026-10-25T12:00:00Z'),
        new Date('2026-10-25T12:00:00Z'),
        'Europe/Stockholm',
      )
      expect([...result.entries()]).toEqual([['2026-10-25', 4321]])
    })
  })

  describe('deleteHealthConnectRecords', () => {
    test('deletes raw record and time_series for a weight record', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'WeightRecord', {
        metadata: { id: 'weight-record-1' },
        time: '2024-01-15T08:00:00Z',
        weightInKilograms: 75.5,
      })

      const rawBefore = await query(user, `SELECT * FROM raw_records WHERE external_id = 'weight-record-1'`)
      expect(rawBefore.rows).toHaveLength(1)

      const tsBefore = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(tsBefore).toHaveLength(1)
      expect(tsBefore[0][1]).toBe(75.5)

      const deleted = await deleteHealthConnectRecords(user, ['weight-record-1'])
      expect(deleted).toBe(1)

      const rawAfter = await query(user, `SELECT * FROM raw_records WHERE external_id = 'weight-record-1'`)
      expect(rawAfter.rows).toHaveLength(0)

      const tsAfter = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(tsAfter).toHaveLength(0)
    })

    test('deletes raw record and activity for an exercise record', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'ExerciseSessionRecord', {
        endTime: '2024-01-15T11:00:00Z',
        metadata: { id: 'exercise-1' },
        startTime: '2024-01-15T10:00:00Z',
        title: 'Morning Run',
      })

      const activitiesBefore = await query(user, `SELECT * FROM activities WHERE source = 'health_connect'`)
      expect(activitiesBefore.rows).toHaveLength(1)

      const deleted = await deleteHealthConnectRecords(user, ['exercise-1'])
      expect(deleted).toBe(1)

      const activitiesAfter = await query(user, `SELECT * FROM activities WHERE source = 'health_connect'`)
      expect(activitiesAfter.rows).toHaveLength(0)
    })

    const walk = {
      endTime: '2024-01-15T11:00:00Z',
      exerciseType: 79,
      metadata: { id: 'hc-ex-1' },
      startTime: '2024-01-15T10:00:00Z',
      title: 'HC walk',
    }

    test('deletes an exercise session stored under its exercise subtype (#1347)', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'ExerciseSessionRecord', walk)

      const before = await query(user, `SELECT activity_type FROM activities WHERE source = 'health_connect'`)
      expect(before.rows).toEqual([{ activity_type: 'walking' }])

      expect(await deleteHealthConnectRecords(user, ['hc-ex-1'])).toBe(1)

      const after = await query(user, `SELECT id FROM activities WHERE source = 'health_connect'`)
      expect(after.rows).toHaveLength(0)
    })

    test('deletes a batch-synced exercise session stored under its exercise subtype (#1347)', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [walk])

      const before = await query(user, `SELECT activity_type FROM activities WHERE source = 'health_connect'`)
      expect(before.rows).toEqual([{ activity_type: 'walking' }])

      expect(await deleteHealthConnectRecords(user, ['hc-ex-1'])).toBe(1)

      const after = await query(user, `SELECT id FROM activities WHERE source = 'health_connect'`)
      expect(after.rows).toHaveLength(0)
    })

    test('handles batch deletions', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'WeightRecord', {
        metadata: { id: 'w1' },
        time: '2024-01-15T08:00:00Z',
        weightInKilograms: 75.0,
      })
      await processHealthConnectData(user, 'WeightRecord', {
        metadata: { id: 'w2' },
        time: '2024-01-16T08:00:00Z',
        weightInKilograms: 74.8,
      })

      const deleted = await deleteHealthConnectRecords(user, ['w1', 'w2'])
      expect(deleted).toBe(2)

      const rawAfter = await query(user, `SELECT * FROM raw_records WHERE source = 'health_connect'`)
      expect(rawAfter.rows).toHaveLength(0)
    })

    test('returns 0 for non-existent record IDs', async () => {
      const user = getTestUser()
      const deleted = await deleteHealthConnectRecords(user, ['non-existent-id'])
      expect(deleted).toBe(0)
    })

    test('deletes raw record for steps but preserves aggregate time_series', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'StepsRecord', {
        count: 500,
        metadata: { id: 'steps-1' },
        startTime: '2024-01-15T10:00:00Z',
      })

      // Also insert a daily aggregate (which should be preserved)
      await processDailyAggregate(user, {
        data_origins: ['com.fitbit'],
        date: '2024-01-15',
        metric: 'steps',
        value: 10000,
      })

      const deleted = await deleteHealthConnectRecords(user, ['steps-1'])
      expect(deleted).toBe(1)

      const aggregate = await getDailyAggregateValue(user, 'steps', new Date('2024-01-15'))
      expect(aggregate).toBe(10000)
    })
  })
  describe('source identity (#1080)', () => {
    const garminSession = (clientRecordId: string) => ({
      endTime: '2026-09-03T07:43:57.343+02:00',
      exerciseType: 70,
      metadata: {
        clientRecordId,
        dataOrigin: 'com.garmin.android.apps.connectmobile',
        id: `hc-${clientRecordId}`,
      },
      startTime: '2026-09-03T07:16:21+02:00',
    })

    test('stores a Garmin-origin exercise under the garmin identity and reports the arrival', async () => {
      const user = getTestUser()

      const { arrivals } = await processHealthConnectBatch(user, 'ExerciseSessionRecord', [
        garminSession('24218667980'),
      ])

      expect(arrivals).toEqual([{ key: '24218667980', kind: 'activity', provider: 'garmin' }])
      const rows = await query(
        user,
        `SELECT source, external_id, activity_type, data FROM activities WHERE deleted_at IS NULL`,
      )
      expect(rows.rows).toHaveLength(1)
      expect(rows.rows[0]).toMatchObject({
        activity_type: 'strength_training',
        external_id: 'garmin-activity-24218667980',
        source: 'garmin',
      })
      expect(rows.rows[0].data.garmin_activity_id).toBe(24218667980)
      expect(rows.rows[0].data.metadata.clientRecordId).toBe('24218667980')
    })

    test('enriches the legacy garmin row the scraper already wrote instead of duplicating it', async () => {
      const user = getTestUser()
      const legacyId = await insertActivity(user, {
        activity_type: 'strength_training',
        data: { calories: 300, garmin_activity_id: 24218667980 },
        end_time: new Date('2026-09-03T05:43:57Z'),
        source: 'garmin',
        start_time: new Date('2026-09-03T05:16:21Z'),
        title: 'Strength',
      })

      await processHealthConnectData(user, 'ExerciseSessionRecord', garminSession('24218667980'))

      const row = await getActivityById(user, legacyId!)
      expect(row?.external_id).toBe('garmin-activity-24218667980')
      expect(row?.data).toMatchObject({ calories: 300, garmin_activity_id: 24218667980 })
      const count = await query(user, `SELECT count(*)::int AS n FROM activities WHERE deleted_at IS NULL`)
      expect(count.rows[0].n).toBe(1)
    })

    test('re-sources an older health_connect row when HC re-sends the record', async () => {
      const user = getTestUser()
      const oldId = await insertActivity(user, {
        activity_type: 'strength_training',
        data: { metadata: { id: 'hc-old' } },
        source: 'health_connect',
        start_time: new Date('2026-09-03T05:16:21Z'),
      })

      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [garminSession('24218667980')])

      const row = await getActivityById(user, oldId!)
      expect(row?.source).toBe('garmin')
      expect(row?.external_id).toBe('garmin-activity-24218667980')
    })

    test('keys a Garmin sleep by its local calendar date', async () => {
      const user = getTestUser()
      const { arrivals } = await processHealthConnectBatch(user, 'SleepSessionRecord', [
        {
          endTime: '2026-09-03T06:40:43+02:00',
          metadata: {
            clientRecordId: '1788386400000',
            dataOrigin: 'com.garmin.android.apps.connectmobile',
            id: 'hc-sleep',
          },
          stages: [],
          startTime: '2026-09-03T00:49:43+02:00',
        },
      ])
      expect(arrivals).toEqual([{ key: '2026-09-03', kind: 'sleep', provider: 'garmin' }])
      const rows = await query(user, `SELECT source, external_id FROM activities`)
      expect(rows.rows[0]).toEqual({ external_id: 'garmin-sleep-2026-09-03', source: 'garmin' })
    })

    test('leaves sessions from unknown apps as plain health_connect rows', async () => {
      const user = getTestUser()
      const { arrivals } = await processHealthConnectBatch(user, 'ExerciseSessionRecord', [
        {
          endTime: '2026-09-03T07:43:57+02:00',
          exerciseType: 56,
          metadata: { clientRecordId: 'abc', dataOrigin: 'com.polar.polarflow', id: 'hc-polar' },
          startTime: '2026-09-03T07:16:21+02:00',
        },
      ])
      expect(arrivals).toEqual([])
      const rows = await query(user, `SELECT source, external_id FROM activities`)
      expect(rows.rows[0]).toEqual({ external_id: null, source: 'health_connect' })
    })
  })

  describe('single-lift session types (#1651)', () => {
    const session = (exerciseType: number) => ({
      endTime: '2026-09-03T10:30:00Z',
      exerciseType,
      metadata: { dataOrigin: 'com.example.old', id: `hc-lift-${exerciseType}` },
      startTime: '2026-09-03T10:00:00Z',
    })

    const stored = async (user: string) =>
      (await query(user, `SELECT activity_type, data FROM activities WHERE deleted_at IS NULL`)).rows

    test.each([
      ['single', (user: string) => processHealthConnectData(user, 'ExerciseSessionRecord', session(6))],
      ['batch', (user: string) => processHealthConnectBatch(user, 'ExerciseSessionRecord', [session(6)])],
    ])('stores a bench press session as a strength session with one set (%s path)', async (_, store) => {
      const user = getTestUser()
      await store(user)

      const rows = await stored(user)
      expect(rows).toHaveLength(1)
      expect(rows[0].activity_type).toBe('strength_training')
      expect(rows[0].data.sets).toEqual([{ exercise: 'Bench Press' }])
      expect(rows[0].data).not.toHaveProperty('exerciseType')
    })

    test('leaves a strength training session as it is', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [session(70)])

      const rows = await stored(user)
      expect(rows[0].activity_type).toBe('strength_training')
      expect(rows[0].data).not.toHaveProperty('sets')
      expect(rows[0].data).not.toHaveProperty('exerciseType')
    })

    test('deletes a single-lift session by its record id', async () => {
      const user = getTestUser()
      await processHealthConnectData(user, 'ExerciseSessionRecord', session(6))

      expect(await deleteHealthConnectRecords(user, ['hc-lift-6'])).toBe(1)
      expect(await stored(user)).toHaveLength(0)
    })
  })

  describe('exercise session types', () => {
    const session = (exerciseType: number) => ({
      endTime: '2026-09-03T10:30:00Z',
      exerciseType,
      metadata: { dataOrigin: 'com.example.app', id: `hc-session-${exerciseType}` },
      startTime: '2026-09-03T10:00:00Z',
    })

    const storedTypes = async (user: string) =>
      (await query(user, `SELECT activity_type FROM activities WHERE deleted_at IS NULL`)).rows.map(
        (r) => r.activity_type,
      )

    test.each([
      ['single', (user: string) => processHealthConnectData(user, 'ExerciseSessionRecord', session(2))],
      ['batch', (user: string) => processHealthConnectBatch(user, 'ExerciseSessionRecord', [session(2)])],
    ])('stores a badminton session as badminton (%s path)', async (_, store) => {
      const user = getTestUser()
      await store(user)
      expect(await storedTypes(user)).toEqual(['badminton'])
    })

    test('keeps an other-workout session as generic exercise', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [session(0)])
      expect(await storedTypes(user)).toEqual(['exercise'])
    })
  })

  describe('a copy under a provider identity fills in type and title (#1831)', () => {
    const START = '2026-09-03T05:16:21Z'
    const END = '2026-09-03T05:43:57Z'
    const providers = [
      {
        clientRecordId: '24218667980',
        dataOrigin: 'com.garmin.android.apps.connectmobile',
        externalId: 'garmin-activity-24218667980',
        name: 'garmin',
        source: 'garmin' as DataSource,
      },
      {
        clientRecordId: 'gravl-session-6F1C2A3B-0000-4000-8000-000000000001',
        dataOrigin: 'com.liteup.getgains',
        externalId: 'gravl-workout-6f1c2a3b-0000-4000-8000-000000000001',
        name: 'gravl',
        source: 'gravl' as DataSource,
      },
    ]

    const copy = (
      p: (typeof providers)[number],
      exerciseType: number,
      extra: Record<string, unknown> = {},
    ) => ({
      endTime: END,
      exerciseType,
      metadata: { clientRecordId: p.clientRecordId, dataOrigin: p.dataOrigin, id: `hc-${p.name}` },
      startTime: START,
      ...extra,
    })

    const providerUpsert = (user: string, p: (typeof providers)[number]) =>
      upsertActivity(user, {
        activity_type: 'running',
        data: { provider_field: 1 },
        end_time: new Date(END),
        external_id: p.externalId,
        source: p.source,
        start_time: new Date(START),
        title: 'Morning Run',
      })

    const stored = async (user: string) => {
      const rows = (
        await query(
          user,
          `SELECT source, external_id, activity_type, title FROM activities WHERE deleted_at IS NULL`,
        )
      ).rows
      expect(rows).toHaveLength(1)
      return rows[0]
    }

    describe.each(providers)('$name identity', (p) => {
      test('the provider sync replaces a generic copy that arrived first', async () => {
        const user = getTestUser()
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0))
        expect(await stored(user)).toMatchObject({ activity_type: 'exercise', title: null })

        await providerUpsert(user, p)

        expect(await stored(user)).toMatchObject({
          activity_type: 'running',
          external_id: p.externalId,
          source: p.source,
          title: 'Morning Run',
        })
      })

      test.each([
        [
          'single',
          (user: string, data: Record<string, unknown>) =>
            processHealthConnectData(user, 'ExerciseSessionRecord', data),
        ],
        [
          'batch',
          (user: string, data: Record<string, unknown>) =>
            processHealthConnectBatch(user, 'ExerciseSessionRecord', [data]),
        ],
      ])('a copy after the provider keeps its type and title (%s path)', async (_, store) => {
        const user = getTestUser()
        await providerUpsert(user, p)

        await store(user, copy(p, 0))
        await store(user, copy(p, 70))

        expect(await stored(user)).toMatchObject({ activity_type: 'running', title: 'Morning Run' })
      })

      test('a re-sent copy changes nothing and reports no change', async () => {
        const user = getTestUser()
        await providerUpsert(user, p)
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0))
        const before = await stored(user)

        const resent = await upsertActivity(
          user,
          {
            activity_type: 'exercise',
            data: (await query(user, `SELECT data FROM activities`)).rows[0].data,
            end_time: new Date(END),
            external_id: p.externalId,
            source: p.source,
            start_time: new Date(START),
          },
          { onConflict: 'fill_in' },
        )

        expect(resent.changed).toBe(false)
        expect(await stored(user)).toEqual(before)
      })

      test('a specific type from the copy is not replaced by another copy', async () => {
        const user = getTestUser()
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 2))
        await processHealthConnectBatch(user, 'ExerciseSessionRecord', [copy(p, 70)])

        expect((await stored(user)).activity_type).toBe('badminton')
      })

      test('a specific type from the copy replaces a stored generic one', async () => {
        const user = getTestUser()
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0))
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 2))

        expect((await stored(user)).activity_type).toBe('badminton')
      })

      test('a copy fills an empty title', async () => {
        const user = getTestUser()
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0))
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0, { title: 'Lunch session' }))
        await processHealthConnectData(user, 'ExerciseSessionRecord', copy(p, 0, { title: 'Other' }))

        expect((await stored(user)).title).toBe('Lunch session')
      })
    })

    test('a batch mixing a plain row and a provider row applies each its own rule', async () => {
      const user = getTestUser()
      const garmin = providers[0]
      const plain = (exerciseType: number, title: string) => ({
        endTime: '2026-09-04T10:30:00Z',
        exerciseType,
        metadata: { dataOrigin: 'com.example.app', id: 'hc-plain' },
        notes: 'plain note',
        startTime: '2026-09-04T10:00:00Z',
        title,
      })
      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [plain(2, 'First')])
      await providerUpsert(user, garmin)

      await processHealthConnectBatch(user, 'ExerciseSessionRecord', [
        plain(2, 'Second'),
        copy(garmin, 70, { notes: 'garmin note', title: 'From HC' }),
      ])

      const rows = (
        await query(
          user,
          `SELECT id, source, activity_type, title FROM activities WHERE deleted_at IS NULL ORDER BY source`,
        )
      ).rows
      expect(rows).toMatchObject([
        { activity_type: 'running', source: 'garmin', title: 'Morning Run' },
        { activity_type: 'badminton', source: 'health_connect', title: 'Second' },
      ])
      const notes = (
        await query(
          user,
          `SELECT entity_id, content FROM notes WHERE source = 'health_connect' ORDER BY content`,
        )
      ).rows
      expect(notes).toEqual([
        { content: 'garmin note', entity_id: rows[0].id },
        { content: 'plain note', entity_id: rows[1].id },
      ])
    })
  })

  describe('MindfulnessSessionRecord (#1341)', () => {
    const mindfulnessSession = (overrides: Record<string, unknown> = {}) => ({
      endTime: '2026-09-03T10:21:00Z',
      metadata: { dataOrigin: 'com.wakingup.android', id: 'hc-mind-1' },
      mindfulnessSessionType: 1,
      notes: 'x',
      startTime: '2026-09-03T10:00:00Z',
      title: 'Meditation • What Is Real?',
      ...overrides,
    })

    test('stores a session as a plain health_connect meditation activity with its note', async () => {
      const user = getTestUser()

      const { arrivals } = await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [
        mindfulnessSession(),
      ])

      expect(arrivals).toEqual([])
      const rows = await query(
        user,
        `SELECT id, activity_type, source, external_id, title, data FROM activities WHERE deleted_at IS NULL`,
      )
      expect(rows.rows).toHaveLength(1)
      expect(rows.rows[0]).toMatchObject({
        activity_type: 'meditation',
        external_id: null,
        source: 'health_connect',
        title: 'Meditation • What Is Real?',
      })
      expect(rows.rows[0].data.mindfulnessSessionType).toBe(1)
      const notes = await query(
        user,
        `SELECT content, source FROM notes WHERE entity_type = 'activity' AND entity_id = $1`,
        [rows.rows[0].id],
      )
      expect(notes.rows).toEqual([{ content: 'x', source: 'health_connect' }])
    })

    test('re-sending the same session upserts the activity', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulnessSession()])
      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulnessSession({ notes: 'y' })])

      const rows = await query(user, `SELECT id FROM activities WHERE deleted_at IS NULL`)
      expect(rows.rows).toHaveLength(1)
      const notes = await query(user, `SELECT content FROM notes WHERE entity_id = $1`, [rows.rows[0].id])
      expect(notes.rows).toEqual([{ content: 'y' }])
    })

    test('ignores the "null" notes Waking Up writes for a session without notes (#1349)', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [
        mindfulnessSession({ notes: 'null' }),
      ])
      await processHealthConnectData(
        user,
        'MindfulnessSessionRecord',
        mindfulnessSession({
          endTime: '2026-09-03T11:21:00Z',
          metadata: { dataOrigin: 'org.wakingup.android', id: 'hc-mind-2' },
          notes: 'null',
          startTime: '2026-09-03T11:00:00Z',
        }),
      )

      const activities = await query(user, `SELECT id FROM activities WHERE deleted_at IS NULL`)
      expect(activities.rows).toHaveLength(2)
      const notes = await query(user, `SELECT content FROM notes`)
      expect(notes.rows).toEqual([])
    })

    test('deleting the Health Connect record removes the activity', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulnessSession()])

      const deleted = await deleteHealthConnectRecords(user, ['hc-mind-1'])
      expect(deleted).toBe(1)

      const rows = await query(user, `SELECT * FROM activities WHERE source = 'health_connect'`)
      expect(rows.rows).toHaveLength(0)
    })

    test('deleting the Health Connect record removes its synced note (#1348)', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [
        mindfulnessSession({ notes: 'Felt calm' }),
      ])
      const activity = await query(user, `SELECT id FROM activities WHERE source = 'health_connect'`)
      const activityId = activity.rows[0].id as string
      const before = await query(
        user,
        `SELECT content, source FROM notes WHERE entity_type = 'activity' AND entity_id = $1`,
        [activityId],
      )
      expect(before.rows).toEqual([{ content: 'Felt calm', source: 'health_connect' }])

      expect(await deleteHealthConnectRecords(user, ['hc-mind-1'])).toBe(1)

      const after = await query(
        user,
        `SELECT id FROM notes WHERE entity_type = 'activity' AND entity_id = $1`,
        [activityId],
      )
      expect(after.rows).toEqual([])
    })

    test('deleting the Health Connect record removes user comments and replies on it too', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [
        mindfulnessSession({ notes: 'Felt calm' }),
      ])
      const activity = await query(user, `SELECT id FROM activities WHERE source = 'health_connect'`)
      const activityId = activity.rows[0].id as string
      const comment = await insertNote(user, 'activity', activityId, 'Great session')
      await insertNote(user, 'note', comment.id, 'Agreed')

      expect(await deleteHealthConnectRecords(user, ['hc-mind-1'])).toBe(1)

      const remaining = await query(user, `SELECT id FROM notes`)
      expect(remaining.rows).toEqual([])
    })

    test('merges with an overlapping Garmin meditation into one activity', async () => {
      const user = getTestUser()
      const garminId = await insertActivity(user, {
        activity_type: 'meditation',
        data: {},
        end_time: new Date('2026-09-03T10:20:00Z'),
        external_id: 'garmin-activity-1',
        source: 'garmin',
        start_time: new Date('2026-09-03T10:00:30Z'),
        title: 'Breathwork',
      })

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulnessSession()])

      const hcRows = await query(user, `SELECT id FROM activities WHERE source = 'health_connect'`)
      const hcId = hcRows.rows[0].id as string

      const merged = await getActivities(
        user,
        'meditation',
        new Date('2026-09-03T00:00:00Z'),
        new Date('2026-09-04T00:00:00Z'),
      )
      expect(merged).toHaveLength(1)
      expect(merged[0].activity_type).toBe('meditation')
      expect(merged[0].start_time).toEqual(new Date('2026-09-03T10:00:00Z'))
      expect(merged[0].end_time).toEqual(new Date('2026-09-03T10:21:00Z'))
      expect(merged[0].source_ids).toEqual(expect.arrayContaining([garminId, hcId]))
      expect(merged[0].source_ids).toHaveLength(2)

      const supersession = await query(
        user,
        `SELECT id, superseded_by FROM activities WHERE id = ANY($1::uuid[])`,
        [[garminId, hcId]],
      )
      const supersededBy = new Map(
        supersession.rows.map((r) => [r.id as string, r.superseded_by as string | null]),
      )
      const losers = [...supersededBy].filter(([, winner]) => winner !== null)
      expect(losers).toHaveLength(1)
      const [loserId, winnerId] = losers[0]
      expect(new Set([loserId, winnerId])).toEqual(new Set([garminId, hcId]))
    })
  })

  describe('menstruation, sexual activity and breathing (#1703)', () => {
    const TZ = 'Europe/Stockholm'
    const DAY_MS = 24 * 60 * 60 * 1000
    /** Local midnight in Stockholm (UTC+2 in May) of 10 May 2026 + `n` days. */
    const localDay = (n: number): Date => new Date(Date.parse('2026-05-09T22:00:00Z') + n * DAY_MS)
    const flowRecord = (id: string, time: string, flow = 2) => ({
      flow,
      metadata: { dataOrigin: 'com.cycle.app', id },
      time,
    })
    const periodRecord = (id: string, startTime: string, endTime: string) => ({
      endTime,
      metadata: { dataOrigin: 'com.cycle.app', id },
      startTime,
    })
    const rowsOf = async (user: string, activityType: string) =>
      (
        await query(
          user,
          `SELECT id, activity_type, source, external_id, start_time, end_time, title, data, superseded_by
             FROM activities WHERE deleted_at IS NULL AND activity_type = $1 ORDER BY start_time, external_id`,
          [activityType],
        )
      ).rows

    beforeEach(async () => {
      const user = getTestUser()
      await query(user, `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
      await upsertUserSettings(user, { device_timezone: TZ })
    })

    test('flow records become menstruation rows on whole local days', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', '2026-05-10T06:00:00Z', 3),
        flowRecord('flow-2', '2026-05-11T21:30:00Z', 1),
      ])

      expect((await getActivityTypeDefinition(user, 'menstruation'))?.name).toBe('menstruation')
      const rows = await rowsOf(user, 'menstruation')
      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({
        data: { flow: 'heavy' },
        end_time: localDay(1),
        external_id: 'flow-1',
        source: 'health_connect',
        start_time: localDay(0),
        title: null,
      })
      expect(rows[1]).toMatchObject({
        data: { flow: 'light' },
        end_time: localDay(2),
        external_id: 'flow-2',
        start_time: localDay(1),
      })
    })

    test('a period and the flow of its first day, both at local midnight, are two rows', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MenstruationPeriodRecord', [
        periodRecord('period-1', localDay(0).toISOString(), localDay(4).toISOString()),
      ])
      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', localDay(0).toISOString()),
      ])

      const rows = await rowsOf(user, 'menstruation')
      expect(rows.map((r) => [r.external_id, r.start_time, r.end_time])).toEqual([
        ['flow-1', localDay(0), localDay(1)],
        ['period-1', localDay(0), localDay(4)],
      ])
    })

    test('re-sending a record with a changed flow or a moved time updates its one row', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', '2026-05-10T06:00:00Z', 1),
      ])
      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', '2026-05-11T06:00:00Z', 3),
      ])

      const rows = await rowsOf(user, 'menstruation')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ data: { flow: 'heavy' }, start_time: localDay(1) })
    })

    test('deleting a flow record removes only its row, not the period at the same start', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MenstruationPeriodRecord', [
        periodRecord('period-1', localDay(0).toISOString(), localDay(3).toISOString()),
      ])
      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', localDay(0).toISOString()),
      ])

      expect(await deleteHealthConnectRecords(user, ['flow-1'])).toBe(1)

      const rows = await rowsOf(user, 'menstruation')
      expect(rows.map((r) => r.external_id)).toEqual(['period-1'])
      expect(rows[0].superseded_by).toBeNull()
    })

    test("merges with Garmin's period over the same days into one", async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-1', '2026-05-10T06:00:00Z'),
      ])
      await insertActivity(user, {
        activity_type: 'menstruation',
        data: { period_length_days: 5 },
        end_time: localDay(5),
        external_id: 'garmin-period-2026-05-10',
        source: 'garmin',
        start_time: localDay(0),
        title: 'Menstruation',
      })
      await processHealthConnectBatch(user, 'MenstruationFlowRecord', [
        flowRecord('flow-2', '2026-05-11T06:00:00Z'),
        flowRecord('flow-3', '2026-05-12T06:00:00Z'),
        flowRecord('flow-4', '2026-05-13T06:00:00Z'),
        flowRecord('flow-5', '2026-05-14T06:00:00Z'),
      ])

      const merged = await getActivities(user, 'menstruation', localDay(-1), localDay(7))
      expect(merged).toHaveLength(1)
      expect(merged[0].start_time).toEqual(localDay(0))
      expect(merged[0].end_time).toEqual(localDay(5))
      const live = (await rowsOf(user, 'menstruation')).filter((r) => r.superseded_by === null)
      expect(live.map((r) => r.source)).toEqual(['garmin'])
    })

    test('a sexual activity record becomes a point row with protection_used', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'SexualActivityRecord', [
        { metadata: { id: 'sex-1' }, protectionUsed: 2, time: '2026-05-10T20:15:00Z' },
      ])

      const rows = await rowsOf(user, 'sexual_activity')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        data: { protection_used: false },
        end_time: null,
        external_id: 'sex-1',
        source: 'health_connect',
        start_time: new Date('2026-05-10T20:15:00Z'),
      })
    })

    test("lands on the user's own sex type", async () => {
      const user = getTestUser()
      await insertActivityTypeDefinition(user, {
        display_category: 'other',
        display_name: 'Sex',
        name: 'sex',
      })

      await processHealthConnectBatch(user, 'SexualActivityRecord', [
        { metadata: { id: 'sex-1' }, protectionUsed: 1, time: '2026-05-10T20:15:00Z' },
      ])

      expect(await rowsOf(user, 'sexual_activity')).toHaveLength(0)
      expect((await rowsOf(user, 'sex')).map((r) => r.data)).toEqual([{ protection_used: true }])
    })

    const mindfulness = (mindfulnessSessionType: number) => ({
      endTime: '2026-05-10T07:10:00Z',
      metadata: { dataOrigin: 'com.wakingup.android', id: `mind-${mindfulnessSessionType}` },
      mindfulnessSessionType,
      notes: 'calm',
      startTime: '2026-05-10T07:00:00Z',
      title: 'Box breathing',
    })

    test('a breathing session becomes guided_breathing, keeping its title and note', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulness(2)])

      const rows = await rowsOf(user, 'guided_breathing')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ external_id: null, source: 'health_connect', title: 'Box breathing' })
      const notes = await query(user, `SELECT content FROM notes WHERE entity_id = $1`, [rows[0].id])
      expect(notes.rows).toEqual([{ content: 'calm' }])
      expect(await rowsOf(user, 'meditation')).toHaveLength(0)
    })

    test('a meditation session stays meditation', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulness(1)])

      expect(await rowsOf(user, 'meditation')).toHaveLength(1)
      expect(await rowsOf(user, 'guided_breathing')).toHaveLength(0)
    })

    test('deleting a breathing record removes its guided_breathing row and a legacy meditation row', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'MindfulnessSessionRecord', [mindfulness(2)])
      await insertActivity(user, {
        activity_type: 'meditation',
        data: { mindfulnessSessionType: 2 },
        end_time: new Date('2026-05-10T07:10:00Z'),
        source: 'health_connect',
        start_time: new Date('2026-05-10T07:00:00Z'),
      })

      expect(await deleteHealthConnectRecords(user, ['mind-2'])).toBe(1)

      const left = await query(user, `SELECT 1 FROM activities`)
      expect(left.rows).toHaveLength(0)
    })

    test('the single-record path creates a flow row too', async () => {
      const user = getTestUser()

      await processHealthConnectData(
        user,
        'MenstruationFlowRecord',
        flowRecord('flow-1', '2026-05-10T06:00:00Z'),
      )

      const rows = await rowsOf(user, 'menstruation')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        data: { flow: 'medium' },
        external_id: 'flow-1',
        start_time: localDay(0),
      })
    })
  })

  describe('VeryFit sleep notes (#2229)', () => {
    const VERYFIT_NOTES =
      'totalSeconds=27060;fallAsleep=2026-12-05 02:06:00;wakeUp=2026-12-05 09:37:00;deep=6600;light=16800;awake=300;rem=3360;breathQuality=70;avgRespirRate=14;score=77;nap=0;'

    const sleepSession = (overrides: Record<string, unknown> = {}) => ({
      endTime: '2026-12-05T08:37:00Z',
      metadata: { dataOrigin: 'com.veryfit.ring', id: 'hc-sleep-veryfit' },
      notes: VERYFIT_NOTES,
      stages: [],
      startTime: '2026-12-05T01:06:00Z',
      ...overrides,
    })

    const sleepRow = async (user: string) => {
      const rows = await query(user, `SELECT id, data FROM activities WHERE deleted_at IS NULL`)
      expect(rows.rows).toHaveLength(1)
      return rows.rows[0] as { id: string; data: Record<string, unknown> }
    }

    const noteContents = async (user: string, id: string) =>
      (
        await query(user, `SELECT content FROM notes WHERE entity_type = 'activity' AND entity_id = $1`, [id])
      ).rows.map((r) => r.content as string)

    const sleepScores = async (user: string) =>
      (
        await query(
          user,
          `SELECT time, value, source FROM time_series WHERE metric = 'sleep_score' ORDER BY time`,
        )
      ).rows.map((r) => ({ source: r.source, time: (r.time as Date).toISOString(), value: Number(r.value) }))

    test('a batch parses the notes into data and a sleep score, and stores no note', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'SleepSessionRecord', [sleepSession()])

      const row = await sleepRow(user)
      expect(row.data).toMatchObject({
        avg_respiration_rate: 14,
        awake_seconds: 300,
        deep_sleep_seconds: 6600,
        light_sleep_seconds: 16800,
        rem_sleep_seconds: 3360,
        sleep_score: 77,
        veryfit: { breath_quality: 70, nap: 0, total_seconds: 27060 },
      })
      expect(row.data).not.toHaveProperty('notes')
      expect(await noteContents(user, row.id)).toEqual([])
      expect(await sleepScores(user)).toEqual([
        { source: 'health_connect', time: '2026-12-05T08:37:00.000Z', value: 77 },
      ])
      const raw = await query(user, `SELECT data FROM raw_records WHERE record_type = 'SleepSessionRecord'`)
      expect(raw.rows[0].data.notes).toBe(VERYFIT_NOTES)
    })

    test('free text beside the VeryFit values is kept as the note', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'SleepSessionRecord', [
        sleepSession({ notes: `${VERYFIT_NOTES}Woke up once` }),
      ])

      const row = await sleepRow(user)
      expect(row.data).toMatchObject({ notes: 'Woke up once', sleep_score: 77 })
      expect(await noteContents(user, row.id)).toEqual(['Woke up once'])
    })

    test('a sleep note that is not VeryFit is stored as before', async () => {
      const user = getTestUser()

      await processHealthConnectBatch(user, 'SleepSessionRecord', [sleepSession({ notes: 'Slept well' })])

      const row = await sleepRow(user)
      expect(row.data.notes).toBe('Slept well')
      expect(row.data).not.toHaveProperty('sleep_score')
      expect(await noteContents(user, row.id)).toEqual(['Slept well'])
      expect(await sleepScores(user)).toEqual([])
    })

    test('the single-record path parses the notes too', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'SleepSessionRecord', sleepSession())
      await processHealthConnectData(user, 'SleepSessionRecord', sleepSession())

      const row = await sleepRow(user)
      expect(row.data).toMatchObject({ deep_sleep_seconds: 6600, sleep_score: 77 })
      expect(row.data).not.toHaveProperty('notes')
      expect(await noteContents(user, row.id)).toEqual([])
      expect(await sleepScores(user)).toEqual([
        { source: 'health_connect', time: '2026-12-05T08:37:00.000Z', value: 77 },
      ])
    })

    test('a re-sync with a later end moves the score point to the new end (#2231)', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'sleep_score', source: 'oura', time: new Date('2026-12-05T08:37:00Z'), value: 80 },
        {
          metric: 'sleep_score',
          source: 'health_connect',
          time: new Date('2026-12-04T08:00:00Z'),
          value: 70,
        },
      ])

      await processHealthConnectBatch(user, 'SleepSessionRecord', [sleepSession()])
      await processHealthConnectBatch(user, 'SleepSessionRecord', [
        sleepSession({ endTime: '2026-12-05T09:00:00Z' }),
      ])

      expect(await sleepScores(user)).toEqual([
        { source: 'health_connect', time: '2026-12-04T08:00:00.000Z', value: 70 },
        { source: 'oura', time: '2026-12-05T08:37:00.000Z', value: 80 },
        { source: 'health_connect', time: '2026-12-05T09:00:00.000Z', value: 77 },
      ])
      const row = await query(user, `SELECT end_time FROM activities WHERE deleted_at IS NULL`)
      expect((row.rows[0].end_time as Date).toISOString()).toBe('2026-12-05T09:00:00.000Z')
    })

    test('a batch that adopts a plain row moves its score point to the new end', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [sleepSession()])

      await processHealthConnectBatch(user, 'SleepSessionRecord', [
        sleepSession({
          endTime: '2026-12-05T09:00:00+00:00',
          metadata: {
            clientRecordId: '1796428800000',
            dataOrigin: 'com.garmin.android.apps.connectmobile',
            id: 'hc-sleep-garmin',
          },
          startTime: '2026-12-05T01:06:00+00:00',
        }),
      ])

      const rows = await query(user, `SELECT source FROM activities WHERE deleted_at IS NULL`)
      expect(rows.rows).toEqual([{ source: 'garmin' }])
      expect(await sleepScores(user)).toEqual([
        { source: 'health_connect', time: '2026-12-05T09:00:00.000Z', value: 77 },
      ])
    })

    test('the single-record path moves the score point to the new end too', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'SleepSessionRecord', sleepSession())
      await processHealthConnectData(
        user,
        'SleepSessionRecord',
        sleepSession({ endTime: '2026-12-05T09:00:00Z' }),
      )

      expect(await sleepScores(user)).toEqual([
        { source: 'health_connect', time: '2026-12-05T09:00:00.000Z', value: 77 },
      ])
    })
  })

  describe('plausibility gates (#1723)', () => {
    const NIGHT_START = '2026-12-04T23:00:00Z'
    const MIN = 60_000

    /** Consecutive HC stage entries from `start`, each `[stage, minutes]`. */
    const timeline = (start: string, ...entries: [number, number][]) => {
      let at = Date.parse(start)
      return entries.map(([stage, minutes]) => {
        const startTime = new Date(at).toISOString()
        at += minutes * MIN
        return { endTime: new Date(at).toISOString(), stage, startTime }
      })
    }

    const night = (stages: ReturnType<typeof timeline>, metadata: Record<string, unknown> = {}) => ({
      endTime: stages[stages.length - 1].endTime,
      metadata: { dataOrigin: 'com.example.writer', id: 'hc-night', ...metadata },
      stages,
      startTime: stages[0].startTime,
    })

    const implausibleStages = timeline(NIGHT_START, [4, 90], [5, 300], [6, 90])

    const hrvRecord = (id: string, ms: number, time: string) => ({
      heartRateVariabilityMillis: ms,
      metadata: { dataOrigin: 'com.example.writer', id },
      time,
    })

    const storedSleep = async (user: string) => {
      const rows = await query(
        user,
        `SELECT source, start_time, end_time, data FROM activities WHERE deleted_at IS NULL AND activity_type = 'sleep'`,
      )
      expect(rows.rows).toHaveLength(1)
      return rows.rows[0] as {
        source: string
        start_time: Date
        end_time: Date
        data: Record<string, unknown>
      }
    }

    const stagesOf = (data: Record<string, unknown>) =>
      (data.stages as { stage: number }[]).map((s) => s.stage)

    const asleepMinutes = (stages: { stage: number; startTime: string; endTime: string }[]) =>
      stages
        .filter((s) => [2, 4, 5, 6].includes(s.stage))
        .reduce((sum, s) => sum + (Date.parse(s.endTime) - Date.parse(s.startTime)) / MIN, 0)

    test('an HRV outside 1–300 ms keeps its raw record but stores no point', async () => {
      const user = getTestUser()

      const { rejected } = await processHealthConnectBatch(user, 'HeartRateVariabilityRmssdRecord', [
        hrvRecord('hrv-ok', 40, '2026-12-05T01:00:00Z'),
        hrvRecord('hrv-bad', 500, '2026-12-05T02:00:00Z'),
      ])

      const raw = await query(user, `SELECT external_id FROM raw_records ORDER BY external_id`)
      expect(raw.rows.map((r) => r.external_id)).toEqual(['hrv-bad', 'hrv-ok'])
      const points = await query(user, `SELECT value FROM time_series WHERE metric = 'hrv_rmssd'`)
      expect(points.rows.map((r) => Number(r.value))).toEqual([40])
      expect(rejected).toEqual([
        {
          kind: 'hrv_rmssd',
          limit: 300,
          origin: 'com.example.writer',
          time: new Date('2026-12-05T02:00:00Z'),
          value: 500,
        },
      ])
    })

    test('a night mostly deep keeps its times and total but loses the split', async () => {
      const user = getTestUser()

      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [
        night(implausibleStages),
      ])

      const row = await storedSleep(user)
      expect(row.start_time.toISOString()).toBe('2026-12-04T23:00:00.000Z')
      expect(row.end_time.toISOString()).toBe('2026-12-05T07:00:00.000Z')
      expect(stagesOf(row.data)).toEqual([2, 2, 2])
      expect(asleepMinutes(row.data.stages as Parameters<typeof asleepMinutes>[0])).toBe(480)
      const raw = await query(user, `SELECT data FROM raw_records WHERE record_type = 'SleepSessionRecord'`)
      expect(stagesOf(raw.rows[0].data)).toEqual([4, 5, 6])
      expect(rejected).toEqual([
        {
          kind: 'sleep_stages',
          limit: 0.5,
          origin: 'com.example.writer',
          time: new Date('2026-12-05T07:00:00Z'),
          value: 300 / 480,
        },
      ])
    })

    test('a re-sent night with implausible stages replaces the stages stored before', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [
        night(timeline(NIGHT_START, [4, 240], [5, 90], [6, 150])),
      ])
      expect(stagesOf((await storedSleep(user)).data)).toEqual([4, 5, 6])

      await processHealthConnectBatch(user, 'SleepSessionRecord', [night(implausibleStages)])

      expect(stagesOf((await storedSleep(user)).data)).toEqual([2, 2, 2])
    })

    test('a sleep under the Garmin identity keeps the stages the Garmin sync wrote', async () => {
      const user = getTestUser()
      const garminStart = '2026-09-02T22:49:43Z'
      const garminStages = timeline(garminStart, [4, 200], [5, 80], [6, 100])
      await insertActivity(user, {
        activity_type: 'sleep',
        data: { stages: garminStages },
        end_time: new Date(garminStages[garminStages.length - 1].endTime),
        external_id: 'garmin-sleep-2026-09-03',
        source: 'garmin',
        start_time: new Date(garminStart),
      })

      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [
        {
          endTime: garminStages[garminStages.length - 1].endTime,
          metadata: {
            clientRecordId: '1788386400000',
            dataOrigin: 'com.garmin.android.apps.connectmobile',
            id: 'hc-sleep-garmin',
          },
          stages: timeline(garminStart, [4, 60], [5, 300], [6, 20]),
          startTime: '2026-09-03T00:49:43+02:00',
        },
      ])

      const row = await storedSleep(user)
      expect(row.source).toBe('garmin')
      expect(row.data.stages).toEqual(garminStages)
      expect(rejected).toHaveLength(1)
      expect(rejected[0]).toMatchObject({
        kind: 'sleep_stages',
        origin: 'com.garmin.android.apps.connectmobile',
      })
    })

    test('a short nap is not judged', async () => {
      const user = getTestUser()
      const nap = timeline('2026-12-05T12:00:00Z', [4, 24], [5, 96])

      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [night(nap)])

      expect((await storedSleep(user)).data.stages).toEqual(nap)
      expect(rejected).toEqual([])
    })

    test('a VeryFit night mostly deep drops the stage totals and keeps the score', async () => {
      const user = getTestUser()

      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [
        {
          endTime: '2026-12-05T08:37:00Z',
          metadata: { dataOrigin: 'com.veryfit.ring', id: 'hc-sleep-veryfit' },
          notes: 'deep=18000;light=7200;awake=300;rem=1800;score=70;',
          stages: [],
          startTime: '2026-12-05T01:06:00Z',
        },
      ])

      const row = await storedSleep(user)
      expect(row.data).not.toHaveProperty('deep_sleep_seconds')
      expect(row.data).not.toHaveProperty('light_sleep_seconds')
      expect(row.data).not.toHaveProperty('rem_sleep_seconds')
      expect(row.data).toMatchObject({ awake_seconds: 300, sleep_score: 70 })
      const scores = await query(user, `SELECT value FROM time_series WHERE metric = 'sleep_score'`)
      expect(scores.rows.map((r) => Number(r.value))).toEqual([70])
      expect(rejected).toEqual([
        expect.objectContaining({ kind: 'sleep_stages', origin: 'com.veryfit.ring', value: 18000 / 27000 }),
      ])
    })

    test('a VeryFit night with a plausible timeline and implausible totals loses the totals, reported once', async () => {
      const user = getTestUser()
      const stages = timeline('2026-12-05T01:06:00Z', [4, 240], [5, 90], [6, 120])

      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [
        {
          ...night(stages, { dataOrigin: 'com.veryfit.ring', id: 'hc-sleep-veryfit' }),
          notes: 'deep=18000;light=7200;awake=300;rem=1800;score=70;',
        },
      ])

      const row = await storedSleep(user)
      expect(row.data.stages).toEqual(stages)
      expect(row.data).not.toHaveProperty('deep_sleep_seconds')
      expect(row.data).not.toHaveProperty('light_sleep_seconds')
      expect(row.data).not.toHaveProperty('rem_sleep_seconds')
      expect(row.data).toMatchObject({ awake_seconds: 300, sleep_score: 70 })
      expect(rejected).toEqual([
        {
          kind: 'sleep_stages',
          limit: 0.5,
          origin: 'com.veryfit.ring',
          time: new Date('2026-12-05T08:36:00Z'),
          value: 18000 / 27000,
        },
      ])
    })

    test('the single-record path stores the same as the batch', async () => {
      const user = getTestUser()

      await processHealthConnectData(user, 'SleepSessionRecord', night(implausibleStages))
      await processHealthConnectData(
        user,
        'HeartRateVariabilityRmssdRecord',
        hrvRecord('hrv-bad', 0.5, '2026-12-05T02:00:00Z'),
      )

      expect(stagesOf((await storedSleep(user)).data)).toEqual([2, 2, 2])
      const points = await query(user, `SELECT value FROM time_series WHERE metric = 'hrv_rmssd'`)
      expect(points.rows).toEqual([])
    })

    test('deleting a rejected HRV record removes its raw record', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'HeartRateVariabilityRmssdRecord', [
        hrvRecord('hrv-bad', 500, '2026-12-05T02:00:00Z'),
      ])

      expect(await deleteHealthConnectRecords(user, ['hrv-bad'])).toBe(1)

      const raw = await query(user, `SELECT external_id FROM raw_records`)
      expect(raw.rows).toEqual([])
    })
  })
})
