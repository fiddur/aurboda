import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import { energySourcesFor } from './energy-sources.ts'
import { upsertUserSettings } from './settings.ts'
import {
  deleteTimeSeriesBySource,
  deleteTimeSeriesMetric,
  deleteTimeSeriesPoint,
  deleteTimeSeriesPoints,
  getDailyAggregates,
  getDailySampleCounts,
  getDistinctMetrics,
  getLatestMetricSampleTimeBefore,
  getLatestMetricValuesMulti,
  getMetricMeansForWindows,
  getTimeBucketStarts,
  getRawDailySums,
  getTimeSeries,
  getTimeSeriesBucketed,
  getTimeSeriesEntriesMultiMetric,
  getTimeSeriesBySource,
  getTimeSeriesStats,
  getTimeSeriesWithSource,
  findSourcesInWindows,
  hasTimeSeries,
  insertTimeSeries,
  insertTimeSeriesCounted,
  insertTimeSeriesKeepingGreater,
  insertTimeSeriesSkippingEqual,
  reconcileTimeSeries,
  replaceTimeSeriesInWindow,
  softDeleteTimeSeriesInWindows,
  sourceFilterFor,
  withTimeSeriesImportLock,
} from './time-series.ts'

// Increase timeout for container startup
const CONTAINER_TIMEOUT = 120_000

describe('Time Series Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('insertTimeSeries', () => {
    test('inserts and retrieves time series data', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:01:00Z'), value: 75 },
      ])

      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(2)
      expect(data[0][1]).toBe(72)
      expect(data[1][1]).toBe(75)
    })

    test('upserts on conflict (same time + metric + source)', async () => {
      const user = getTestUser()

      // Use a non-cumulative metric since cumulative metrics (steps, distance, etc.)
      // filter by aggregate source in getTimeSeries
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'health_connect', time: new Date('2024-01-15T00:00:00Z'), value: 75.5 },
      ])

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'health_connect', time: new Date('2024-01-15T00:00:00Z'), value: 76.0 },
      ])

      const data = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(1)
      expect(data[0][1]).toBe(76.0)
    })

    test('stamps updated_at on insert and moves it only when the value changes', async () => {
      const user = getTestUser()
      const point = {
        metric: 'steps',
        source: 'health_connect_aggregate' as const,
        time: new Date('2026-06-02T00:00:00Z'),
      }
      const readStamp = async () => {
        const r = await query<{ updated_at: Date }>(
          user,
          `SELECT updated_at FROM time_series WHERE metric = 'steps'`,
        )
        return r.rows[0].updated_at
      }

      await insertTimeSeries(user, [{ ...point, value: 5000 }])
      const first = await readStamp()
      expect(Date.now() - first.getTime()).toBeLessThan(60_000)

      await query(user, `UPDATE time_series SET updated_at = $1`, [new Date('2026-06-02T06:00:00Z')])
      await insertTimeSeries(user, [{ ...point, value: 5000 }])
      expect((await readStamp()).toISOString()).toBe('2026-06-02T06:00:00.000Z')

      await insertTimeSeries(user, [{ ...point, value: 5100 }])
      const bumped = await readStamp()
      expect(bumped.getTime()).toBeGreaterThan(new Date('2026-06-02T06:00:00Z').getTime())
      expect(Date.now() - bumped.getTime()).toBeLessThan(60_000)
    })

    test('handles empty array gracefully', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [])

      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(data).toHaveLength(0)
    })

    test('deduplicates points with same time+metric+source before insert', async () => {
      const user = getTestUser()

      // Insert multiple points with same key - should keep last value
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 75 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 78 },
      ])

      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(1)
      expect(data[0][1]).toBe(78) // Last value wins
    })

    test('preserves points with different timestamps', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:01Z'), value: 75 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:02Z'), value: 78 },
      ])

      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(3)
    })

    test('deduplicates only matching time+metric+source combinations', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        {
          metric: 'resting_heart_rate',
          source: 'health_connect',
          time: new Date('2024-01-15T10:00:00Z'),
          value: 65,
        },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 80 },
      ])

      const hrData = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      const restingHrData = await getTimeSeries(
        user,
        'resting_heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(hrData).toHaveLength(1)
      expect(hrData[0][1]).toBe(80) // Last heart_rate value
      expect(restingHrData).toHaveLength(1)
      expect(restingHrData[0][1]).toBe(65) // resting_heart_rate unchanged
    })

    test('cumulative metrics (steps) only return aggregate source data', async () => {
      const user = getTestUser()

      // Insert raw health_connect data (individual readings throughout the day)
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 500 },
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T12:00:00Z'), value: 1200 },
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T14:00:00Z'), value: 800 },
      ])

      // Insert aggregate data (deduplicated daily totals)
      await insertTimeSeries(user, [
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-15T00:00:00Z'),
          value: 8500,
        },
      ])

      // getTimeSeries should only return the aggregate, not the raw readings
      const data = await getTimeSeries(
        user,
        'steps',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(1)
      expect(data[0][1]).toBe(8500) // Only the aggregate, not sum of raw readings
    })

    test('non-cumulative metrics (heart_rate) return all source data', async () => {
      const user = getTestUser()

      // Insert data from multiple sources
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T10:05:00Z'), value: 74 },
      ])

      // getTimeSeries should return all sources for non-cumulative metrics
      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(2)
    })
  })

  describe('getRawDailySums', () => {
    test('sums every source per UTC day, skipping deleted points and days outside the range', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'steps', source: 'garmin', time: new Date('2024-01-15T08:00:00Z'), value: 4000 },
        { metric: 'steps', source: 'oura', time: new Date('2024-01-15T23:30:00Z'), value: 1000 },
        { metric: 'steps', source: 'garmin', time: new Date('2024-01-16T09:00:00Z'), value: 7000 },
        { metric: 'steps', source: 'garmin', time: new Date('2024-01-17T09:00:00Z'), value: 9000 },
        { metric: 'distance', source: 'garmin', time: new Date('2024-01-15T09:00:00Z'), value: 3000 },
      ])
      await query(user, `UPDATE time_series SET deleted_at = NOW() WHERE metric = 'steps' AND value = 7000`)

      const sums = await getRawDailySums(
        user,
        'steps',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T23:59:59.999Z'),
      )

      expect(sums).toEqual([{ date: '2024-01-15', sum: 5000 }])
    })

    test('returns an empty list when the metric has no data', async () => {
      const sums = await getRawDailySums(
        getTestUser(),
        'steps',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
      )

      expect(sums).toEqual([])
    })

    test('keys days in the given timezone', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'garmin', time: new Date('2024-01-10T23:30:00Z'), value: 500 },
      ])
      const start = new Date('2024-01-10T00:00:00Z')
      const end = new Date('2024-01-11T23:00:00Z')

      expect(await getRawDailySums(user, 'steps', start, end)).toEqual([{ date: '2024-01-10', sum: 500 }])
      expect(await getRawDailySums(user, 'steps', start, end, 'Europe/Stockholm')).toEqual([
        { date: '2024-01-11', sum: 500 },
      ])
    })
  })

  describe('getDailyAggregates', () => {
    test('groups by the calendar day in the given timezone, for cumulative and other metrics', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'aurboda', time: new Date('2024-01-10T23:30:00Z'), value: 500 },
        { metric: 'weight', source: 'garmin', time: new Date('2024-01-10T23:30:00Z'), value: 72 },
      ])
      const start = new Date('2024-01-10T00:00:00Z')
      const end = new Date('2024-01-11T23:00:00Z')
      const dates = (rows: { date: string; metric: string }[]) => rows.map((r) => [r.metric, r.date])

      expect(dates(await getDailyAggregates(user, ['steps', 'weight'], start, end))).toEqual([
        ['steps', '2024-01-10'],
        ['weight', '2024-01-10'],
      ])
      expect(
        dates(await getDailyAggregates(user, ['steps', 'weight'], start, end, 'Europe/Stockholm')),
      ).toEqual([
        ['steps', '2024-01-11'],
        ['weight', '2024-01-11'],
      ])
    })

    test('with a source, counts only that source, also for a cumulative metric', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-10T10:00:00Z'),
          value: 500,
        },
        { metric: 'steps', source: 'garmin', time: new Date('2024-01-10T11:00:00Z'), value: 700 },
        { metric: 'readiness_score', source: 'oura', time: new Date('2024-01-10T06:00:00Z'), value: 85 },
        { metric: 'readiness_score', source: 'garmin', time: new Date('2024-01-10T07:00:00Z'), value: 60 },
      ])
      const start = new Date('2024-01-10T00:00:00Z')
      const end = new Date('2024-01-10T23:59:59Z')
      const values = (rows: { avg: number; metric: string; sum: number }[]) =>
        rows.map((r) => [r.metric, r.avg, r.sum])

      expect(
        values(await getDailyAggregates(user, ['readiness_score', 'steps'], start, end, 'UTC', 'garmin')),
      ).toEqual([
        ['readiness_score', 60, 60],
        ['steps', 700, 700],
      ])
      expect(values(await getDailyAggregates(user, ['steps'], start, end, 'UTC'))).toEqual([
        ['steps', 500, 500],
      ])
    })
  })

  describe('getLatestMetricSampleTimeBefore', () => {
    test('is the latest sample before the instant, from the source when given', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'garmin', time: new Date('2024-01-05T07:00:00Z'), value: 72 },
        { metric: 'weight', source: 'manual', time: new Date('2024-01-07T07:00:00Z'), value: 73 },
        { metric: 'weight', source: 'garmin', time: new Date('2024-01-12T07:00:00Z'), value: 74 },
      ])
      const before = new Date('2024-01-10T00:00:00Z')

      expect(await getLatestMetricSampleTimeBefore(user, 'weight', before)).toEqual(
        new Date('2024-01-07T07:00:00Z'),
      )
      expect(await getLatestMetricSampleTimeBefore(user, 'weight', before, 'garmin')).toEqual(
        new Date('2024-01-05T07:00:00Z'),
      )
      expect(
        await getLatestMetricSampleTimeBefore(user, 'weight', new Date('2024-01-01T00:00:00Z')),
      ).toBeUndefined()
    })
  })

  describe('hasTimeSeries', () => {
    const start = new Date('2024-01-15T10:00:00Z')
    const end = new Date('2024-01-15T11:00:00Z')

    test('is true only when a point of the metric falls in the window', async () => {
      const user = getTestUser()
      expect(await hasTimeSeries(user, 'heart_rate', start, end)).toBe(false)

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T12:00:00Z'), value: 72 },
        { metric: 'stress_level', source: 'garmin', time: new Date('2024-01-15T10:30:00Z'), value: 30 },
      ])
      expect(await hasTimeSeries(user, 'heart_rate', start, end)).toBe(false)

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T10:30:00Z'), value: 72 },
      ])
      expect(await hasTimeSeries(user, 'heart_rate', start, end)).toBe(true)
    })

    test('honours the same source filter as getTimeSeries', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T10:30:00Z'), value: 500 },
      ])
      expect(await hasTimeSeries(user, 'steps', start, end)).toBe(false)

      await insertTimeSeries(user, [
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-15T10:30:00Z'),
          value: 500,
        },
      ])
      expect(await hasTimeSeries(user, 'steps', start, end)).toBe(true)
    })

    test('ignores soft-deleted points', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T10:30:00Z'), value: 72 },
      ])
      await query(user, `UPDATE time_series SET deleted_at = NOW()`)
      expect(await hasTimeSeries(user, 'heart_rate', start, end)).toBe(false)
    })
  })

  describe('getTimeSeriesWithSource', () => {
    test('returns time, value, and source for each data point', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'manual', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
        { metric: 'weight', source: 'health_connect', time: new Date('2024-01-15T09:00:00Z'), value: 75.3 },
      ])

      const data = await getTimeSeriesWithSource(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(2)
      expect(data[0]).toEqual({
        source: 'manual',
        time: new Date('2024-01-15T08:00:00Z'),
        value: 75.5,
      })
      expect(data[1]).toEqual({
        source: 'health_connect',
        time: new Date('2024-01-15T09:00:00Z'),
        value: 75.3,
      })
    })

    test('filters cumulative metrics to aggregate source only', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 100 },
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-01-15T00:00:00Z'),
          value: 8500,
        },
      ])

      const data = await getTimeSeriesWithSource(
        user,
        'steps',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(1)
      expect(data[0].source).toBe('health_connect_aggregate')
      expect(data[0].value).toBe(8500)
    })
  })

  describe('getTimeSeriesBucketed', () => {
    test('returns aggregated buckets for a single metric', async () => {
      const user = getTestUser()

      // Insert heart rate data spread across two 15-minute buckets
      await insertTimeSeries(user, [
        // Bucket 1: 10:00-10:15 (values: 70, 72, 74)
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:05:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:10:00Z'), value: 74 },
        // Bucket 2: 10:15-10:30 (values: 80, 85, 90)
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:15:00Z'), value: 80 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:20:00Z'), value: 85 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:25:00Z'), value: 90 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:30:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(2)

      // First bucket: 10:00-10:15
      expect(buckets[0].bucket_start).toEqual(new Date('2024-01-15T10:00:00Z'))
      expect(buckets[0].metric).toBe('heart_rate')
      expect(buckets[0].count).toBe(3)
      expect(buckets[0].min).toBe(70)
      expect(buckets[0].max).toBe(74)
      expect(buckets[0].avg).toBeCloseTo(72, 1) // (70+72+74)/3 = 72
      expect(buckets[0].first_time).toEqual(new Date('2024-01-15T10:00:00Z'))
      expect(buckets[0].last_time).toEqual(new Date('2024-01-15T10:10:00Z'))

      // Second bucket: 10:15-10:30
      expect(buckets[1].bucket_start).toEqual(new Date('2024-01-15T10:15:00Z'))
      expect(buckets[1].metric).toBe('heart_rate')
      expect(buckets[1].count).toBe(3)
      expect(buckets[1].min).toBe(80)
      expect(buckets[1].max).toBe(90)
      expect(buckets[1].avg).toBeCloseTo(85, 1) // (80+85+90)/3 = 85
      expect(buckets[1].first_time).toEqual(new Date('2024-01-15T10:15:00Z'))
      expect(buckets[1].last_time).toEqual(new Date('2024-01-15T10:25:00Z'))
    })

    test('returns buckets for multiple metrics', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        // Heart rate data
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:05:00Z'), value: 75 },
        // HRV data
        { metric: 'hrv_rmssd', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 45 },
        { metric: 'hrv_rmssd', source: 'health_connect', time: new Date('2024-01-15T10:05:00Z'), value: 50 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate', 'hrv_rmssd'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:15:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(2) // One bucket per metric

      const hrBucket = buckets.find((b) => b.metric === 'heart_rate')
      const hrvBucket = buckets.find((b) => b.metric === 'hrv_rmssd')

      expect(hrBucket).toBeDefined()
      expect(hrBucket!.count).toBe(2)
      expect(hrBucket!.avg).toBeCloseTo(73.5, 1)

      expect(hrvBucket).toBeDefined()
      expect(hrvBucket!.count).toBe(2)
      expect(hrvBucket!.avg).toBeCloseTo(47.5, 1)
    })

    test('returns empty array when no data in range', async () => {
      const user = getTestUser()

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T11:00:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(0)
    })

    test('returns empty array for empty metrics array', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        [],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T11:00:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(0)
    })

    test('handles 5-minute bucket size', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:02:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:05:00Z'), value: 80 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:07:00Z'), value: 82 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:10:00Z'),
        '5 minutes',
      )

      expect(buckets).toHaveLength(2)
      expect(buckets[0].bucket_start).toEqual(new Date('2024-01-15T10:00:00Z'))
      expect(buckets[0].count).toBe(2)
      expect(buckets[1].bucket_start).toEqual(new Date('2024-01-15T10:05:00Z'))
      expect(buckets[1].count).toBe(2)
    })

    test('handles 1-hour bucket size', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:30:00Z'), value: 75 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T11:00:00Z'), value: 80 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T11:30:00Z'), value: 85 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T12:00:00Z'),
        '60 minutes',
      )

      expect(buckets).toHaveLength(2)
      expect(buckets[0].bucket_start).toEqual(new Date('2024-01-15T10:00:00Z'))
      expect(buckets[0].count).toBe(2)
      expect(buckets[0].avg).toBeCloseTo(72.5, 1)
      expect(buckets[1].bucket_start).toEqual(new Date('2024-01-15T11:00:00Z'))
      expect(buckets[1].count).toBe(2)
      expect(buckets[1].avg).toBeCloseTo(82.5, 1)
    })

    test('handles 1-day bucket size', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        // Day 1
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T20:00:00Z'), value: 80 },
        // Day 2
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-16T10:00:00Z'), value: 75 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-16T20:00:00Z'), value: 85 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-17T00:00:00Z'),
        '1 day',
      )

      expect(buckets).toHaveLength(2)
      expect(buckets[0].bucket_start).toEqual(new Date('2024-01-15T00:00:00Z'))
      expect(buckets[0].count).toBe(2)
      expect(buckets[0].avg).toBeCloseTo(75, 1)
      expect(buckets[1].bucket_start).toEqual(new Date('2024-01-16T00:00:00Z'))
      expect(buckets[1].count).toBe(2)
      expect(buckets[1].avg).toBeCloseTo(80, 1)
    })

    test('only returns buckets with data (no empty buckets)', async () => {
      const user = getTestUser()

      // Only data in first and third 15-minute buckets
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        // Gap: 10:15-10:30 has no data
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:30:00Z'), value: 80 },
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:45:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(2)
      expect(buckets[0].bucket_start).toEqual(new Date('2024-01-15T10:00:00Z'))
      expect(buckets[1].bucket_start).toEqual(new Date('2024-01-15T10:30:00Z'))
    })

    test('excludes data outside the time range', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T09:59:00Z'), value: 60 }, // Before range
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:00:00Z'), value: 70 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:14:00Z'), value: 75 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:15:00Z'), value: 80 }, // At end boundary (excluded)
      ])

      const buckets = await getTimeSeriesBucketed(
        user,
        ['heart_rate'],
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:15:00Z'),
        '15 minutes',
      )

      expect(buckets).toHaveLength(1)
      expect(buckets[0].count).toBe(2) // Only 70 and 75, not 60 (before) or 80 (at/after end)
      expect(buckets[0].min).toBe(70)
      expect(buckets[0].max).toBe(75)
    })
  })

  describe('deleteTimeSeriesPoints', () => {
    test('soft-deletes the source’s points at each metric and time, and only those', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(`2024-01-15T${iso}Z`)
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'apple_health', time: at('08:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'apple_health', time: at('08:01:00'), value: 61 },
        { metric: 'heart_rate', source: 'garmin', time: at('08:00:00'), value: 62 },
        { metric: 'weight', source: 'apple_health', time: at('08:00:00'), value: 75 },
        { metric: 'weight', source: 'apple_health', time: at('09:00:00'), value: 76 },
      ])

      expect(
        await deleteTimeSeriesPoints(user, 'apple_health', [
          { metric: 'heart_rate', time: at('08:00:00') },
          { metric: 'weight', time: at('09:00:00') },
          { metric: 'spo2', time: at('08:00:00') },
        ]),
      ).toBe(2)
      expect(
        await deleteTimeSeriesPoints(user, 'apple_health', [{ metric: 'heart_rate', time: at('08:00:00') }]),
      ).toBe(0)
      expect(await deleteTimeSeriesPoints(user, 'apple_health', [])).toBe(0)

      const rows = await query(
        user,
        `SELECT metric, source, time, deleted_at IS NOT NULL AS deleted FROM time_series ORDER BY metric, source, time`,
      )
      expect(rows.rows.map((r) => [r.metric, r.source, (r.time as Date).toISOString(), r.deleted])).toEqual([
        ['heart_rate', 'apple_health', '2024-01-15T08:00:00.000Z', true],
        ['heart_rate', 'apple_health', '2024-01-15T08:01:00.000Z', false],
        ['heart_rate', 'garmin', '2024-01-15T08:00:00.000Z', false],
        ['weight', 'apple_health', '2024-01-15T08:00:00.000Z', false],
        ['weight', 'apple_health', '2024-01-15T09:00:00.000Z', true],
      ])
    })
  })

  describe('deleteTimeSeriesPoint', () => {
    test('soft-deletes a measurement and returns true', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
      ])

      const result = await deleteTimeSeriesPoint(user, 'weight', new Date('2024-01-15T08:00:00Z'), 'aurboda')

      expect(result).toBe(true)

      const data = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(data).toHaveLength(0)
    })

    test('soft-deletes external source data', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'health_connect', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
      ])

      const result = await deleteTimeSeriesPoint(
        user,
        'weight',
        new Date('2024-01-15T08:00:00Z'),
        'health_connect',
      )

      expect(result).toBe(true)

      const data = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(data).toHaveLength(0)
    })

    test('returns false when no matching measurement found', async () => {
      const user = getTestUser()

      const result = await deleteTimeSeriesPoint(user, 'weight', new Date('2024-01-15T08:00:00Z'), 'manual')

      expect(result).toBe(false)
    })

    test('sync does not resurrect a soft-deleted point', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
      ])

      // Soft delete it
      await deleteTimeSeriesPoint(user, 'heart_rate', new Date('2024-01-15T10:00:00Z'), 'oura')

      // Re-insert the same point (simulating a sync)
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
      ])

      // Should still be invisible
      const data = await getTimeSeries(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(data).toHaveLength(0)
    })

    test('does not affect other sources for the same metric and time', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T10:00:00Z'), value: 74 },
      ])

      await deleteTimeSeriesPoint(user, 'heart_rate', new Date('2024-01-15T10:00:00Z'), 'oura')

      const data = await getTimeSeriesWithSource(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(data).toHaveLength(1)
      expect(data[0].source).toBe('garmin')
    })
  })

  describe('replaceTimeSeriesInWindow', () => {
    test("replaces the source's samples of the points' metrics in the window, keeping tombstones", async () => {
      const user = getTestUser()
      const t = (minute: number) => new Date(Date.UTC(2024, 0, 15, 10, minute))
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: t(0), value: 60 },
        { metric: 'heart_rate', source: 'garmin', time: t(5), value: 65 },
        { metric: 'heart_rate', source: 'garmin', time: t(10), value: 70 },
        { metric: 'heart_rate', source: 'garmin', time: t(30), value: 90 },
        { metric: 'heart_rate', source: 'oura', time: t(6), value: 66 },
        { metric: 'stress_level', source: 'garmin', time: t(5), value: 30 },
      ])
      await deleteTimeSeriesPoint(user, 'heart_rate', t(10), 'garmin')

      const deleted = await replaceTimeSeriesInWindow(
        user,
        'garmin',
        [
          { metric: 'heart_rate', source: 'garmin', time: t(2), value: 120 },
          { metric: 'heart_rate', source: 'garmin', time: t(10), value: 130 },
        ],
        t(0),
        t(20),
      )

      expect(deleted).toBe(2)
      const hr = await getTimeSeriesWithSource(user, 'heart_rate', t(0), t(59))
      expect(hr.map((p) => [p.time.getUTCMinutes(), p.value, p.source])).toEqual([
        [2, 120, 'garmin'],
        [6, 66, 'oura'],
        [30, 90, 'garmin'],
      ])
      expect((await getTimeSeries(user, 'stress_level', t(0), t(59))).map(([, v]) => v)).toEqual([30])
    })
  })

  describe('reconcileTimeSeries', () => {
    const t = (day: number) => new Date(Date.UTC(2024, 0, day, 11))
    const rows = async (user: string) =>
      (
        await query<{
          deleted: boolean
          metric: string
          source: string
          time: Date
          updated_at: Date
          value: number
        }>(
          user,
          `SELECT time, metric, source, value, updated_at, deleted_at IS NOT NULL AS deleted
             FROM time_series ORDER BY metric, source, time`,
        )
      ).rows

    test('removes rows not among the points, writes new and changed ones and leaves the rest', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'strength_score', source: 'aurboda', time: t(1), value: 50 },
        { metric: 'strength_score', source: 'aurboda', time: t(2), value: 55 },
        { metric: 'strength_score', source: 'aurboda', time: t(3), value: 60 },
        { metric: 'strength_score_chest', source: 'aurboda', time: t(1), value: 40 },
        { metric: 'strength_score', source: 'manual', time: t(1), value: 99 },
        { metric: 'training_impulse', source: 'aurboda', time: t(1), value: 7 },
      ])
      await query(user, `UPDATE time_series SET updated_at = '2020-01-01T00:00:00Z'`)

      const result = await reconcileTimeSeries(
        user,
        'aurboda',
        ['strength_score', 'strength_score_chest'],
        [
          { metric: 'strength_score', source: 'aurboda', time: t(1), unit: 'points', value: 50 },
          { metric: 'strength_score', source: 'aurboda', time: t(2), unit: 'points', value: 56 },
          { metric: 'strength_score', source: 'aurboda', time: t(4), unit: 'points', value: 62 },
        ],
      )

      expect(result).toEqual({ removed: 2, written: 2 })
      const after = await rows(user)
      expect(after.map((r) => [r.metric, r.source, new Date(r.time).getUTCDate(), r.value])).toEqual([
        ['strength_score', 'aurboda', 1, 50],
        ['strength_score', 'aurboda', 2, 56],
        ['strength_score', 'aurboda', 4, 62],
        ['strength_score', 'manual', 1, 99],
        ['training_impulse', 'aurboda', 1, 7],
      ])
      const unchanged = after.find((r) => r.source === 'aurboda' && new Date(r.time).getUTCDate() === 1)
      expect(new Date(unchanged?.updated_at as Date).toISOString()).toBe('2020-01-01T00:00:00.000Z')
    })

    test('replaces a soft-deleted row and removes everything for no points', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'strength_score', source: 'aurboda', time: t(1), value: 50 },
        { metric: 'strength_score_back', source: 'aurboda', time: t(1), value: 30 },
      ])
      await deleteTimeSeriesPoint(user, 'strength_score', t(1), 'aurboda')

      expect(
        await reconcileTimeSeries(
          user,
          'aurboda',
          ['strength_score', 'strength_score_back'],
          [{ metric: 'strength_score', source: 'aurboda', time: t(1), value: 50 }],
        ),
      ).toEqual({ removed: 2, written: 1 })
      expect((await rows(user)).map((r) => [r.metric, r.value, r.deleted])).toEqual([
        ['strength_score', 50, false],
      ])

      expect(
        await reconcileTimeSeries(user, 'aurboda', ['strength_score', 'strength_score_back'], []),
      ).toEqual({
        removed: 1,
        written: 0,
      })
      expect(await rows(user)).toEqual([])
    })

    test('with a range, leaves the rows outside it alone', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate_recovery', source: 'workout_heart_rate', time: t(1), unit: 'bpm', value: 20 },
        { metric: 'heart_rate_recovery', source: 'workout_heart_rate', time: t(2), unit: 'bpm', value: 25 },
        { metric: 'heart_rate_recovery', source: 'workout_heart_rate', time: t(3), unit: 'bpm', value: 30 },
        { metric: 'heart_rate_recovery', source: 'workout_heart_rate', time: t(5), unit: 'bpm', value: 35 },
        { metric: 'heart_rate_recovery', source: 'aurboda', time: t(3), unit: 'bpm', value: 33 },
      ])

      expect(
        await reconcileTimeSeries(
          user,
          'workout_heart_rate',
          ['heart_rate_recovery'],
          [
            {
              metric: 'heart_rate_recovery',
              source: 'workout_heart_rate',
              time: t(4),
              unit: 'bpm',
              value: 40,
            },
          ],
          { range: { end: t(5), start: t(2) } },
        ),
      ).toEqual({ removed: 2, written: 1 })
      expect((await rows(user)).map((r) => [r.source, new Date(r.time).getUTCDate(), r.value])).toEqual([
        ['aurboda', 3, 33],
        ['workout_heart_rate', 1, 20],
        ['workout_heart_rate', 4, 40],
        ['workout_heart_rate', 5, 35],
      ])
    })

    test('with keep_deleted, a deleted row that is wanted stays deleted and one that is not is removed', async () => {
      const user = getTestUser()
      const point = (day: number, value: number) => ({
        metric: 'heart_rate_recovery',
        source: 'workout_heart_rate' as const,
        time: t(day),
        unit: 'bpm',
        value,
      })
      await insertTimeSeries(user, [point(1, 20), point(2, 25), point(3, 30)])
      await deleteTimeSeriesPoint(user, 'heart_rate_recovery', t(1), 'workout_heart_rate')
      await deleteTimeSeriesPoint(user, 'heart_rate_recovery', t(2), 'workout_heart_rate')

      expect(
        await reconcileTimeSeries(
          user,
          'workout_heart_rate',
          ['heart_rate_recovery'],
          [point(1, 21), point(3, 30)],
          {
            keep_deleted: true,
          },
        ),
      ).toEqual({ removed: 1, written: 0 })
      expect((await rows(user)).map((r) => [new Date(r.time).getUTCDate(), r.value, r.deleted])).toEqual([
        [1, 20, true],
        [3, 30, false],
      ])

      expect(
        await reconcileTimeSeries(
          user,
          'workout_heart_rate',
          ['heart_rate_recovery'],
          [point(1, 21), point(3, 30)],
        ),
      ).toEqual({ removed: 1, written: 1 })
      expect((await rows(user)).map((r) => [new Date(r.time).getUTCDate(), r.value, r.deleted])).toEqual([
        [1, 21, false],
        [3, 30, false],
      ])
    })
  })

  describe('deleteTimeSeriesBySource', () => {
    test('deletes only data matching source and time range', async () => {
      const user = getTestUser()

      // Use heart_rate (non-cumulative) so getTimeSeriesWithSource returns all sources
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'aurboda', time: new Date('2024-01-15T10:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'aurboda', time: new Date('2024-01-15T11:00:00Z'), value: 75 },
        { metric: 'heart_rate', source: 'aurboda', time: new Date('2024-01-15T12:00:00Z'), value: 68 },
        { metric: 'heart_rate', source: 'health_connect', time: new Date('2024-01-15T10:30:00Z'), value: 80 },
      ])

      // Delete only aurboda source within 10:00–12:00 (exclusive end)
      const count = await deleteTimeSeriesBySource(
        user,
        'heart_rate',
        'aurboda',
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T12:00:00Z'),
      )

      expect(count).toBe(2) // 10:00 and 11:00 deleted, 12:00 outside range (end exclusive)

      const data = await getTimeSeriesWithSource(
        user,
        'heart_rate',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(data).toHaveLength(2)
      // health_connect data preserved
      expect(data.find((d) => d.source === 'health_connect')).toBeDefined()
      // aurboda at 12:00 preserved (outside delete range)
      expect(data.find((d) => d.source === 'aurboda' && d.value === 68)).toBeDefined()
    })

    test('returns 0 when no matching data exists', async () => {
      const user = getTestUser()

      const count = await deleteTimeSeriesBySource(
        user,
        'heart_rate',
        'aurboda',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(count).toBe(0)
    })

    test('subsequent insertTimeSeries on the same (time, metric, source) is visible (no tombstone)', async () => {
      // Regression: deleteTimeSeriesBySource used to soft-delete (set
      // deleted_at = NOW()). The ON CONFLICT clause in insertTimeSeries has
      // `WHERE deleted_at IS NULL`, so re-inserting the same key was
      // silently skipped and the row stayed invisible. This broke the
      // calorie recompute's wipe-and-rewrite pattern. Hard-delete now.
      const user = getTestUser()
      const t = new Date('2024-02-01T10:00:00Z')

      // 1. Initial insert (e.g. previous recompute pass)
      await insertTimeSeries(user, [{ metric: 'heart_rate', source: 'aurboda', time: t, value: 70 }])

      // 2. Wipe via deleteTimeSeriesBySource
      const deleted = await deleteTimeSeriesBySource(
        user,
        'heart_rate',
        'aurboda',
        new Date('2024-02-01T09:00:00Z'),
        new Date('2024-02-01T11:00:00Z'),
      )
      expect(deleted).toBe(1)

      // 3. Re-insert with a new value
      await insertTimeSeries(user, [{ metric: 'heart_rate', source: 'aurboda', time: t, value: 99 }])

      // 4. The new value must be visible
      const rows = await getTimeSeriesWithSource(
        user,
        'heart_rate',
        new Date('2024-02-01T09:00:00Z'),
        new Date('2024-02-01T11:00:00Z'),
      )
      expect(rows).toHaveLength(1)
      expect(rows[0].value).toBe(99)
    })
  })

  describe('deleteTimeSeriesMetric', () => {
    test('deletes all user-created measurements for a metric and returns count', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-16T08:00:00Z'), value: 75.3 },
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-17T08:00:00Z'), value: 75.1 },
      ])

      const deleted = await deleteTimeSeriesMetric(user, 'weight')

      expect(deleted).toHaveLength(3)
      expect(deleted.map(({ time }) => time.toISOString()).sort()).toEqual([
        '2024-01-15T08:00:00.000Z',
        '2024-01-16T08:00:00.000Z',
        '2024-01-17T08:00:00.000Z',
      ])

      const data = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-17T23:59:59Z'),
      )
      expect(data).toHaveLength(0)
    })

    test('only deletes user-created (manual/aurboda) source, preserves external', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'manual', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
        { metric: 'weight', source: 'health_connect', time: new Date('2024-01-15T09:00:00Z'), value: 75.4 },
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-16T08:00:00Z'), value: 75.3 },
      ])

      const deleted = await deleteTimeSeriesMetric(user, 'weight')

      expect(deleted.map(({ source }) => source).sort()).toEqual(['aurboda', 'manual'])

      const data = await getTimeSeries(
        user,
        'weight',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T23:59:59Z'),
      )
      expect(data).toHaveLength(1)
      expect(data[0][1]).toBe(75.4) // health_connect data preserved
    })

    test('returns 0 when no user-created data exists', async () => {
      const user = getTestUser()

      expect(await deleteTimeSeriesMetric(user, 'weight')).toEqual([])
    })
  })

  describe('getTimeBucketStarts', () => {
    const times = ['2026-03-30T22:30:00Z', '2026-03-28T23:30:00Z', '2026-03-28T23:30:00Z'].map(
      (iso) => new Date(iso),
    )
    const startsOf = async (bucketSize: string, tz?: string) =>
      (await getTimeBucketStarts(getTestUser(), times, bucketSize, tz)).map((start) => start.toISOString())

    test('gives each time its local bucket, in the order of the times', async () => {
      const sunday = '2026-03-28T23:00:00.000Z'
      expect(await startsOf('1d', 'Europe/Stockholm')).toEqual(['2026-03-30T22:00:00.000Z', sunday, sunday])
      const monday = '2026-03-22T23:00:00.000Z'
      expect(await startsOf('1w', 'Europe/Stockholm')).toEqual(['2026-03-29T22:00:00.000Z', monday, monday])
    })

    test('bins minutes, defaults to UTC and takes no times', async () => {
      expect((await startsOf('15m'))[0]).toBe('2026-03-30T22:30:00.000Z')
      expect((await startsOf('1d'))[0]).toBe('2026-03-30T00:00:00.000Z')
      expect(await getTimeBucketStarts(getTestUser(), [], '1d')).toEqual([])
    })
  })

  describe('getMetricMeansForWindows', () => {
    test('averages each window and leaves an empty one undefined', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T10:00:00Z'), value: 120 },
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T10:01:00Z'), value: 140 },
        { metric: 'heart_rate', source: 'garmin', time: new Date('2024-01-15T12:00:00Z'), value: 100 },
        { metric: 'speed', source: 'garmin', time: new Date('2024-01-15T10:00:30Z'), value: 3 },
      ])

      const means = await getMetricMeansForWindows(user, 'heart_rate', [
        { end: new Date('2024-01-15T10:30:00Z'), start: new Date('2024-01-15T10:00:00Z') },
        { end: new Date('2024-01-15T11:30:00Z'), start: new Date('2024-01-15T11:00:00Z') },
        { end: new Date('2024-01-15T12:30:00Z'), start: new Date('2024-01-15T11:30:00Z') },
      ])

      expect(means).toEqual([130, undefined, 100])
      expect(await getMetricMeansForWindows(user, 'heart_rate', [])).toEqual([])
    })
  })

  describe('getDistinctMetrics', () => {
    test('returns distinct metric names within time range', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T06:00:00Z'), value: 72 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2024-01-15T07:00:00Z'), value: 75 },
        { metric: 'steps', source: 'health_connect', time: new Date('2024-01-15T06:00:00Z'), value: 100 },
        { metric: 'weight', source: 'manual', time: new Date('2024-01-15T08:00:00Z'), value: 80 },
        { metric: 'weight', source: 'manual', time: new Date('2024-01-20T08:00:00Z'), value: 80.5 },
      ])

      const metrics = await getDistinctMetrics(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
      )

      expect(metrics).toEqual(['heart_rate', 'steps', 'weight'])
    })

    test('returns empty array when no data in range', async () => {
      const user = getTestUser()

      const metrics = await getDistinctMetrics(
        user,
        new Date('2024-06-01T00:00:00Z'),
        new Date('2024-06-02T00:00:00Z'),
      )

      expect(metrics).toEqual([])
    })
  })

  describe('getDailySampleCounts', () => {
    test('counts live points and covered quarter hours per metric and UTC day across sources', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'body_battery', source: 'garmin', time: new Date('2024-01-15T06:00:00Z'), value: 50 },
        { metric: 'body_battery', source: 'garmin', time: new Date('2024-01-15T06:03:00Z'), value: 51 },
        { metric: 'body_battery', source: 'oura', time: new Date('2024-01-15T06:03:00Z'), value: 52 },
        { metric: 'body_battery', source: 'garmin', time: new Date('2024-01-15T06:15:00Z'), value: 53 },
        { metric: 'body_battery', source: 'garmin', time: new Date('2024-01-16T23:59:00Z'), value: 40 },
        { metric: 'stress_level', source: 'garmin', time: new Date('2024-01-16T10:00:00Z'), value: 30 },
        { metric: 'stress_level', source: 'garmin', time: new Date('2024-01-16T10:03:00Z'), value: 31 },
        { metric: 'stress_level', source: 'garmin', time: new Date('2024-01-20T10:00:00Z'), value: 31 },
      ])
      await deleteTimeSeriesPoint(user, 'stress_level', new Date('2024-01-16T10:03:00Z'), 'garmin')

      const counts = await getDailySampleCounts(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-17T00:00:00Z'),
      )

      expect(counts.toSorted((a, b) => `${a.metric}${a.day}`.localeCompare(`${b.metric}${b.day}`))).toEqual([
        { count: 4, day: '2024-01-15', metric: 'body_battery', quarter_hours: 2 },
        { count: 1, day: '2024-01-16', metric: 'body_battery', quarter_hours: 1 },
        { count: 1, day: '2024-01-16', metric: 'stress_level', quarter_hours: 1 },
      ])
    })
  })

  describe('getTimeSeriesEntriesMultiMetric', () => {
    test('returns entries with unit and source for multiple metrics in range', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-15T07:00:00Z'), value: 102.3 },
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-16T07:00:00Z'), value: 102.0 },
        {
          metric: 'body_temperature',
          source: 'aurboda',
          time: new Date('2024-01-15T08:00:00Z'),
          value: 36.6,
        },
      ])

      const entries = await getTimeSeriesEntriesMultiMetric(
        user,
        ['weight', 'body_temperature'],
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(entries).toHaveLength(2)
      const weight = entries.find((e) => e.metric === 'weight')
      expect(weight).toMatchObject({ source: 'aurboda', unit: 'kg', value: 102.3 })
      const temp = entries.find((e) => e.metric === 'body_temperature')
      expect(temp).toMatchObject({ source: 'aurboda', unit: 'celsius', value: 36.6 })
    })

    test('returns empty when no metrics provided', async () => {
      const entries = await getTimeSeriesEntriesMultiMetric(
        getTestUser(),
        [],
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(entries).toEqual([])
    })

    test('excludes soft-deleted rows', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-15T07:00:00Z'), value: 102 },
      ])
      await deleteTimeSeriesPoint(user, 'weight', new Date('2024-01-15T07:00:00Z'), 'aurboda')

      const entries = await getTimeSeriesEntriesMultiMetric(
        user,
        ['weight'],
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(entries).toEqual([])
    })
  })

  describe('getLatestMetricValuesMulti', () => {
    test('returns the most recent entry per metric, regardless of age', async () => {
      const user = getTestUser()

      await insertTimeSeries(user, [
        { metric: 'weight', source: 'aurboda', time: new Date('2023-11-01T07:00:00Z'), value: 105 },
        { metric: 'weight', source: 'aurboda', time: new Date('2024-01-15T07:00:00Z'), value: 102 },
        {
          metric: 'blood_pressure_systolic',
          source: 'aurboda',
          time: new Date('2024-01-10T07:00:00Z'),
          value: 122,
        },
      ])

      const latest = await getLatestMetricValuesMulti(user, [
        'weight',
        'blood_pressure_systolic',
        'body_temperature',
      ])
      expect(latest.get('weight')).toMatchObject({ source: 'aurboda', unit: 'kg', value: 102 })
      expect(latest.get('blood_pressure_systolic')).toMatchObject({ unit: 'mmHg', value: 122 })
      expect(latest.has('body_temperature')).toBe(false)
    })

    test('returns empty map when no metrics provided', async () => {
      const latest = await getLatestMetricValuesMulti(getTestUser(), [])
      expect(latest.size).toBe(0)
    })
  })

  describe('insertTimeSeriesSkippingEqual', () => {
    const t = (iso: string) => new Date(`2024-03-01T${iso}Z`)
    const stored = async () =>
      (
        await query<{ time: Date; value: number; source: string; deleted: boolean }>(
          getTestUser(),
          `SELECT time, value, source, deleted_at IS NOT NULL AS deleted FROM time_series
            WHERE metric = 'heart_rate' ORDER BY time, source`,
        )
      ).rows.map((row) => ({ ...row, time: new Date(row.time).toISOString().slice(11, 19) }))

    test('leaves out a point another source has within a second with an equal value, and writes the rest', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: t('10:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'oura', time: t('10:05:00'), value: 200 },
        { metric: 'heart_rate', source: 'oura', time: t('10:10:00'), value: 70 },
      ])

      const counts = await insertTimeSeriesSkippingEqual(user, [
        { metric: 'heart_rate', source: 'google_fit', time: t('10:00:01'), value: 60.4 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:05:00'), value: 201 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:10:00'), value: 72 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:15:00'), value: 80 },
      ])

      expect(counts).toEqual({ already: 2, written: 2 })
      expect((await stored()).filter((row) => row.source === 'google_fit')).toEqual([
        { deleted: false, source: 'google_fit', time: '10:10:00', value: 72 },
        { deleted: false, source: 'google_fit', time: '10:15:00', value: 80 },
      ])
    })

    test('keeps the first point of its own source at a time, whatever value comes later', async () => {
      const user = getTestUser()
      await insertTimeSeriesSkippingEqual(user, [
        { metric: 'heart_rate', source: 'google_fit', time: t('10:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:01:00'), value: 61 },
      ])

      const counts = await insertTimeSeriesSkippingEqual(user, [
        { metric: 'heart_rate', source: 'google_fit', time: t('10:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:01:00'), value: 65 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:02:00'), value: 70 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:02:00'), value: 90 },
      ])

      expect(counts).toEqual({ already: 2, written: 1 })
      expect((await stored()).map((row) => row.value)).toEqual([60, 61, 70])
    })

    test('ignores points deleted in another source, and does not bring back its own deleted ones', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'oura', time: t('10:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:01:00'), value: 61 },
      ])
      await deleteTimeSeriesPoint(user, 'heart_rate', t('10:00:00'), 'oura')
      await deleteTimeSeriesPoint(user, 'heart_rate', t('10:01:00'), 'google_fit')

      const counts = await insertTimeSeriesSkippingEqual(user, [
        { metric: 'heart_rate', source: 'google_fit', time: t('10:00:00'), value: 60 },
        { metric: 'heart_rate', source: 'google_fit', time: t('10:01:00'), value: 61 },
      ])

      expect(counts).toEqual({ already: 1, written: 1 })
      expect(await stored()).toEqual([
        { deleted: false, source: 'google_fit', time: '10:00:00', value: 60 },
        { deleted: true, source: 'oura', time: '10:00:00', value: 60 },
        { deleted: true, source: 'google_fit', time: '10:01:00', value: 61 },
      ])
    })

    test('compares within the metric only, and writes more points than one batch holds', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'resting_heart_rate', source: 'oura', time: t('10:00:00'), value: 60 },
      ])
      const start = t('00:00:00').getTime()
      const points = Array.from({ length: 5_001 }, (_, i) => ({
        metric: 'heart_rate',
        source: 'google_health' as const,
        time: new Date(start + i * 1000),
        value: 60,
      }))

      expect(await insertTimeSeriesSkippingEqual(user, points)).toEqual({ already: 0, written: 5_001 })
      expect(await insertTimeSeriesSkippingEqual(user, points)).toEqual({ already: 5_001, written: 0 })
    }, 30_000)
  })

  describe('insertTimeSeriesCounted', () => {
    test('writes what is new or changed, also when another source has the same point', async () => {
      const user = getTestUser()
      const time = new Date('2024-03-01T10:00:00Z')
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time, value: 100 },
        { metric: 'steps', source: 'google_health', time: new Date('2024-03-01T10:01:00Z'), value: 5 },
      ])

      const counts = await insertTimeSeriesCounted(user, [
        { metric: 'steps', source: 'google_health', time, value: 100 },
        { metric: 'steps', source: 'google_health', time: new Date('2024-03-01T10:01:00Z'), value: 5 },
        { metric: 'steps', source: 'google_health', time: new Date('2024-03-01T10:02:00Z'), value: 7 },
      ])

      expect(counts).toEqual({ already: 1, written: 2 })
      expect(
        await getTimeSeriesBySource(user, 'steps', 'google_health', time, new Date('2024-03-01T11:00:00Z')),
      ).toHaveLength(3)
    })
  })

  describe('insertTimeSeriesKeepingGreater', () => {
    test('raises a stored point to a greater value only, the greatest of a batch winning', async () => {
      const user = getTestUser()
      const at = (minute: number) => new Date(`2024-03-01T10:0${minute}:00Z`)
      const point = (minute: number, value: number) => ({
        metric: 'steps' as const,
        source: 'apple_health' as const,
        time: at(minute),
        value,
      })
      await insertTimeSeries(user, [point(0, 30), point(1, 50), point(2, 40)])

      const counts = await insertTimeSeriesKeepingGreater(user, [
        point(0, 50),
        point(1, 30),
        point(2, 40),
        point(3, 9),
        point(3, 12),
      ])

      expect(counts).toEqual({ already: 2, written: 2 })
      const stored = await getTimeSeriesBySource(user, 'steps', 'apple_health', at(0), at(5))
      expect(stored.map(([, value]) => Number(value))).toEqual([50, 50, 40, 12])
    })
  })

  describe('findSourcesInWindows and softDeleteTimeSeriesInWindows', () => {
    const day = (date: string) => ({
      end: new Date(`${date}T23:59:59.999Z`),
      start: new Date(`${date}T00:00:00Z`),
    })

    test('tell which sources have live points of a metric in each window, and soft-delete one source there', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'google_fit', time: new Date('2024-03-01T10:00:00Z'), value: 10 },
        { metric: 'steps', source: 'google_fit', time: new Date('2024-03-02T10:00:00Z'), value: 20 },
        {
          metric: 'steps',
          source: 'health_connect_aggregate',
          time: new Date('2024-03-02T00:00:00Z'),
          value: 900,
        },
        { metric: 'distance', source: 'google_fit', time: new Date('2024-03-01T10:00:00Z'), value: 8 },
      ])
      const windows = [
        { metric: 'steps', ...day('2024-03-01') },
        { metric: 'steps', ...day('2024-03-02') },
        { metric: 'steps', ...day('2024-03-03') },
      ]
      const sources = ['google_fit', 'health_connect_aggregate', 'aurboda']

      expect(await findSourcesInWindows(user, windows, sources)).toEqual([
        new Set(['google_fit']),
        new Set(['google_fit', 'health_connect_aggregate']),
        new Set(),
      ])

      expect(await softDeleteTimeSeriesInWindows(user, 'google_fit', [windows[0]])).toBe(1)
      expect(await findSourcesInWindows(user, windows, sources)).toEqual([
        new Set(),
        new Set(['google_fit', 'health_connect_aggregate']),
        new Set(),
      ])
      expect(
        await getTimeSeriesBySource(
          user,
          'distance',
          'google_fit',
          day('2024-03-01').start,
          day('2024-03-01').end,
        ),
      ).toHaveLength(1)
      expect(await findSourcesInWindows(user, [], sources)).toEqual([])
      expect(await softDeleteTimeSeriesInWindows(user, 'google_fit', [])).toBe(0)
    })

    test('soft-deletes all but the points to keep', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(iso)
      await insertTimeSeries(user, [
        { metric: 'floors_climbed', source: 'polar', time: at('2024-04-01T08:00:00Z'), value: 1 },
        { metric: 'floors_climbed', source: 'polar', time: at('2024-04-01T09:00:00Z'), value: 2 },
        { metric: 'floors_climbed', source: 'polar', time: at('2024-04-01T10:00:00Z'), value: 3 },
      ])
      const window = { metric: 'floors_climbed', ...day('2024-04-01') }

      expect(
        await softDeleteTimeSeriesInWindows(
          user,
          'polar',
          [window],
          [
            { metric: 'floors_climbed', time: at('2024-04-01T09:00:00Z') },
            { metric: 'steps', time: at('2024-04-01T10:00:00Z') },
          ],
        ),
      ).toBe(2)
      expect(
        (await getTimeSeriesBySource(user, 'floors_climbed', 'polar', window.start, window.end)).map(
          ([, value]) => Number(value),
        ),
      ).toEqual([2])
    })
  })

  describe('withTimeSeriesImportLock', () => {
    test('runs one holder at a time, and commits what the holder writes', async () => {
      const user = getTestUser()
      const order: string[] = []
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered = () => {}
      const firstEntered = new Promise<void>((resolve) => {
        entered = resolve
      })

      const first = withTimeSeriesImportLock(user, async (tx) => {
        order.push('first in')
        entered()
        await held
        await insertTimeSeries(tx, [
          { metric: 'steps', source: 'google_fit', time: new Date('2024-03-01T10:00:00Z'), value: 1 },
        ])
        order.push('first out')
      })
      await firstEntered
      const second = withTimeSeriesImportLock(user, async () => {
        order.push('second in')
      })
      await new Promise((resolve) => setTimeout(resolve, 200))
      release()
      await Promise.all([first, second])

      expect(order).toEqual(['first in', 'first out', 'second in'])
      expect(
        await getTimeSeriesBySource(
          user,
          'steps',
          'google_fit',
          new Date('2024-03-01T00:00:00Z'),
          new Date('2024-03-02T00:00:00Z'),
        ),
      ).toHaveLength(1)
    })
  })

  describe('energy_source', () => {
    const day = new Date('2024-06-10T00:00:00Z')
    const start = new Date('2024-06-10T00:00:00Z')
    const end = new Date('2024-06-10T23:59:59Z')

    const seedCalories = async (user: string) =>
      insertTimeSeries(user, [
        { metric: 'calories_total', source: 'aurboda', time: new Date('2024-06-10T08:00:00Z'), value: 1.5 },
        { metric: 'calories_total', source: 'aurboda', time: new Date('2024-06-10T08:01:00Z'), value: 2.5 },
        { metric: 'calories_total', source: 'garmin', time: day, value: 2400 },
        { metric: 'calories_total', source: 'health_connect_aggregate', time: day, value: 2300 },
        { metric: 'steps', source: 'health_connect_aggregate', time: day, value: 9000 },
      ])

    test("by default calories are read from Aurboda's minutes only", async () => {
      const user = getTestUser()
      await seedCalories(user)

      expect(await getTimeSeries(user, 'calories_total', start, end)).toEqual([
        [new Date('2024-06-10T08:00:00Z'), 1.5],
        [new Date('2024-06-10T08:01:00Z'), 2.5],
      ])
      const [daily] = await getDailyAggregates(user, ['calories_total'], start, end)
      expect(daily).toMatchObject({ date: '2024-06-10', sum: 4 })
    })

    test("with energy_source garmin calories are Garmin's daily total, and other metrics are unchanged", async () => {
      const user = getTestUser()
      await seedCalories(user)
      await upsertUserSettings(user, { energy_source: 'garmin' })

      expect(await getTimeSeries(user, 'calories_total', start, end)).toEqual([[day, 2400]])
      const daily = await getDailyAggregates(user, ['calories_total', 'steps'], start, end)
      expect(daily.map(({ metric, sum }) => ({ metric, sum }))).toEqual([
        { metric: 'calories_total', sum: 2400 },
        { metric: 'steps', sum: 9000 },
      ])
      const [bucket] = await getTimeSeriesBucketed(user, ['calories_total'], start, end, '1 day')
      expect(bucket.sum).toBe(2400)
      const [stats] = await getTimeSeriesStats(user, ['calories_total'], start, end)
      expect(stats).toMatchObject({ count: 1, max: 2400 })
      expect(await sourceFilterFor(user, 'calories_total')).toEqual(['garmin'])
      expect(await sourceFilterFor(user, 'steps')).not.toContain('garmin')
    })

    test("health_connect reads Health Connect's daily total, and given sources override the choice", async () => {
      const user = getTestUser()
      await seedCalories(user)
      await upsertUserSettings(user, { energy_source: 'health_connect' })

      expect(await getTimeSeries(user, 'calories_total', start, end)).toEqual([[day, 2300]])
      expect(await energySourcesFor(user, ['heart_rate'])).toEqual(['aurboda', 'aurboda_gap_fill'])
      expect(
        await getTimeSeries(user, 'calories_total', start, end, ['aurboda', 'aurboda_gap_fill']),
      ).toHaveLength(2)
    })
  })
})
