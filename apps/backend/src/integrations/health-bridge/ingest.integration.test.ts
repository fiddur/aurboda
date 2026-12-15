import type { HealthBridgeBatch } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  getDailyAggregateValue,
  getUserSettings,
  insertActivity,
  insertCustomMetricDefinition,
} from '../../db/index.ts'
import { hashInstallationId } from '../../services/health-bridge-pairing.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { createHealthBridgeIngestDeps } from './ingest-deps.ts'
import { type HealthBridgeIngestDevice, ingestHealthBridgeBatch } from './ingest.ts'
import {
  batch,
  dailyEnergy,
  dailyMinutes,
  dailySteps,
  PHONE,
  sample,
  sleepSession,
  SYNTHETIC_INSTALLATION,
  workout,
} from './test-fixtures.ts'

const CONTAINER_TIMEOUT = 120_000

const epochs: number[] = []
const calories: { start: Date; end: Date }[] = []
const deps = {
  ...createHealthBridgeIngestDeps({
    centralDb: {
      setHealthBridgeSleepResetEpoch: async (_id: string, epoch: number) => {
        epochs.push(epoch)
      },
    },
    enqueueCalorieComputation: async (_user: string, start: Date, end: Date) => {
      calories.push({ end, start })
    },
  }),
  log: () => {},
}

const OTHER_INSTALLATION = '00000000-0000-4000-8000-000000000002'

const device = (
  sleep_reset_epoch: number | null = null,
  id = 'device-1',
  installation = SYNTHETIC_INSTALLATION,
): HealthBridgeIngestDevice => ({
  id,
  installation_hash: hashInstallationId(installation),
  sleep_reset_epoch,
})

const ingest = (b: HealthBridgeBatch, d = device()) => ingestHealthBridgeBatch(deps, getTestUser(), d, b)

const series = async () =>
  (
    await getTestDbClient().query<{
      metric: string
      source: string
      time: Date
      value: number
      deleted: boolean
    }>(
      `SELECT metric, source, time, value, deleted_at IS NOT NULL AS deleted FROM time_series
        ORDER BY metric, source, time`,
    )
  ).rows.map(
    (r) => `${r.metric} ${r.source} ${r.time.toISOString()} ${Number(r.value)}${r.deleted ? ' deleted' : ''}`,
  )

const customMetrics = async () =>
  (
    await getTestDbClient().query<{ name: string; unit: string; description: string | null }>(
      `SELECT name, unit, description FROM custom_metrics ORDER BY name`,
    )
  ).rows.map((r) => `${r.name} ${r.unit} ${r.description ?? ''}`)

const activities = async () =>
  (
    await getTestDbClient().query<{ external_id: string; activity_type: string; deleted: boolean }>(
      `SELECT external_id, activity_type, deleted_at IS NOT NULL AS deleted FROM activities ORDER BY start_time, external_id`,
    )
  ).rows.map((r) => `${r.activity_type} ${r.external_id}${r.deleted ? ' deleted' : ''}`)

const rawRecords = async () =>
  (
    await getTestDbClient().query<{ record_type: string; external_id: string }>(
      `SELECT record_type, external_id FROM raw_records WHERE source = 'apple_health' ORDER BY record_type, external_id`,
    )
  ).rows.map((r) => `${r.record_type} ${r.external_id}`)

const snapshot = async () => ({
  activities: await activities(),
  raw: await rawRecords(),
  series: await series(),
})

const deleted = (family: 'sample' | 'workout' | 'sleep_session', id: string) => ({
  client_record_id: id,
  deleted_at: '2026-01-03T00:00:00Z',
  record_family: family,
  source_key: PHONE,
})

const fullBatch = () =>
  batch({
    samples: [
      sample(),
      sample({ client_record_id: 'hk-weight-1', type_code: 'weight', unit: 'kg', value: 75.4 }),
      sample({
        client_record_id: 'hk-steps-1',
        end_time: '2026-01-01T07:02:00Z',
        start_time: '2026-01-01T07:00:00Z',
        type_code: 'steps',
        unit: 'count',
        value: 120,
      }),
      sample({ client_record_id: 'hk-energy-1', type_code: 'active_energy', unit: 'kcal', value: 3 }),
      dailySteps('2025-12-31', 8000, 'UTC'),
    ],
    sleep_sessions: [sleepSession()],
    workouts: [workout()],
  })

describe('Health Bridge ingest', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    epochs.length = 0
    calories.length = 0
  })

  test('stores a batch, and the same batch again leaves the same rows', async () => {
    expect((await ingest(fullBatch())).kind).toBe('stored')
    const first = await snapshot()
    expect(first).toEqual({
      activities: ['sleep hk-sleep-1', 'running hk-workout-1'],
      raw: [
        'health_bridge_daily hk-daily-activity-steps-20251231',
        'health_bridge_sample hk-weight-1',
        'health_bridge_sleep_session hk-sleep-1',
        'health_bridge_workout hk-workout-1',
      ],
      series: [
        'heart_rate apple_health 2026-01-01T07:00:00.000Z 61',
        'steps apple_health 2026-01-01T07:00:00.000Z 60',
        'steps apple_health 2026-01-01T07:01:00.000Z 60',
        'steps apple_health_aggregate 2025-12-31T00:00:00.000Z 8000',
        'weight apple_health 2026-01-01T07:00:00.000Z 75.4',
      ],
    })
    expect(await getDailyAggregateValue(getTestUser(), 'steps', new Date('2025-12-31T12:00:00Z'))).toBe(8000)
    expect((await getUserSettings(getTestUser()))?.device_timezone).toBe('UTC')

    expect((await ingest(fullBatch())).kind).toBe('stored')
    expect(await snapshot()).toEqual(first)
  })

  test('a workout and a sleep already imported from export.zip are not stored twice', async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'running',
      end_time: new Date('2026-01-01T08:30:20Z'),
      external_id: 'apple-health-workout-x',
      source: 'apple_health',
      start_time: new Date('2026-01-01T07:59:40Z'),
    })
    await insertActivity(user, {
      activity_type: 'sleep',
      end_time: new Date('2026-01-01T05:50:00Z'),
      external_id: 'apple-health-sleep-x',
      source: 'apple_health',
      start_time: new Date('2025-12-31T22:20:00Z'),
    })
    await ingest(batch({ sleep_sessions: [sleepSession()], workouts: [workout()] }))
    expect(await activities()).toEqual(['sleep apple-health-sleep-x', 'running apple-health-workout-x'])
  })

  test('deletions: a mapped sample’s point stays gone, and a deleted workout is not revived', async () => {
    await ingest(fullBatch())
    await ingest(
      batch({ deleted_records: [deleted('sample', 'hk-weight-1'), deleted('workout', 'hk-workout-1')] }),
    )
    expect(await series()).toContain('weight apple_health 2026-01-01T07:00:00.000Z 75.4 deleted')
    expect(await rawRecords()).not.toContain('health_bridge_sample hk-weight-1')
    expect(await activities()).toContain('running hk-workout-1 deleted')

    await ingest(fullBatch())
    expect(await series()).toContain('weight apple_health 2026-01-01T07:00:00.000Z 75.4 deleted')
    expect(await series()).not.toContain('weight apple_health 2026-01-01T07:00:00.000Z 75.4')
    expect(await activities()).toContain('running hk-workout-1 deleted')
    expect(await activities()).not.toContain('running hk-workout-1')
  })

  test('a stream sample stored and deleted in a later batch is gone; a deleted id never seen changes nothing', async () => {
    const heartRate = (id: string, time: string, value: number) =>
      sample({ client_record_id: id, end_time: time, start_time: time, value })
    await ingest(
      batch({
        samples: [
          heartRate('hk-hr-1', '2026-01-01T07:00:00Z', 61),
          heartRate('hk-hr-2', '2026-01-01T07:05:00Z', 62),
          sample({ client_record_id: 'hk-ws-1', type_code: 'walking_speed', unit: 'm/s', value: 1.3 }),
        ],
      }),
    )
    expect(await rawRecords()).toEqual([])
    const stored = await series()
    calories.length = 0

    await ingest(batch({ deleted_records: [deleted('sample', 'hk-never-seen')] }))
    expect(await series()).toEqual(stored)
    expect(calories).toEqual([])

    await ingest(batch({ deleted_records: [deleted('sample', 'hk-hr-1'), deleted('sample', 'hk-ws-1')] }))
    expect(await series()).toEqual([
      'heart_rate apple_health 2026-01-01T07:00:00.000Z 61 deleted',
      'heart_rate apple_health 2026-01-01T07:05:00.000Z 62',
      'walking_speed apple_health 2026-01-01T07:00:00.000Z 1.3 deleted',
    ])
    expect(calories).toEqual([
      { end: new Date('2026-01-01T07:00:00Z'), start: new Date('2026-01-01T07:00:00Z') },
    ])
    const index = await getTestDbClient().query<{ external_id: string }>(
      `SELECT external_id FROM health_bridge_stream_samples ORDER BY external_id`,
    )
    expect(index.rows.map((r) => r.external_id)).toEqual(['hk-hr-2'])

    await ingest(batch({ samples: [heartRate('hk-hr-1', '2026-01-01T07:00:00Z', 61)] }))
    expect(await series()).toContain('heart_rate apple_health 2026-01-01T07:00:00.000Z 61 deleted')
  })

  test('a workout of another source the app’s workout superseded shows again when the app deletes it', async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'running',
      end_time: new Date('2026-01-01T08:30:00Z'),
      external_id: 'hc-run',
      source: 'health_connect',
      start_time: new Date('2026-01-01T08:00:30Z'),
    })
    const supersession = async () =>
      (
        await getTestDbClient().query<{ external_id: string; superseded: boolean; deleted: boolean }>(
          `SELECT external_id, superseded_by IS NOT NULL AS superseded, deleted_at IS NOT NULL AS deleted
             FROM activities ORDER BY external_id`,
        )
      ).rows.map((r) => `${r.external_id}${r.superseded ? ' superseded' : ''}${r.deleted ? ' deleted' : ''}`)

    await ingest(batch({ workouts: [workout()] }))
    expect(await supersession()).toEqual(['hc-run superseded', 'hk-workout-1'])

    await ingest(batch({ deleted_records: [deleted('workout', 'hk-workout-1')] }))
    expect(await supersession()).toEqual(['hc-run', 'hk-workout-1 deleted'])
  })

  describe('a sleep baseline reset', () => {
    const night = (n: number) =>
      sleepSession({
        client_record_id: `hk-sleep-${n}`,
        end_time: `2026-01-0${n}T06:00:00Z`,
        stage_intervals: [
          { end_time: `2026-01-0${n}T05:00:00Z`, stage: 'core', start_time: `2026-01-0${n}T00:00:00Z` },
        ],
        start_time: `2026-01-0${n}T00:00:00Z`,
      })
    const reset = (nights: number[]) => {
      const b = batch({ sleep_sessions: nights.map(night) })
      b.sync.cursors.push(
        { cursor_kind: 'anchored_sleep_baseline_reset', cursor_value: 'v2:2', source_key: PHONE },
        { cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: PHONE },
      )
      return b
    }

    test('from one iPhone keeps the nights another iPhone sent in the same span', async () => {
      await ingest(batch({ sleep_sessions: [night(1), night(2), night(5)] }), device(null, 'device-a'))
      await ingest(
        batch({ sleep_sessions: [night(3), night(4)] }),
        device(null, 'device-b', OTHER_INSTALLATION),
      )

      expect((await ingest(reset([1, 5]), device(1, 'device-a'))).kind).toBe('stored')
      expect(await activities()).toEqual([
        'sleep hk-sleep-1',
        'sleep hk-sleep-2 deleted',
        'sleep hk-sleep-3',
        'sleep hk-sleep-4',
        'sleep hk-sleep-5',
      ])
    })

    test('reaches the nights the same installation sent before it was revoked and paired again', async () => {
      await ingest(batch({ sleep_sessions: [night(1), night(2), night(5)] }), device(null, 'device-revoked'))
      await ingest(batch({ sleep_sessions: [night(3)] }), device(null, 'device-b', OTHER_INSTALLATION))

      expect((await ingest(reset([1, 5]), device(null, 'device-paired-again'))).kind).toBe('stored')
      expect(await activities()).toEqual([
        'sleep hk-sleep-1',
        'sleep hk-sleep-2 deleted',
        'sleep hk-sleep-3',
        'sleep hk-sleep-5',
      ])
    })

    test('replaces a night stored before nights named their installation by the device that sent it', async () => {
      await ingest(batch({ sleep_sessions: [night(1), night(2), night(5)] }), device(null, 'device-a'))
      await ingest(batch({ sleep_sessions: [night(3)] }), device(null, 'device-b', OTHER_INSTALLATION))
      await getTestDbClient().query(
        `UPDATE raw_records SET data = data - 'installation_hash' WHERE record_type = 'health_bridge_sleep_session'`,
      )

      expect((await ingest(reset([1, 5]), device(null, 'device-a'))).kind).toBe('stored')
      expect(await activities()).toEqual([
        'sleep hk-sleep-1',
        'sleep hk-sleep-2 deleted',
        'sleep hk-sleep-3',
        'sleep hk-sleep-5',
      ])
    })
  })

  test('a newer sleep baseline replaces the phone’s other sleeps only within the batch’s span', async () => {
    const night = (n: number) =>
      sleepSession({
        client_record_id: `hk-sleep-${n}`,
        end_time: `2026-01-${String(n).padStart(2, '0')}T06:00:00Z`,
        stage_intervals: [
          {
            end_time: `2026-01-${String(n).padStart(2, '0')}T05:00:00Z`,
            stage: 'core',
            start_time: `2026-01-${String(n).padStart(2, '0')}T00:00:00Z`,
          },
        ],
        start_time: `2026-01-${String(n).padStart(2, '0')}T00:00:00Z`,
      })
    await ingest(batch({ sleep_sessions: [night(1), night(3), night(4), night(5), night(8)] }))

    const reset = batch({ sleep_sessions: [night(3), night(5)] })
    reset.sync.cursors.push(
      { cursor_kind: 'anchored_sleep_baseline_reset', cursor_value: 'v2:2', source_key: PHONE },
      { cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: PHONE },
    )
    expect((await ingest(reset, device(1))).kind).toBe('stored')
    expect(await activities()).toEqual([
      'sleep hk-sleep-1',
      'sleep hk-sleep-3',
      'sleep hk-sleep-4 deleted',
      'sleep hk-sleep-5',
      'sleep hk-sleep-8',
    ])
    expect(epochs).toEqual([2])
  })

  test('a night the app replaces, the new one sent before or with the deletion of the old, ends as the new one', async () => {
    const night = (id: string, end: string) =>
      sleepSession({
        client_record_id: id,
        end_time: end,
        stage_intervals: [{ end_time: end, stage: 'core', start_time: '2026-01-01T22:00:00Z' }],
        start_time: '2026-01-01T22:00:00Z',
      })
    await ingest(batch({ sleep_sessions: [night('hk-sleep-a', '2026-01-02T05:00:00Z')] }))
    await ingest(batch({ sleep_sessions: [night('hk-sleep-b', '2026-01-02T06:00:00Z')] }))
    await ingest(batch({ deleted_records: [deleted('sleep_session', 'hk-sleep-a')] }))
    expect(await activities()).toEqual(['sleep hk-sleep-a deleted', 'sleep hk-sleep-b'])

    await ingest(
      batch({
        deleted_records: [deleted('sleep_session', 'hk-sleep-b')],
        sleep_sessions: [night('hk-sleep-c', '2026-01-02T06:30:00Z')],
      }),
    )
    expect(await activities()).toEqual([
      'sleep hk-sleep-a deleted',
      'sleep hk-sleep-b deleted',
      'sleep hk-sleep-c',
    ])
  })

  test('a night an export.zip import already stored is not stored again', async () => {
    await insertActivity(getTestUser(), {
      activity_type: 'sleep',
      end_time: new Date('2026-01-01T06:00:00Z'),
      external_id: 'apple-health-sleep-x',
      source: 'apple_health',
      start_time: new Date('2025-12-31T22:10:00Z'),
    })
    await ingest(batch({ sleep_sessions: [sleepSession()] }))
    expect(await activities()).toEqual(['sleep apple-health-sleep-x'])
  })

  test("a day's active and basal energy totals store calories_active and calories_total, also when the basal one comes later", async () => {
    await ingest(
      batch({
        samples: [dailyEnergy('energy', '2026-01-01', 500), dailyEnergy('basal_energy', '2026-01-01', 1700)],
      }),
    )
    await ingest(batch({ samples: [dailyEnergy('energy', '2026-01-02', 450)] }))
    expect((await series()).filter((row) => row.startsWith('calories_'))).toEqual([
      'calories_active apple_health_aggregate 2025-12-31T23:00:00.000Z 500',
      'calories_active apple_health_aggregate 2026-01-01T23:00:00.000Z 450',
      'calories_total apple_health_aggregate 2025-12-31T23:00:00.000Z 2200',
    ])

    await ingest(batch({ samples: [dailyEnergy('basal_energy', '2026-01-02', 1650)] }))
    expect((await series()).filter((row) => row.startsWith('calories_total'))).toEqual([
      'calories_total apple_health_aggregate 2025-12-31T23:00:00.000Z 2200',
      'calories_total apple_health_aggregate 2026-01-01T23:00:00.000Z 2100',
    ])
    expect(await rawRecords()).toEqual([
      'health_bridge_daily hk-daily-basal_energy-20260101',
      'health_bridge_daily hk-daily-basal_energy-20260102',
      'health_bridge_daily hk-daily-energy-20260101',
      'health_bridge_daily hk-daily-energy-20260102',
    ])
  })

  describe('catalogue metrics', () => {
    const catalogBatch = (standMinutes = 600) =>
      batch({
        samples: [
          sample({ client_record_id: 'hk-bmi-1', type_code: 'body_mass_index', unit: 'kg/m²', value: 23.4 }),
          sample({
            client_record_id: 'hk-waist-1',
            end_time: '2026-01-01T08:00:00Z',
            start_time: '2026-01-01T08:00:00Z',
            type_code: 'waist_circumference',
            unit: 'cm',
            value: 86.36,
          }),
          sample({ client_record_id: 'hk-ws-1', type_code: 'walking_speed', unit: 'm/s', value: 1.3 }),
          dailyMinutes('stand_time', '2026-01-01', standMinutes),
        ],
      })

    const catalogSeries = async () =>
      (await series()).filter((row) => /^(bmi|waist_circumference|walking_speed|stand_time) /.test(row))

    test('are adopted on the first value and stored; a second batch adopts nothing and replaces the day total', async () => {
      expect((await ingest(catalogBatch())).kind).toBe('stored')
      expect(await customMetrics()).toEqual([
        'bmi kg/m² BMI',
        'stand_time min Stand time',
        'waist_circumference cm Waist circumference',
        'walking_speed m/s Walking speed',
      ])
      expect(await catalogSeries()).toEqual([
        'bmi apple_health 2026-01-01T07:00:00.000Z 23.4',
        'stand_time apple_health 2025-12-31T23:00:00.000Z 600',
        'waist_circumference apple_health 2026-01-01T08:00:00.000Z 86.36',
        'walking_speed apple_health 2026-01-01T07:00:00.000Z 1.3',
      ])
      expect(await rawRecords()).toEqual([
        'health_bridge_daily hk-daily-stand_time-20260101',
        'health_bridge_sample hk-bmi-1',
        'health_bridge_sample hk-waist-1',
      ])

      await getTestDbClient().query(`UPDATE custom_metrics SET description = 'Mine' WHERE name = 'bmi'`)
      expect((await ingest(catalogBatch(660))).kind).toBe('stored')
      expect(await customMetrics()).toContain('bmi kg/m² Mine')
      expect(await customMetrics()).toHaveLength(4)
      expect(await catalogSeries()).toContain('stand_time apple_health 2025-12-31T23:00:00.000Z 660')
      expect(await catalogSeries()).toHaveLength(4)
    })

    test("a user's metric in a unit the value converts to gets it converted; in one it cannot, the type is skipped", async () => {
      await insertCustomMetricDefinition(getTestUser(), { name: 'bmi', unit: 'score' })
      await insertCustomMetricDefinition(getTestUser(), { name: 'waist_circumference', unit: 'in' })
      expect((await ingest(catalogBatch())).kind).toBe('stored')
      expect(await customMetrics()).toEqual([
        'bmi score ',
        'stand_time min Stand time',
        'waist_circumference in ',
        'walking_speed m/s Walking speed',
      ])
      expect(await catalogSeries()).toEqual([
        'stand_time apple_health 2025-12-31T23:00:00.000Z 600',
        'waist_circumference apple_health 2026-01-01T08:00:00.000Z 34',
        'walking_speed apple_health 2026-01-01T07:00:00.000Z 1.3',
      ])
      expect(await rawRecords()).toContain('health_bridge_sample hk-bmi-1')
    })
  })

  test('a night mostly deep and an impossible HRV are kept raw, audit-logged and notified once (#1723)', async () => {
    const deepNight = sleepSession({
      client_record_id: 'hk-sleep-deep',
      stage_intervals: [
        { end_time: '2025-12-31T23:00:00Z', stage: 'core', start_time: '2025-12-31T22:00:00Z' },
        { end_time: '2026-01-01T05:00:00Z', stage: 'deep', start_time: '2025-12-31T23:00:00Z' },
        { end_time: '2026-01-01T06:00:00Z', stage: 'rem', start_time: '2026-01-01T05:00:00Z' },
      ],
    })
    const hrv = (id: string, value: number) =>
      sample({ client_record_id: id, type_code: 'heart_rate_variability_sdnn', unit: 'ms', value })
    const implausible = () =>
      batch({ samples: [hrv('hk-hrv-1', 900), hrv('hk-hrv-2', 40)], sleep_sessions: [deepNight] })

    await ingest(implausible())
    await ingest(implausible())

    expect(await rawRecords()).toEqual([
      'health_bridge_sample hk-hrv-1',
      'health_bridge_sleep_session hk-sleep-deep',
    ])
    expect((await series()).filter((row) => row.startsWith('hrv_sdnn'))).toEqual([
      'hrv_sdnn apple_health 2026-01-01T07:00:00.000Z 40',
    ])
    const sleep = await getTestDbClient().query<{ data: { stages: { stage: number }[] } }>(
      `SELECT data FROM activities WHERE activity_type = 'sleep'`,
    )
    expect(sleep.rows[0].data.stages.map((s) => s.stage)).toEqual([2, 2, 2])

    const audit = await getTestDbClient().query<{ message: string }>(
      `SELECT message FROM audit_log WHERE category = 'sync' ORDER BY timestamp`,
    )
    expect(audit.rows.map((r) => r.message)).toEqual([
      'Health Bridge batch: left out 2 implausible values',
      'Health Bridge batch: left out 2 implausible values',
    ])
    const notifications = await getTestDbClient().query<{ dedupe_key: string; link: string }>(
      `SELECT dedupe_key, link FROM notifications WHERE type = 'implausible_values' ORDER BY dedupe_key`,
    )
    expect(notifications.rows).toEqual([
      {
        dedupe_key: 'implausible_values:health_bridge:hrv_sdnn:Synthetic phone',
        link: '/data-sources/health-bridge',
      },
      {
        dedupe_key: 'implausible_values:health_bridge:sleep_stages:Synthetic phone',
        link: '/data-sources/health-bridge',
      },
    ])
  })
})
