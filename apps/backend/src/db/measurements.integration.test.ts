import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query, withUserTransaction } from './connection.ts'
import {
  getMeasurementsPage,
  getMetricEnds,
  getMetricSources,
  getStoredMetricNames,
  insertMeasurement,
  lockMeasurement,
  type MeasurementRow,
} from './measurements.ts'
import { deleteTimeSeriesPoint, getTimeSeriesWithSource, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const at = (time: string) => new Date(`2026-03-01T${time}Z`)
const point = (metric: string, source: DataSource, time: string, value: number) => ({
  metric,
  source,
  time: at(time),
  value,
})
const keys = (rows: MeasurementRow[]) =>
  rows.map((row) => `${row.time.toISOString().slice(11, 16)} ${row.source}`)

describe('measurements', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('getStoredMetricNames', () => {
    test('names every stored metric once', async () => {
      const user = getTestUser()
      expect(await getStoredMetricNames(user)).toEqual([])

      await insertTimeSeries(user, [
        point('weight', 'withings', '08:00', 70),
        point('heart_rate', 'oura', '08:00', 60),
        point('heart_rate', 'garmin', '08:01', 61),
        { ...point('mood', 'aurboda', '08:00', 7), unit: 'score' },
      ])

      expect((await getStoredMetricNames(user)).toSorted()).toEqual(['heart_rate', 'mood', 'weight'])
    })
  })

  describe('getMetricEnds', () => {
    test('answers the latest live point and the first live time, past deleted ones', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        point('weight', 'withings', '06:00', 68),
        point('weight', 'withings', '07:00', 69),
        point('weight', 'withings', '08:00', 70),
        point('weight', 'withings', '09:00', 71),
        point('body_fat', 'withings', '09:00', 20),
      ])
      await deleteTimeSeriesPoint(user, 'weight', at('06:00'), 'withings')
      await deleteTimeSeriesPoint(user, 'weight', at('09:00'), 'withings')
      await deleteTimeSeriesPoint(user, 'body_fat', at('09:00'), 'withings')

      const ends = await getMetricEnds(user, [
        { metric: 'weight', sources: null },
        { metric: 'body_fat', sources: null },
        { metric: 'height', sources: null },
      ])

      expect([...ends.keys()]).toEqual(['weight'])
      expect(ends.get('weight')).toEqual({
        first_time: at('07:00'),
        source: 'withings',
        time: at('08:00'),
        unit: 'kg',
        value: 70,
      })
    })

    test('takes only the sources of a filter, the first by name at one instant', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        point('steps', 'health_connect', '05:00', 5),
        point('steps', 'polar', '06:00', 100),
        point('steps', 'oura', '08:00', 200),
        point('steps', 'aurboda', '08:00', 300),
        point('steps', 'health_connect', '09:00', 9),
        point('distance', 'health_connect', '09:00', 9),
        point('heart_rate', 'oura', '08:00', 60),
        point('heart_rate', 'garmin', '08:00', 61),
      ])

      const ends = await getMetricEnds(user, [
        { metric: 'steps', sources: ['polar', 'oura', 'aurboda'] },
        { metric: 'distance', sources: ['polar', 'oura', 'aurboda'] },
        { metric: 'heart_rate', sources: null },
      ])

      expect(ends.get('steps')).toMatchObject({
        first_time: at('06:00'),
        source: 'aurboda',
        time: at('08:00'),
        value: 300,
      })
      expect(ends.has('distance')).toBe(false)
      expect(ends.get('heart_rate')).toMatchObject({ source: 'garmin', value: 61 })
    })

    test('asks nothing for no metrics', async () => {
      expect((await getMetricEnds(getTestUser(), [])).size).toBe(0)
    })
  })

  describe('getMetricSources', () => {
    test('names each source with a live point of the metric', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        point('heart_rate', 'oura', '08:00', 60),
        point('heart_rate', 'oura', '08:01', 61),
        point('heart_rate', 'garmin', '08:00', 62),
        point('heart_rate', 'polar', '08:00', 63),
        point('weight', 'withings', '08:00', 70),
      ])
      await deleteTimeSeriesPoint(user, 'heart_rate', at('08:00'), 'polar')

      expect(await getMetricSources(user, 'heart_rate')).toEqual(['garmin', 'oura'])
      expect(await getMetricSources(user, 'height')).toEqual([])
    })
  })

  describe('getMeasurementsPage', () => {
    const seed = async (user: string) => {
      await insertTimeSeries(user, [
        point('heart_rate', 'oura', '08:00', 60),
        point('heart_rate', 'garmin', '08:00', 61),
        point('heart_rate', 'polar', '08:00', 62),
        point('heart_rate', 'oura', '09:00', 63),
        point('heart_rate', 'oura', '10:00', 64),
        point('heart_rate', 'garmin', '07:00', 65),
        point('weight', 'withings', '08:00', 70),
      ])
      await deleteTimeSeriesPoint(user, 'heart_rate', at('10:00'), 'oura')
    }

    const allPages = async (user: string, limit: number, sources: string[] | null) => {
      const pages: MeasurementRow[][] = []
      let cursor: MeasurementRow | undefined
      do {
        const rows: MeasurementRow[] = await getMeasurementsPage(user, 'heart_rate', {
          cursor,
          limit,
          sources,
        })
        if (rows.length > 0) pages.push(rows)
        cursor = rows.length === limit ? rows.at(-1) : undefined
      } while (cursor)
      return pages
    }

    test.each([1, 2, 3, 10])('pages of %i hold every live point once, newest first', async (limit) => {
      const user = getTestUser()
      await seed(user)

      const pages = await allPages(user, limit, null)

      expect(keys(pages.flat())).toEqual([
        '09:00 oura',
        '08:00 garmin',
        '08:00 oura',
        '08:00 polar',
        '07:00 garmin',
      ])
    })

    test.each([1, 2, 10])('pages of %i hold only the sources asked for', async (limit) => {
      const user = getTestUser()
      await seed(user)

      const pages = await allPages(user, limit, ['polar', 'garmin'])

      expect(keys(pages.flat())).toEqual(['08:00 garmin', '08:00 polar', '07:00 garmin'])
    })

    test('starts at a time, that instant included', async () => {
      const user = getTestUser()
      await seed(user)

      const rows = await getMeasurementsPage(user, 'heart_rate', {
        limit: 10,
        sources: null,
        until: at('08:00'),
      })

      expect(keys(rows)).toEqual(['08:00 garmin', '08:00 oura', '08:00 polar', '07:00 garmin'])
      expect(await getMeasurementsPage(user, 'heart_rate', { limit: 10, sources: [] })).toEqual([])
    })

    test('keeps points apart that share a millisecond', async () => {
      const user = getTestUser()
      await query(
        user,
        `INSERT INTO time_series (time, metric, value, unit, source)
         SELECT '2026-03-01T08:00:00Z'::timestamptz + n * interval '1 microsecond', 'heart_rate', n, 'bpm', 'oura'
           FROM generate_series(1, 5) AS n`,
      )

      const pages = await allPages(user, 2, null)

      expect(pages.flat().map((row) => row.value)).toEqual([5, 4, 3, 2, 1])
    })
  })

  describe('lockMeasurement', () => {
    test('answers a live point only', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [point('weight', 'withings', '08:00', 70)])
      const lock = () =>
        withUserTransaction(user, (tx) => lockMeasurement(tx, 'weight', at('08:00'), 'withings'))

      expect(await lock()).toEqual({ unit: 'kg', value: 70 })
      await deleteTimeSeriesPoint(user, 'weight', at('08:00'), 'withings')
      expect(await lock()).toBeUndefined()
    })
  })

  describe('insertMeasurement', () => {
    test('stores at a free time and over a deleted point, never over a live one', async () => {
      const user = getTestUser()
      const insert = (value: number, unit = 'kg') =>
        withUserTransaction(user, (tx) =>
          insertMeasurement(tx, { metric: 'weight', source: 'aurboda', time: at('08:00'), unit, value }),
        )
      const row = async () => (await query(user, 'SELECT value, unit, deleted_at FROM time_series')).rows

      expect(await insert(70)).toBe(true)
      expect(await insert(71)).toBe(false)
      expect(await row()).toEqual([{ deleted_at: null, unit: 'kg', value: 70 }])

      await deleteTimeSeriesPoint(user, 'weight', at('08:00'), 'aurboda')
      expect(await insert(72, 'lb')).toBe(true)
      expect(await row()).toEqual([{ deleted_at: null, unit: 'lb', value: 72 }])
    })
  })

  describe('insertTimeSeries with revive_deleted', () => {
    const live = (user: string) =>
      getTimeSeriesWithSource(user, 'weight', new Date('2026-03-01'), new Date('2026-03-02'))

    test('brings a deleted point back with the new value and unit, and moves updated_at', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [point('weight', 'aurboda', '08:00', 70)])
      await deleteTimeSeriesPoint(user, 'weight', at('08:00'), 'aurboda')
      await query(user, `UPDATE time_series SET updated_at = '2020-01-01'`)

      await insertTimeSeries(user, [{ ...point('weight', 'aurboda', '08:00', 70), unit: 'lb' }], {
        revive_deleted: true,
      })

      expect(await live(user)).toEqual([{ source: 'aurboda', time: at('08:00'), value: 70 }])
      const { rows } = await query(user, 'SELECT unit, updated_at FROM time_series')
      expect(rows).toEqual([{ unit: 'lb', updated_at: expect.any(Date) }])
      expect(rows[0]!.updated_at.getTime()).toBeGreaterThan(new Date('2026-01-01').getTime())
    })

    test('writes over a live point as without it', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [point('weight', 'aurboda', '08:00', 70)])
      await insertTimeSeries(user, [point('weight', 'aurboda', '08:00', 71)], { revive_deleted: true })
      expect(await live(user)).toEqual([{ source: 'aurboda', time: at('08:00'), value: 71 }])
    })

    test('a write without it leaves a deleted point alone', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [point('weight', 'aurboda', '08:00', 70)])
      await deleteTimeSeriesPoint(user, 'weight', at('08:00'), 'aurboda')
      await insertTimeSeries(user, [point('weight', 'aurboda', '08:00', 71)])
      expect(await live(user)).toEqual([])
    })
  })
})
