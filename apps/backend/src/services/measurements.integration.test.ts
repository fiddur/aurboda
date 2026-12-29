import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  deleteTimeSeriesPoint,
  getDailyAggregateValue,
  getNotesByEntityIds,
  getTimeSeriesWithSource,
  insertCustomMetricDefinition,
  insertTimeSeries,
  query,
  upsertHealthBridgeStreamSamples,
  upsertUserSettings,
} from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  decodeMeasurementCursor,
  encodeMeasurementCursor,
  INVALID_MEASUREMENT_CURSOR,
  listMeasurements,
  updateMeasurement,
} from './measurements.ts'
import { listMetrics } from './metric-list.ts'
import { addMetric, deleteMetric } from './mutations.ts'
import { addNote } from './notes.ts'

const CONTAINER_TIMEOUT = 120_000

const at = (time: string) => new Date(`2026-03-01T${time}Z`)
const stored = (user: string, metric: string) =>
  getTimeSeriesWithSource(user, metric, new Date('2026-03-01'), new Date('2026-03-02'))
const queued = async (user: string) =>
  (await query(user, 'SELECT entity_id, operation, payload FROM outbound_sync_queue ORDER BY created_at, id'))
    .rows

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

  describe('cursor', () => {
    test('round-trips, and refuses what is not one', () => {
      const cursor = { source: 'a|b', time_us: '1772352000000123' }
      expect(decodeMeasurementCursor(encodeMeasurementCursor(cursor))).toEqual(cursor)
      const encode = (text: string) => Buffer.from(text).toString('base64url')
      for (const raw of [
        '',
        'nope!',
        encode('x|oura'),
        encode('12|'),
        encode('12|a\0b'),
        encode('12'),
        encode(`-${'9'.repeat(18)}|a`),
      ]) {
        expect(decodeMeasurementCursor(raw)).toBeNull()
      }
    })
  })

  describe('listMetrics', () => {
    test('lists what is stored with its latest value, by the sources each metric is read from', async () => {
      const user = getTestUser()
      await insertCustomMetricDefinition(user, { name: 'mood', unit: 'score' })
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time: at('10:00'), value: 12 },
        { metric: 'steps', source: 'health_connect_aggregate', time: at('00:00'), value: 9000 },
        { metric: 'distance', source: 'health_connect', time: at('10:00'), value: 12 },
        { metric: 'old_mood', source: 'aurboda', time: at('10:00'), unit: 'score', value: 4 },
        { metric: 'gone', source: 'aurboda', time: at('10:00'), unit: 'score', value: 4 },
        { metric: 'hrv_rmssd', source: 'oura', time: at('03:00'), value: 40 },
      ])
      await deleteTimeSeriesPoint(user, 'gone', at('10:00'), 'aurboda')

      const { metrics } = await listMetrics(user)
      const entry = (name: string) => metrics.find((m) => m.name === name)

      expect(entry('steps')?.latest).toMatchObject({ source: 'health_connect_aggregate', value: 9000 })
      expect(entry('distance')).not.toHaveProperty('latest')
      expect(entry('old_mood')).toMatchObject({ origin: 'no_definition', unit: 'score' })
      expect(entry('gone')).toBeUndefined()
      expect(entry('mood')).toMatchObject({ group: 'own', origin: 'custom' })
      expect(entry('hrv_sleep')).not.toHaveProperty('latest')
    })

    test('reads calories from the energy source of the settings', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'calories_total', source: 'garmin', time: at('00:00'), value: 2500 },
      ])
      const latest = async () =>
        (await listMetrics(user)).metrics.find((m) => m.name === 'calories_total')?.latest

      expect(await latest()).toBeUndefined()
      await upsertUserSettings(user, { energy_source: 'garmin' })
      expect(await latest()).toMatchObject({ source: 'garmin', value: 2500 })
    })
  })

  describe('listMeasurements', () => {
    const page = async (
      user: string,
      metric: string,
      options: Parameters<typeof listMeasurements>[2] = {},
    ) => {
      const result = await listMeasurements(user, metric, options)
      if (!result.ok) throw new Error(result.error)
      return result.value
    }

    test('pages through every measurement, with the unit and every source', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'withings', time: at('08:00'), value: 70 },
        { metric: 'weight', source: 'aurboda', time: at('08:00'), value: 71 },
        { metric: 'weight', source: 'withings', time: at('09:00'), value: 72 },
      ])

      const first = await page(user, 'weight', { limit: 2 })
      expect(first).toMatchObject({ metric: 'weight', sources: ['aurboda', 'withings'], unit: 'kg' })
      expect(first.measurements.map((m) => m.id)).toEqual([
        '2026-03-01T09:00:00.000Z|weight|withings',
        '2026-03-01T08:00:00.000Z|weight|aurboda',
      ])
      const second = await page(user, 'weight', { cursor: first.next_cursor!, limit: 2 })
      expect(second.measurements).toEqual([
        {
          id: '2026-03-01T08:00:00.000Z|weight|withings',
          source: 'withings',
          time: '2026-03-01T08:00:00.000Z',
          value: 70,
        },
      ])
      expect(second.next_cursor).toBeNull()
    })

    test('filters on source and time, and keeps to the sources the metric is read from', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'steps', source: 'health_connect', time: at('10:00'), value: 12 },
        { metric: 'steps', source: 'health_connect_aggregate', time: at('00:00'), value: 9000 },
        { metric: 'steps', source: 'aurboda', time: at('09:00'), value: 8000 },
      ])

      const all = await page(user, 'steps')
      expect(all.measurements.map((m) => m.value)).toEqual([8000, 9000])
      expect(all.sources).toEqual(['aurboda', 'health_connect_aggregate'])
      const until = await page(user, 'steps', { until: '2026-03-01T08:59:59.999Z' })
      expect(until.measurements.map((m) => m.value)).toEqual([9000])
      const own = await page(user, 'steps', { source: 'aurboda' })
      expect(own.measurements.map((m) => m.value)).toEqual([8000])
      expect(own.sources).toEqual(all.sources)
      expect((await page(user, 'steps', { source: 'health_connect' })).measurements).toEqual([])
    })

    test('answers the stored unit of a metric without a definition, and nothing for an unknown one', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'old_mood', source: 'aurboda', time: at('10:00'), unit: 'score', value: 4 },
      ])
      expect(await page(user, 'old_mood')).toMatchObject({ sources: ['aurboda'], unit: 'score' })
      expect(await page(user, 'nope')).toEqual({
        measurements: [],
        metric: 'nope',
        next_cursor: null,
        sources: [],
        unit: '',
      })
    })

    test('refuses a derived metric and a malformed cursor', async () => {
      const user = getTestUser()
      expect(await listMeasurements(user, 'hrv_sleep', {})).toEqual({
        error:
          '"hrv_sleep" is worked out from "hrv_rmssd" when it is read, so it has no measurements of its own.',
        error_code: 'invalid',
        ok: false,
      })
      expect(await listMeasurements(user, 'weight', { cursor: 'x' })).toEqual({
        error: INVALID_MEASUREMENT_CURSOR,
        error_code: 'invalid',
        ok: false,
      })
    })
  })

  describe('updateMeasurement', () => {
    const seconds = '08:00:42.123'

    test('a new value keeps the exact time', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [{ metric: 'weight', source: 'aurboda', time: at(seconds), value: 70 }])

      const result = await updateMeasurement(
        user,
        'weight',
        { source: 'aurboda', time: at(seconds) },
        { new_value: 71 },
      )

      expect(result).toEqual({
        ok: true,
        value: {
          id: `2026-03-01T${seconds}Z|weight|aurboda`,
          metric: 'weight',
          source: 'aurboda',
          time: `2026-03-01T${seconds}Z`,
          unit: 'kg',
          value: 71,
        },
      })
      expect(await stored(user, 'weight')).toEqual([{ source: 'aurboda', time: at(seconds), value: 71 }])
      expect(await queued(user)).toMatchObject([
        { entity_id: `weight|2026-03-01T${seconds}Z`, operation: 'insert', payload: { value: 71 } },
      ])
    })

    test('a synced value becomes the user’s own, with its notes, and a later sync does not bring it back', async () => {
      const user = getTestUser()
      const synced = { metric: 'weight', source: 'withings' as const, time: at('08:00'), value: 70 }
      await insertTimeSeries(user, [synced])
      const oldId = '2026-03-01T08:00:00.000Z|weight|withings'
      await addNote(user, { content: 'After the run', entity_id: oldId, entity_type: 'metric' })

      const result = await updateMeasurement(user, 'weight', synced, { new_value: 71 })
      await insertTimeSeries(user, [synced])

      const newId = '2026-03-01T08:00:00.000Z|weight|aurboda'
      expect(result).toMatchObject({ ok: true, value: { id: newId } })
      expect(await stored(user, 'weight')).toEqual([{ source: 'aurboda', time: at('08:00'), value: 71 }])
      const notes = await getNotesByEntityIds(user, 'metric', [oldId, newId])
      expect(notes.get(oldId)).toBeUndefined()
      expect(notes.get(newId)?.map((n) => n.content)).toEqual(['After the run'])
    })

    test('a new time moves the value, onto a time where one was deleted too', async () => {
      const user = getTestUser()
      await addMetric(user, { metric: 'weight', time: at('08:00'), value: 70 })
      await addMetric(user, { metric: 'weight', time: at('09:00'), value: 99 })
      await deleteMetric(user, 'weight', at('09:00'), 'aurboda')

      const result = await updateMeasurement(
        user,
        'weight',
        { source: 'aurboda', time: at('08:00') },
        { new_time: '2026-03-01T09:00:00Z' },
      )

      expect(result).toMatchObject({ ok: true, value: { time: '2026-03-01T09:00:00.000Z', value: 70 } })
      expect(await stored(user, 'weight')).toEqual([{ source: 'aurboda', time: at('09:00'), value: 70 }])
      expect(await queued(user)).toMatchObject([
        { entity_id: 'weight|2026-03-01T09:00:00.000Z', operation: 'insert', payload: { value: 70 } },
      ])
    })

    test('refuses a time that is taken and changes nothing', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'weight', source: 'withings', time: at('08:00'), value: 70 },
        { metric: 'weight', source: 'aurboda', time: at('08:00'), value: 71 },
      ])
      const before = await stored(user, 'weight')

      const result = await updateMeasurement(
        user,
        'weight',
        { source: 'withings', time: at('08:00') },
        { new_value: 72 },
      )

      expect(result).toEqual({
        error: 'There is already a value of yours at that time.',
        error_code: 'conflict',
        ok: false,
      })
      expect(await stored(user, 'weight')).toEqual(before)
    })

    test('keeps the unit the value is stored in and checks the range of a custom metric', async () => {
      const user = getTestUser()
      await insertCustomMetricDefinition(user, { max_value: 10, name: 'mood', unit: 'points' })
      await insertTimeSeries(user, [
        { metric: 'mood', source: 'aurboda', time: at('08:00'), unit: 'score', value: 12 },
      ])
      const key = { source: 'aurboda', time: at('08:00') }

      expect(await updateMeasurement(user, 'mood', key, { new_value: 11 })).toMatchObject({
        error: 'Value 11 exceeds maximum 10 for metric "mood".',
        error_code: 'invalid',
      })
      expect(await updateMeasurement(user, 'mood', key, { new_time: '2026-03-01T09:00:00Z' })).toMatchObject({
        ok: true,
        value: { unit: 'score', value: 12 },
      })
    })

    test('forgets the bridge samples of an Apple Health value it replaces', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'heart_rate', source: 'apple_health', time: at('08:00'), value: 60 },
      ])
      await upsertHealthBridgeStreamSamples(user, [
        { external_id: 'hk-1', metric: 'heart_rate', time: at('08:00') },
      ])

      await updateMeasurement(
        user,
        'heart_rate',
        { source: 'apple_health', time: at('08:00') },
        { new_value: 61 },
      )

      expect((await query(user, 'SELECT 1 FROM health_bridge_stream_samples')).rows).toEqual([])
    })

    test.each([
      ['strength_score', 'aurboda', '"strength_score" is calculated by Aurboda and cannot be written.'],
      [
        'hr_zone_2_sec',
        'aurboda',
        '"hr_zone_2_sec" is worked out from "heart_rate" when it is read, so it has no measurements of its own.',
      ],
      ['weight', 'lab_report', 'This value belongs to a lab report: change it there.'],
      ['weight', 'check_in', 'This value belongs to a check-in: change it there.'],
      ['memory_span', 'aurboda_tests', 'This value belongs to a test: change it there.'],
    ])('refuses %s from %s', async (metric, source, error) => {
      const user = getTestUser()
      expect(await updateMeasurement(user, metric, { source, time: at('08:00') }, { new_value: 1 })).toEqual({
        error,
        error_code: 'invalid',
        ok: false,
      })
    })

    test('refuses a value the user’s energy source would hide', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { energy_source: 'garmin' })
      await insertTimeSeries(user, [
        { metric: 'calories_total', source: 'garmin', time: at('00:00'), value: 2500 },
      ])
      expect(
        await updateMeasurement(
          user,
          'calories_total',
          { source: 'garmin', time: at('00:00') },
          { new_value: 2600 },
        ),
      ).toMatchObject({ error: expect.stringContaining('is read from garmin only'), error_code: 'invalid' })
    })

    test('leaves a synced value of a metric counted per day alone, which can be deleted', async () => {
      const user = getTestUser()
      const minutes = ['08:00', '08:01', '08:02'].map((time) => ({
        metric: 'steps',
        source: 'polar' as const,
        time: at(time),
        value: 100,
      }))
      await insertTimeSeries(user, minutes)

      expect(await updateMeasurement(user, 'steps', minutes[0]!, { new_value: 40 })).toEqual({
        error: '"steps" is counted per day, so a synced value cannot be changed. It can be deleted.',
        error_code: 'invalid',
        ok: false,
      })
      expect(await getDailyAggregateValue(user, 'steps', at('12:00'))).toBe(300)

      await deleteMetric(user, 'steps', at('08:00'), 'polar')
      expect(await getDailyAggregateValue(user, 'steps', at('12:00'))).toBe(200)
    })

    test('counts the user’s own daily total where it was moved to, and as it was changed', async () => {
      const user = getTestUser()
      await addMetric(user, { metric: 'steps', time: at('00:00'), value: 12_000 })
      const own = { source: 'aurboda', time: at('00:00') }

      await updateMeasurement(user, 'steps', own, { new_value: 8000 })
      expect(await getDailyAggregateValue(user, 'steps', at('12:00'))).toBe(8000)

      await updateMeasurement(user, 'steps', own, { new_time: '2026-03-02T00:00:00Z' })
      expect(await getDailyAggregateValue(user, 'steps', at('12:00'))).toBeNull()
      expect(await getDailyAggregateValue(user, 'steps', new Date('2026-03-02T12:00:00Z'))).toBe(8000)
    })

    test('refuses a source the metric is not read from', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'calories_total', source: 'garmin', time: at('00:00'), value: 2500 },
      ])
      expect(
        await updateMeasurement(
          user,
          'calories_total',
          { source: 'garmin', time: at('00:00') },
          { new_value: 2600 },
        ),
      ).toMatchObject({ error: '"calories_total" is not read from garmin.', error_code: 'invalid' })
    })

    test('of two edits to one free time, one is refused and keeps its place', async () => {
      const user = getTestUser()
      await addMetric(user, { metric: 'weight', time: at('08:00'), value: 70 })
      await addMetric(user, { metric: 'weight', time: at('09:00'), value: 80 })

      const move = (time: string) =>
        updateMeasurement(
          user,
          'weight',
          { source: 'aurboda', time: at(time) },
          { new_time: '2026-03-01T10:00:00Z' },
        )
      const results = await Promise.all([move('08:00'), move('09:00')])

      expect(results.filter((result) => result.ok)).toHaveLength(1)
      expect(results.find((result) => !result.ok)).toMatchObject({ error_code: 'conflict' })
      expect((await stored(user, 'weight')).map(({ value }) => value).toSorted()).toEqual([70, 80])
    })

    test('refuses an empty change, and a measurement that is not there', async () => {
      const user = getTestUser()
      const key = { source: 'aurboda', time: at('08:00') }
      expect(await updateMeasurement(user, 'weight', key, {})).toMatchObject({ error_code: 'invalid' })
      expect(await updateMeasurement(user, 'weight', key, { new_value: 1 })).toEqual({
        error: 'Measurement not found',
        error_code: 'not_found',
        ok: false,
      })
    })
  })

  describe('addMetric', () => {
    test('stores a value at a time where the user deleted one', async () => {
      const user = getTestUser()
      await addMetric(user, { metric: 'weight', time: at('08:00'), value: 70 })
      await deleteMetric(user, 'weight', at('08:00'), 'aurboda')
      await addMetric(user, { metric: 'weight', time: at('08:00'), value: 71 })
      expect(await stored(user, 'weight')).toEqual([{ source: 'aurboda', time: at('08:00'), value: 71 }])
    })
  })
})
