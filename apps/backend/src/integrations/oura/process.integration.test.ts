import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  getDailyAggregateValue,
  insertActivity,
  insertTimeSeries,
  upsertUserSettings,
} from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { processOuraData } from './process.ts'

const CONTAINER_TIMEOUT = 120_000

const activities = async () =>
  (
    await getTestDbClient().query<{
      source: string
      activity_type: string
      start_time: Date
      superseded_by: string | null
    }>(
      `SELECT source, activity_type, start_time, superseded_by FROM activities
        WHERE deleted_at IS NULL ORDER BY start_time, source`,
    )
  ).rows.map(
    (row) =>
      `${row.source} ${row.activity_type} ${new Date(row.start_time).toISOString()}${row.superseded_by ? ' superseded' : ''}`,
  )

const rawRecords = async () =>
  (
    await getTestDbClient().query<{ record_type: string; external_id: string }>(
      `SELECT record_type, external_id FROM raw_records WHERE source = 'oura' ORDER BY record_type, external_id`,
    )
  ).rows.map((row) => `${row.record_type} ${row.external_id}`)

describe('Oura processing through the database', () => {
  const user = getTestUser()

  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test("Oura's steps fill only the days no other trusted source has, and a replay changes nothing", async () => {
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2025-01-15T00:00:00Z'),
        value: 7000,
      },
    ])
    const days = [
      { day: '2025-01-15', id: 'da-15', score: 70, steps: 9000, timestamp: '2025-01-15T04:00:00+00:00' },
      { day: '2025-01-16', id: 'da-16', score: 75, steps: 11000, timestamp: '2025-01-16T04:00:00+00:00' },
    ]

    await processOuraData(user, 'dailyActivity', days)
    await processOuraData(user, 'dailyActivity', days)

    expect(await getDailyAggregateValue(user, 'steps', new Date('2025-01-15T12:00:00Z'))).toBe(7000)
    expect(await getDailyAggregateValue(user, 'steps', new Date('2025-01-16T12:00:00Z'))).toBe(11000)
    expect(await rawRecords()).toEqual(['daily_activity da-15', 'daily_activity da-16'])
  })

  test('a day-only record lands on its local day, replacing a point once stamped at UTC midnight', async () => {
    await upsertUserSettings(user, { device_timezone: 'America/New_York' })
    await insertTimeSeries(user, [
      { metric: 'stress_high_sec', source: 'oura', time: new Date('2025-01-15T00:00:00Z'), value: 1800 },
    ])
    const stress = { day: '2025-01-15', id: 'st-1', recovery_high: 3600, stress_high: 1800 }

    await processOuraData(user, 'dailyStress', [stress])
    await processOuraData(user, 'dailyStress', [stress])

    const points = await getTestDbClient().query<{ metric: string; time: Date }>(
      `SELECT metric, time FROM time_series WHERE source = 'oura' AND deleted_at IS NULL ORDER BY metric`,
    )
    expect(points.rows.map((row) => `${row.metric} ${new Date(row.time).toISOString()}`)).toEqual([
      'recovery_high_sec 2025-01-15T05:00:00.000Z',
      'stress_high_sec 2025-01-15T05:00:00.000Z',
    ])
  })

  test('a sleep period Oura has deleted takes away the sleep an earlier sync made of it', async () => {
    const period = {
      average_heart_rate: 55,
      average_hrv: 45,
      bedtime_end: '2025-01-16T07:00:00+00:00',
      bedtime_start: '2025-01-15T23:00:00+00:00',
      day: '2025-01-16',
      heart_rate: null,
      hrv: { interval: 300, items: [40, 42], timestamp: '2025-01-15T23:00:00+00:00' },
      id: 'sl-1',
      lowest_heart_rate: 48,
      readiness_score_delta: null,
      sleep_phase_5_min: '1122',
      type: 'long_sleep',
    }

    await processOuraData(user, 'sleep', [period])
    expect(await activities()).toEqual(['oura sleep 2025-01-15T23:00:00.000Z'])

    await processOuraData(user, 'sleep', [{ ...period, type: 'deleted' }])
    expect(await activities()).toEqual([])

    await processOuraData(user, 'sleep', [period])
    expect(await activities()).toEqual([])
    expect(await rawRecords()).toEqual(['sleep sl-1'])
  })

  test('an Oura workout that Garmin also has merges with it, so it shows once', async () => {
    await insertActivity(user, {
      activity_type: 'running',
      end_time: new Date('2025-01-15T17:00:30Z'),
      external_id: 'garmin-activity-1',
      source: 'garmin',
      start_time: new Date('2025-01-15T16:00:20Z'),
    })

    await processOuraData(user, 'workouts', [
      {
        activity: 'running',
        calories: 600,
        day: '2025-01-15',
        distance: 10000,
        end_datetime: '2025-01-15T17:00:00+00:00',
        id: 'wo-1',
        intensity: 'hard',
        label: null,
        source: 'autodetected',
        start_datetime: '2025-01-15T16:00:00+00:00',
      },
    ])

    const rows = await activities()
    expect(rows).toHaveLength(2)
    expect(rows.filter((row) => !row.endsWith(' superseded'))).toHaveLength(1)
    expect(await rawRecords()).toEqual(['workout wo-1'])
  })
})
