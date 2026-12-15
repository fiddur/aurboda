import type { HealthBridgeBatch } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { Activity, HealthBridgeStreamSample, RawRecord, TimeSeriesPoint } from '../../db/index.ts'

import { hashInstallationId } from '../../services/health-bridge-pairing.ts'
import { loadMetricCatalog } from '../../services/metric-catalog.ts'
import {
  type HealthBridgeIngestDeps,
  type HealthBridgeIngestDevice,
  ingestHealthBridgeBatch,
  notStoredLine,
  planSamples,
  sleepActivity,
  sleepBaselineOf,
  workoutActivity,
} from './ingest.ts'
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

const USER = 'alice'

const device = (sleep_reset_epoch: number | null = null): HealthBridgeIngestDevice => ({
  id: 'device-1',
  installation_hash: hashInstallationId(SYNTHETIC_INSTALLATION),
  sleep_reset_epoch,
})

interface Recorder {
  calls: string[]
  catalog: { adopt: string[]; points: TimeSeriesPoint[]; daily_totals: TimeSeriesPoint[] }[]
  points: TimeSeriesPoint[]
  cumulative: { points: TimeSeriesPoint[]; timezone: string; options: unknown }[]
  totals: { aggregate: unknown; source: string }[]
  raw: RawRecord[]
  activities: Activity[]
  logs: string[]
  synced: { start: Date; end: Date }[]
  calories: { start: Date; end: Date }[]
  settings: unknown[]
  epochs: number[]
  replaced: {
    span: { start: Date; end: Date }
    keep: string[]
    raw_record: { record_type: string; device_id: string; installation_hash: string }
  }[]
  streams: HealthBridgeStreamSample[]
}

const fakeDeps = (overrides: Partial<HealthBridgeIngestDeps> = {}) => {
  const r: Recorder = {
    activities: [],
    calls: [],
    calories: [],
    catalog: [],
    cumulative: [],
    epochs: [],
    logs: [],
    points: [],
    raw: [],
    replaced: [],
    settings: [],
    streams: [],
    synced: [],
    totals: [],
  }
  const deps: HealthBridgeIngestDeps = {
    deleteHealthBridgeStreamSamples: async (_u, ids) => {
      r.calls.push(`deleteHealthBridgeStreamSamples ${ids.join(',')}`)
      return ids.length
    },
    deleteRawRecords: async (_u, _s, _t, ids) => {
      r.calls.push(`deleteRawRecords ${ids.join(',')}`)
      return ids.length
    },
    deleteTimeSeriesPoints: async (_u, _s, points) => {
      r.calls.push(
        `deleteTimeSeriesPoints ${points.map((p) => `${p.metric} ${p.time.toISOString()}`).join(', ')}`,
      )
      return points.length
    },
    enqueueCalorieComputation: async (_u, start, end) => {
      r.calls.push('enqueueCalorieComputation')
      r.calories.push({ end, start })
    },
    findEquivalentsInSource: async () => new Set(),
    getCustomMetrics: async () => [],
    getHealthBridgeStreamSamples: async () => [],
    getRawDailyTotals: async () => [],
    getRawRecordsByExternalIds: async () => new Map(),
    getSettings: async () => ({}),
    getUserTimezone: async () => 'Europe/Stockholm',
    insertActivities: async (_u, activities) => {
      r.calls.push('insertActivities')
      r.activities.push(...activities)
    },
    insertRawRecords: async (_u, records) => {
      r.calls.push('insertRawRecords')
      r.raw.push(...records)
    },
    insertTimeSeriesSkippingEqual: async (_u, points) => {
      r.calls.push('insertTimeSeriesSkippingEqual')
      r.points.push(...points)
    },
    loadMetricCatalog,
    log: (message) => r.logs.push(message),
    onActivitySynced: (_u, _t, start, end) => r.synced.push({ end, start }),
    processDailyAggregates: async (_u, aggregates, source) => {
      r.calls.push('processDailyAggregates')
      r.totals.push(...aggregates.map((aggregate) => ({ aggregate, source })))
    },
    setSleepResetEpoch: async (_id, epoch) => {
      r.calls.push('setSleepResetEpoch')
      r.epochs.push(epoch)
    },
    softDeleteActivitiesByExternalIds: async (_u, _s, ids) => {
      r.calls.push(`softDeleteActivitiesByExternalIds ${ids.join(',')}`)
      return ids.length
    },
    softDeleteSourceSleepsInSpan: async (_u, _s, _p, span, keep, raw_record) => {
      r.calls.push('softDeleteSourceSleepsInSpan')
      r.replaced.push({ keep, raw_record, span })
      return 0
    },
    upsertHealthBridgeStreamSamples: async (_u, samples) => {
      r.calls.push('upsertHealthBridgeStreamSamples')
      r.streams.push(...samples)
    },
    upsertUserSettings: async (_u, settings) => {
      r.settings.push(settings)
    },
    writeCatalogMetrics: async (_u, adopt, points, daily_totals) => {
      r.calls.push('writeCatalogMetrics')
      r.catalog.push({ adopt: adopt.map((d) => d.name), daily_totals, points })
      return { result: undefined }
    },
    writeCumulativeImport: async (_u, _s, points, timezone, options) => {
      r.calls.push('writeCumulativeImport')
      r.cumulative.push({ options, points, timezone })
    },
    ...overrides,
  }
  return { deps, r }
}

const ingest = (b: HealthBridgeBatch, deps: HealthBridgeIngestDeps, d = device()) =>
  ingestHealthBridgeBatch(deps, USER, d, b)

describe('planSamples', () => {
  test('a mapped stream becomes a point and no raw record; a point-in-time type keeps one', () => {
    const plan = planSamples([
      sample(),
      sample({ client_record_id: 'hk-weight-1', type_code: 'weight', unit: 'kg', value: 75.4 }),
    ])
    expect(plan.points).toEqual([
      { metric: 'heart_rate', source: 'apple_health', time: new Date('2026-01-01T07:00:00Z'), value: 61 },
      { metric: 'weight', source: 'apple_health', time: new Date('2026-01-01T07:00:00Z'), value: 75.4 },
    ])
    expect(plan.raw.map((r) => [r.record_type, r.external_id])).toEqual([
      ['health_bridge_sample', 'hk-weight-1'],
    ])
    expect(plan.raw[0].data).toMatchObject({ type_code: 'weight', unit: 'kg', value: 75.4 })
  })

  test('a unit mismatch is unmapped: no point, counted as not stored', () => {
    const plan = planSamples([sample({ unit: 'count/min' })])
    expect(plan.points).toEqual([])
    expect(plan.not_stored).toEqual(new Map([['heart_rate', 1]]))
  })

  test('an unmapped latest measurement keeps a raw record; unmapped streams are only counted', () => {
    const plan = planSamples([
      sample({
        client_record_id: 'hk-whr-1',
        metadata: { aggregation: 'latest' },
        type_code: 'walking_heart_rate_average',
        unit: 'count/min',
      }),
      sample({ client_record_id: 'hk-e-1', type_code: 'active_energy', unit: 'kcal' }),
      sample({ client_record_id: 'hk-e-2', type_code: 'active_energy', unit: 'kcal' }),
    ])
    expect(plan.raw.map((r) => r.external_id)).toEqual(['hk-whr-1'])
    expect(plan.not_stored).toEqual(new Map([['active_energy', 2]]))
  })

  test('every daily aggregate keeps a raw record; only a valid one of a cumulative type or active energy is a total', () => {
    const plan = planSamples([
      dailySteps('2026-01-01', 9000),
      dailySteps('2026-01-02', 100, 'Not/AZone'),
      dailyEnergy('active_energy', '2026-01-03', 300),
      dailyEnergy('basal_energy', '2026-01-03', 1700),
      { ...dailySteps('2026-01-04', 60), type_code: 'heart_rate', unit: 'bpm' },
    ])
    expect(plan.raw.map((r) => r.record_type)).toEqual([
      'health_bridge_daily',
      'health_bridge_daily',
      'health_bridge_daily',
      'health_bridge_daily',
      'health_bridge_daily',
    ])
    expect(plan.totals.map((t) => t.total)).toEqual([
      { date: '2026-01-01', metric: 'steps', timezone: 'Europe/Stockholm', value: 9000 },
      { date: '2026-01-03', metric: 'calories_active', timezone: 'Europe/Stockholm', value: 300 },
    ])
    expect(plan.energy.map((e) => e.energy)).toEqual([
      { date: '2026-01-03', kind: 'active', timezone: 'Europe/Stockholm', value: 300 },
      { date: '2026-01-03', kind: 'basal', timezone: 'Europe/Stockholm', value: 1700 },
    ])
    expect(plan.not_stored.size).toBe(0)
  })

  test('a single energy sample is not stored, but counted', () => {
    const plan = planSamples([
      sample({ type_code: 'energy', unit: 'kcal', value: 2 }),
      sample({ type_code: 'basal_energy', unit: 'kcal', value: 1 }),
    ])
    expect(plan.points).toEqual([])
    expect(plan.cumulative).toEqual([])
    expect(plan.energy).toEqual([])
    expect(plan.not_stored).toEqual(
      new Map([
        ['energy', 1],
        ['basal_energy', 1],
      ]),
    )
  })

  test('a catalogue measurement keeps a raw record, a catalogue stream none; both become catalogue points', () => {
    const plan = planSamples([
      sample({ client_record_id: 'hk-bmi-1', type_code: 'body_mass_index', unit: 'kg/m²', value: 23.4 }),
      sample({ client_record_id: 'hk-ws-1', type_code: 'walking_speed', unit: 'm/s', value: 1.3 }),
    ])
    expect(plan.raw.map((r) => [r.record_type, r.external_id])).toEqual([
      ['health_bridge_sample', 'hk-bmi-1'],
    ])
    expect(plan.catalog.map((p) => [p.metric, p.unit, p.value])).toEqual([
      ['bmi', 'kg/m²', 23.4],
      ['walking_speed', 'm/s', 1.3],
    ])
    expect(plan.points).toEqual([])
    expect(plan.not_stored.size).toBe(0)
  })

  test("stand and exercise time are taken from the day's total only; a single sample is counted as not stored", () => {
    const plan = planSamples([
      dailyMinutes('stand_time', '2026-01-01', 600),
      sample({ client_record_id: 'hk-stand-1', type_code: 'stand_time', unit: 'minutes', value: 1 }),
      sample({ client_record_id: 'hk-ex-1', type_code: 'exercise_time', unit: 'minutes', value: 5 }),
    ])
    expect(plan.raw.map((r) => [r.record_type, r.external_id])).toEqual([
      ['health_bridge_daily', 'hk-daily-stand_time-20260101'],
    ])
    expect(plan.catalog).toEqual([
      {
        daily_total: true,
        metric: 'stand_time',
        time: new Date('2025-12-31T23:00:00Z'),
        type_code: 'stand_time',
        unit: 'min',
        value: 600,
      },
    ])
    expect(plan.totals).toEqual([])
    expect(plan.not_stored).toEqual(
      new Map([
        ['stand_time', 1],
        ['exercise_time', 1],
      ]),
    )
  })

  test('values not above zero make no point', () => {
    const plan = planSamples([sample({ value: 0 }), sample({ type_code: 'steps', unit: 'count', value: -1 })])
    expect(plan.points).toEqual([])
    expect(plan.cumulative).toEqual([])
  })
})

describe('ingestHealthBridgeBatch', () => {
  test('answers the counts of the batch', async () => {
    const { deps } = fakeDeps()
    const b = batch({
      deleted_records: [
        {
          client_record_id: 'hk-x',
          deleted_at: '2026-01-02T00:00:00Z',
          record_family: 'sample',
          source_key: PHONE,
        },
      ],
      samples: [sample(), dailySteps('2026-01-01', 9000)],
      sleep_sessions: [sleepSession()],
      workouts: [workout()],
    })
    expect(await ingest(b, deps)).toEqual({
      kind: 'stored',
      receipt: {
        deleted_record_count: 1,
        health_type_count: b.health_types.length,
        sample_count: 2,
        sleep_session_count: 1,
        source: 'receiver',
        source_count: 1,
        status: 'succeeded',
        sync_cursor_count: 1,
        workout_count: 1,
      },
    })
  })

  test('raw cumulative samples go through the per-minute path, the larger of two sources kept', async () => {
    const { deps, r } = fakeDeps()
    const steps = (id: string, sourceName: string, value: number) =>
      sample({
        client_record_id: id,
        end_time: '2026-01-01T07:01:00Z',
        metadata: { healthkit_source_name: sourceName, sample_kind: 'raw_quantity' },
        start_time: '2026-01-01T07:00:00Z',
        type_code: 'steps',
        unit: 'count',
        value,
      })
    await ingest(batch({ samples: [steps('hk-s-1', 'Watch', 100), steps('hk-s-2', 'Phone', 80)] }), deps)
    expect(r.cumulative).toEqual([
      {
        options: { keep_greater: true },
        points: [
          { metric: 'steps', source: 'apple_health', time: new Date('2026-01-01T07:00:00Z'), value: 100 },
        ],
        timezone: 'Europe/Stockholm',
      },
    ])
    expect(r.points).toEqual([])
  })

  test('a daily total is written as apple_health_aggregate, and its time zone becomes the device’s', async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({ samples: [dailySteps('2026-01-02', 0, 'America/New_York'), dailySteps('2026-01-01', 9000)] }),
      deps,
    )
    expect(r.totals).toEqual([
      {
        aggregate: {
          data_origins: [],
          date: '2026-01-02',
          metric: 'steps',
          timezone: 'America/New_York',
          value: 0,
        },
        source: 'apple_health_aggregate',
      },
      {
        aggregate: {
          data_origins: [],
          date: '2026-01-01',
          metric: 'steps',
          timezone: 'Europe/Stockholm',
          value: 9000,
        },
        source: 'apple_health_aggregate',
      },
    ])
    expect(r.settings).toEqual([{ device_timezone: 'America/New_York' }])
    expect(r.calls.filter((c) => c === 'processDailyAggregates')).toHaveLength(1)
  })

  test('a stream sample written is indexed by its id; a measurement with a raw record and a cumulative one are not', async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({
        samples: [
          sample(),
          sample({ client_record_id: 'hk-spo2-1', type_code: 'oxygen_saturation', unit: '%', value: 97 }),
          sample({ client_record_id: 'hk-hr-0', value: 0 }),
          sample({ client_record_id: 'hk-weight-1', type_code: 'weight', unit: 'kg', value: 75.4 }),
          sample({ client_record_id: 'hk-steps-1', type_code: 'steps', unit: 'count', value: 10 }),
        ],
      }),
      deps,
    )
    expect(r.streams).toEqual([
      { external_id: 'hk-sample-1', metric: 'heart_rate', time: new Date('2026-01-01T07:00:00Z') },
      { external_id: 'hk-spo2-1', metric: 'spo2', time: new Date('2026-01-01T07:00:00Z') },
    ])
    expect(r.calls.indexOf('upsertHealthBridgeStreamSamples')).toBeGreaterThan(
      r.calls.indexOf('insertTimeSeriesSkippingEqual'),
    )
  })

  test('a user who chose a zone by hand keeps it', async () => {
    const { deps, r } = fakeDeps({ getSettings: async () => ({ tz_follows_device: false }) })
    await ingest(batch({ samples: [dailySteps('2026-01-01', 9000)] }), deps)
    expect(r.settings).toEqual([])
  })

  test('heart rate points queue the calorie computation over their span; the span written is announced', async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({
        samples: [
          sample({ end_time: '2026-01-01T07:00:00Z', start_time: '2026-01-01T07:00:00Z' }),
          sample({
            client_record_id: 'hk-2',
            end_time: '2026-01-01T09:00:00Z',
            start_time: '2026-01-01T09:00:00Z',
          }),
        ],
        workouts: [workout({ end_time: '2026-01-01T10:00:00Z', start_time: '2026-01-01T09:30:00Z' })],
      }),
      deps,
    )
    expect(r.calories).toEqual([
      { end: new Date('2026-01-01T09:00:00Z'), start: new Date('2026-01-01T07:00:00Z') },
    ])
    expect(r.synced).toEqual([
      { end: new Date('2026-01-01T10:00:00Z'), start: new Date('2026-01-01T07:00:00Z') },
    ])
  })

  test('nothing written: no calorie computation and no announcement; unmapped streams are logged by type only', async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({ samples: [sample({ type_code: 'active_energy', unit: 'kcal', value: 123.456 })] }),
      deps,
    )
    expect(r.calories).toEqual([])
    expect(r.synced).toEqual([])
    expect(r.logs).toEqual(['Health Bridge batch for alice: samples not stored: active_energy (1)'])
    expect(r.logs.join()).not.toContain('123.456')
  })

  test("a day's active and basal energy make its calories_total, written as Apple Health's daily totals", async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({
        samples: [
          dailyEnergy('energy', '2026-01-01', 512.25),
          dailyEnergy('basal_energy', '2026-01-01', 1700.5),
        ],
      }),
      deps,
    )
    expect(r.totals).toEqual([
      {
        aggregate: {
          data_origins: [],
          date: '2026-01-01',
          metric: 'calories_active',
          timezone: 'Europe/Stockholm',
          value: 512.25,
        },
        source: 'apple_health_aggregate',
      },
      {
        aggregate: {
          data_origins: [],
          date: '2026-01-01',
          metric: 'calories_total',
          timezone: 'Europe/Stockholm',
          value: 2212.75,
        },
        source: 'apple_health_aggregate',
      },
    ])
    expect(r.synced).toEqual([
      { end: new Date('2026-01-01T22:00:00Z'), start: new Date('2026-01-01T00:00:00Z') },
    ])
  })

  test("a basal total alone makes the day's calories_total from the stored active total, read for that day only", async () => {
    const reads: unknown[][] = []
    const { deps, r } = fakeDeps({
      getRawDailyTotals: async (...args) => {
        reads.push(args.slice(1))
        return [
          { ...dailyEnergy('energy', '2026-01-02', 400) },
          { ...dailyEnergy('energy', '2026-01-02', 350) },
          { ...dailyEnergy('energy', '2026-01-02', 999, 'America/New_York') },
        ]
      },
    })
    await ingest(batch({ samples: [dailyEnergy('basal_energy', '2026-01-02', 1600)] }), deps)
    expect(reads).toEqual([
      ['apple_health', 'health_bridge_daily', ['active_energy', 'basal_energy', 'energy'], ['2026-01-02']],
    ])
    expect(r.totals.map((t) => t.aggregate)).toEqual([
      {
        data_origins: [],
        date: '2026-01-02',
        metric: 'calories_total',
        timezone: 'Europe/Stockholm',
        value: 2000,
      },
    ])
  })

  test('without the other energy total for the day, no calories_total is written', async () => {
    const { deps, r } = fakeDeps()
    await ingest(batch({ samples: [dailyEnergy('basal_energy', '2026-01-02', 1600)] }), deps)
    expect(r.totals).toEqual([])
  })

  describe('catalogue metrics', () => {
    const catalogBatch = () =>
      batch({
        samples: [
          sample({ client_record_id: 'hk-bmi-1', type_code: 'body_mass_index', unit: 'kg/m²', value: 23.4 }),
          sample({
            client_record_id: 'hk-waist-1',
            start_time: '2026-01-01T08:00:00Z',
            end_time: '2026-01-01T08:00:00Z',
            type_code: 'waist_circumference',
            unit: 'cm',
            value: 86.36,
          }),
          sample({ client_record_id: 'hk-ws-1', type_code: 'walking_speed', unit: 'm/s', value: 1.3 }),
          sample({ client_record_id: 'hk-ws-2', type_code: 'walking_speed', unit: 'm/s', value: 1.4 }),
          dailyMinutes('stand_time', '2026-01-01', 600),
        ],
      })

    test('are adopted once each on their first value and written with the day totals apart', async () => {
      const { deps, r } = fakeDeps()
      await ingest(catalogBatch(), deps)
      expect(r.catalog).toHaveLength(1)
      expect(r.catalog[0].adopt).toEqual(['bmi', 'waist_circumference', 'walking_speed', 'stand_time'])
      expect(r.catalog[0].points.map((p) => [p.metric, p.unit, p.value, p.source])).toEqual([
        ['bmi', 'kg/m²', 23.4, 'apple_health'],
        ['waist_circumference', 'cm', 86.36, 'apple_health'],
        ['walking_speed', 'm/s', 1.3, 'apple_health'],
        ['walking_speed', 'm/s', 1.4, 'apple_health'],
      ])
      expect(r.catalog[0].daily_totals).toEqual([
        {
          metric: 'stand_time',
          source: 'apple_health',
          time: new Date('2025-12-31T23:00:00Z'),
          unit: 'min',
          value: 600,
        },
      ])
      expect(r.synced).toEqual([
        { end: new Date('2026-01-01T08:00:00Z'), start: new Date('2025-12-31T23:00:00Z') },
      ])
      expect(r.logs).toEqual([])
      expect(r.streams).toEqual([
        { external_id: 'hk-ws-1', metric: 'walking_speed', time: new Date('2026-01-01T07:00:00Z') },
        { external_id: 'hk-ws-2', metric: 'walking_speed', time: new Date('2026-01-01T07:00:00Z') },
      ])
    })

    test("the user's metrics are not adopted again, and one in another unit gets the value converted", async () => {
      const { deps, r } = fakeDeps({
        getCustomMetrics: async () => [
          { name: 'bmi', unit: 'kg/m²' },
          { name: 'waist_circumference', unit: 'in' },
          { name: 'walking_speed', unit: 'm/s' },
          { name: 'stand_time', unit: 'min' },
        ],
      })
      await ingest(catalogBatch(), deps)
      expect(r.catalog[0].adopt).toEqual([])
      expect(r.catalog[0].points.find((p) => p.metric === 'waist_circumference')).toMatchObject({
        unit: 'in',
        value: 34,
      })
    })

    test("a type the user's metric cannot take, or a value outside its range, is not stored and logged", async () => {
      const { deps, r } = fakeDeps({
        getCustomMetrics: async () => [
          { name: 'bmi', unit: 'score' },
          { max_value: 1.35, name: 'walking_speed', unit: 'm/s' },
        ],
      })
      await ingest(catalogBatch(), deps)
      expect(r.catalog[0].adopt).toEqual(['waist_circumference', 'stand_time'])
      expect(r.catalog[0].points.map((p) => [p.metric, p.value])).toEqual([
        ['waist_circumference', 86.36],
        ['walking_speed', 1.3],
      ])
      expect(r.raw.map((x) => x.external_id)).toContain('hk-bmi-1')
      expect(r.logs).toEqual([
        'Health Bridge batch for alice: samples not stored: body_mass_index (1), walking_speed (1)',
      ])
    })

    test('nothing of the catalogue in the batch reads no metrics and writes nothing', async () => {
      let read = false
      const { deps, r } = fakeDeps({
        getCustomMetrics: async () => {
          read = true
          return []
        },
      })
      await ingest(batch({ samples: [sample()] }), deps)
      expect(read).toBe(false)
      expect(r.catalog).toEqual([])
    })

    test('a metric just added in another unit fails the batch, so the app sends it again', async () => {
      const { deps } = fakeDeps({
        writeCatalogMetrics: async () => ({ error: 'Metric "bmi" was just added in score, not kg/m²' }),
      })
      await expect(ingest(catalogBatch(), deps)).rejects.toThrow('was just added')
    })
  })

  test('workouts and sleep sessions become activities, each with a raw record', async () => {
    const { deps, r } = fakeDeps()
    await ingest(
      batch({ sleep_sessions: [sleepSession()], workouts: [workout({ energy_kcal: 300.04 })] }),
      deps,
    )
    expect(r.activities.map((a) => [a.activity_type, a.external_id])).toEqual([
      ['running', 'hk-workout-1'],
      ['sleep', 'hk-sleep-1'],
    ])
    expect(r.raw.map((x) => [x.record_type, x.external_id])).toEqual([
      ['health_bridge_workout', 'hk-workout-1'],
      ['health_bridge_sleep_session', 'hk-sleep-1'],
    ])
    expect(r.raw[0].data).not.toHaveProperty('device_id')
    expect(r.raw[0].data).not.toHaveProperty('installation_hash')
    expect(r.raw[1].data).toMatchObject({
      client_record_id: 'hk-sleep-1',
      device_id: 'device-1',
      installation_hash: hashInstallationId(SYNTHETIC_INSTALLATION),
    })
  })

  test('a workout an export.zip import already holds, and an overlapping sleep, are skipped, in one lookup', async () => {
    const lookups: unknown[] = []
    const { deps, r } = fakeDeps({
      findEquivalentsInSource: async (_u, source, prefix, candidates, tolerance) => {
        lookups.push({ candidates, prefix, source, tolerance })
        return new Set(['workout:hk-workout-1', 'sleep:hk-sleep-1'])
      },
    })
    await ingest(
      batch({
        sleep_sessions: [sleepSession()],
        workouts: [
          workout(),
          workout({ client_record_id: 'hk-workout-2', start_time: '2026-01-01T08:10:00Z' }),
        ],
      }),
      deps,
    )
    expect(r.activities.map((a) => a.external_id)).toEqual(['hk-workout-2'])
    expect(lookups).toEqual([
      {
        candidates: [
          {
            activity_type: 'running',
            end_time: new Date('2026-01-01T08:30:00Z'),
            key: 'workout:hk-workout-1',
            kind: 'workout',
            start_time: new Date('2026-01-01T08:00:00Z'),
          },
          {
            activity_type: 'running',
            end_time: new Date('2026-01-01T08:30:00Z'),
            key: 'workout:hk-workout-2',
            kind: 'workout',
            start_time: new Date('2026-01-01T08:10:00Z'),
          },
          {
            activity_type: 'sleep',
            end_time: new Date('2026-01-01T06:00:00Z'),
            key: 'sleep:hk-sleep-1',
            kind: 'sleep',
            start_time: new Date('2025-12-31T22:00:00Z'),
          },
        ],
        prefix: 'hk-',
        source: 'apple_health',
        tolerance: 60_000,
      },
    ])
  })

  test('without workouts or nights, nothing is looked up', async () => {
    let looked = false
    const { deps } = fakeDeps({
      findEquivalentsInSource: async () => {
        looked = true
        return new Set()
      },
    })
    await ingest(batch({ samples: [sample()] }), deps)
    expect(looked).toBe(false)
  })

  test('a session without an asleep stage is no activity, but keeps its raw record', async () => {
    const { deps, r } = fakeDeps()
    const awake = sleepSession({
      stage_intervals: [
        { end_time: '2026-01-01T06:00:00Z', stage: 'awake', start_time: '2025-12-31T22:00:00Z' },
      ],
    })
    await ingest(batch({ sleep_sessions: [awake] }), deps)
    expect(r.activities).toEqual([])
    expect(r.raw.map((x) => x.record_type)).toEqual(['health_bridge_sleep_session'])
  })

  describe('deleted records', () => {
    const deleted = (family: 'sample' | 'workout' | 'sleep_session', id: string) => ({
      client_record_id: id,
      deleted_at: '2026-01-02T00:00:00Z',
      record_family: family,
      source_key: PHONE,
    })

    test('come after the records, and a record deleted in the same batch is not stored', async () => {
      const { deps, r } = fakeDeps()
      await ingest(
        batch({
          deleted_records: [deleted('workout', 'hk-workout-1'), deleted('sleep_session', 'hk-sleep-9')],
          sleep_sessions: [sleepSession()],
          workouts: [workout(), workout({ client_record_id: 'hk-workout-2' })],
        }),
        deps,
      )
      expect(r.activities.map((a) => a.external_id)).toEqual(['hk-workout-2', 'hk-sleep-1'])
      expect(r.calls.slice(r.calls.indexOf('insertActivities'))).toEqual([
        'insertActivities',
        'softDeleteActivitiesByExternalIds hk-workout-1,hk-sleep-9',
      ])
    })

    test('a mapped sample loses its point and raw record; a cumulative one only its raw record', async () => {
      const { deps, r } = fakeDeps({
        getRawRecordsByExternalIds: async () =>
          new Map([
            ['hk-weight-1', { start_time: '2026-01-01T07:00:00Z', type_code: 'weight', unit: 'kg' }],
            ['hk-bmi-1', { start_time: '2026-01-01T07:00:00Z', type_code: 'body_mass_index', unit: 'count' }],
            [
              'hk-waist-1',
              { start_time: '2026-01-01T08:00:00Z', type_code: 'waist_circumference', unit: 'cm' },
            ],
          ]),
      })
      await ingest(
        batch({
          deleted_records: [
            deleted('sample', 'hk-weight-1'),
            deleted('sample', 'hk-bmi-1'),
            deleted('sample', 'hk-waist-1'),
          ],
        }),
        deps,
      )
      expect(r.calls).toEqual([
        'insertRawRecords',
        'deleteTimeSeriesPoints weight 2026-01-01T07:00:00.000Z, waist_circumference 2026-01-01T08:00:00.000Z',
        'deleteRawRecords hk-weight-1,hk-bmi-1,hk-waist-1',
      ])
    })

    test('a stream sample loses its point and its row in the stream index, and deleted heart rate queues calories', async () => {
      const asked: string[][] = []
      const { deps, r } = fakeDeps({
        getHealthBridgeStreamSamples: async (_u, ids) => {
          asked.push(ids)
          return [
            { external_id: 'hk-hr-1', metric: 'heart_rate', time: new Date('2026-01-01T07:00:00Z') },
            { external_id: 'hk-hr-2', metric: 'heart_rate', time: new Date('2026-01-01T09:00:00Z') },
            { external_id: 'hk-ws-1', metric: 'walking_speed', time: new Date('2026-01-02T07:00:00Z') },
          ]
        },
      })
      await ingest(
        batch({
          deleted_records: [
            deleted('sample', 'hk-hr-1'),
            deleted('sample', 'hk-hr-2'),
            deleted('sample', 'hk-ws-1'),
            deleted('sample', 'hk-never-seen'),
          ],
        }),
        deps,
      )
      expect(asked).toEqual([['hk-hr-1', 'hk-hr-2', 'hk-ws-1', 'hk-never-seen']])
      expect(r.calls).toEqual([
        'insertRawRecords',
        'deleteTimeSeriesPoints heart_rate 2026-01-01T07:00:00.000Z, heart_rate 2026-01-01T09:00:00.000Z, walking_speed 2026-01-02T07:00:00.000Z',
        'enqueueCalorieComputation',
        'deleteHealthBridgeStreamSamples hk-hr-1,hk-hr-2,hk-ws-1',
      ])
      expect(r.calories).toEqual([
        { end: new Date('2026-01-01T09:00:00Z'), start: new Date('2026-01-01T07:00:00Z') },
      ])
    })

    test('the points and raw records go first, the calorie computation is queued, then the index rows go', async () => {
      const index = new Map([
        ['hk-hr-1', { external_id: 'hk-hr-1', metric: 'heart_rate', time: new Date('2026-01-01T07:00:00Z') }],
      ])
      let enqueueFails = true
      const { deps, r } = fakeDeps({
        deleteHealthBridgeStreamSamples: async (_u, ids) => {
          r.calls.push(`deleteHealthBridgeStreamSamples ${ids.join(',')}`)
          for (const id of ids) index.delete(id)
          return ids.length
        },
        enqueueCalorieComputation: async () => {
          r.calls.push('enqueueCalorieComputation')
          if (enqueueFails) throw new Error('queue unavailable')
        },
        getHealthBridgeStreamSamples: async (_u, ids) => ids.flatMap((id) => index.get(id) ?? []),
        getRawRecordsByExternalIds: async () =>
          new Map([['hk-weight-1', { start_time: '2026-01-01T07:00:00Z', type_code: 'weight', unit: 'kg' }]]),
      })
      const deletion = batch({
        deleted_records: [deleted('sample', 'hk-weight-1'), deleted('sample', 'hk-hr-1')],
      })

      await expect(ingest(deletion, deps)).rejects.toThrow('queue unavailable')
      expect(r.calls).toEqual([
        'insertRawRecords',
        'deleteTimeSeriesPoints weight 2026-01-01T07:00:00.000Z, heart_rate 2026-01-01T07:00:00.000Z',
        'deleteRawRecords hk-weight-1',
        'enqueueCalorieComputation',
      ])
      expect([...index.keys()]).toEqual(['hk-hr-1'])

      enqueueFails = false
      r.calls.length = 0
      await ingest(deletion, deps)
      expect(r.calls).toEqual([
        'insertRawRecords',
        'deleteTimeSeriesPoints weight 2026-01-01T07:00:00.000Z, heart_rate 2026-01-01T07:00:00.000Z',
        'deleteRawRecords hk-weight-1',
        'enqueueCalorieComputation',
        'deleteHealthBridgeStreamSamples hk-hr-1',
      ])
      expect(index.size).toBe(0)
    })

    test('a deleted sample never seen deletes nothing', async () => {
      const { deps, r } = fakeDeps()
      await ingest(batch({ deleted_records: [deleted('sample', 'hk-never-seen')] }), deps)
      expect(r.calls).toEqual(['insertRawRecords'])
      expect(r.calories).toEqual([])
    })
  })

  test('a key naming another installation is refused and nothing is stored', async () => {
    const { deps, r } = fakeDeps()
    const other = 'apple_health.phone.00000000-0000-4000-8000-000000000001'
    const outcome = await ingest(
      batch({
        sleep_sessions: [sleepSession({ source_key: other })],
        sources: [{ kind: 'phone', name: 'Phone', source_key: other }],
      }),
      deps,
    )
    expect(outcome).toEqual({ kind: 'source_principal_mismatch' })
    expect(r.calls).toEqual([])
  })

  test('its own installation id is accepted in either case, in a cursor too', async () => {
    const { deps } = fakeDeps()
    const own = `apple_health.phone.${SYNTHETIC_INSTALLATION.toUpperCase()}`
    const b = batch({
      sleep_sessions: [sleepSession({ source_key: own })],
      sources: [{ kind: 'phone', name: 'Phone', source_key: own }],
    })
    b.sync.cursors.push({ cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: own })
    expect((await ingest(b, deps)).kind).toBe('stored')
  })
})

describe('synthetic records', () => {
  const SYNTHETIC_SOURCE = 'synthetic.phone'
  const deletion = (client_record_id: string, source_key = PHONE) => ({
    client_record_id,
    deleted_at: '2026-01-02T00:00:00Z',
    record_family: 'workout' as const,
    source_key,
  })

  test('are stored nowhere, and the batch is still answered with what it held', async () => {
    const { deps, r } = fakeDeps()
    const b = batch({
      deleted_records: [deletion('synthetic-workout-0'), deletion('hk-workout-9', SYNTHETIC_SOURCE)],
      samples: [
        sample({ client_record_id: 'synthetic-sample-1' }),
        sample({ client_record_id: 'hk-sample-2', source_key: SYNTHETIC_SOURCE }),
        dailySteps('2026-01-01', 9000),
      ],
      sleep_sessions: [
        sleepSession({ client_record_id: 'synthetic-sleep-1' }),
        sleepSession({ client_record_id: 'hk-sleep-7', source_key: SYNTHETIC_SOURCE }),
      ],
      workouts: [
        workout({ client_record_id: 'synthetic-workout-1' }),
        workout({ client_record_id: 'hk-workout-2', source_key: SYNTHETIC_SOURCE }),
        workout({ client_record_id: 'hk-workout-3' }),
      ],
    })

    const outcome = await ingest(b, deps)

    expect(outcome).toMatchObject({
      kind: 'stored',
      receipt: { deleted_record_count: 2, sample_count: 3, sleep_session_count: 2, workout_count: 3 },
    })
    expect(r.points).toEqual([])
    expect(r.activities.map((a) => a.external_id)).toEqual(['hk-workout-3'])
    expect(r.raw.map((x) => x.external_id).toSorted()).toEqual([
      'hk-daily-activity-steps-20260101',
      'hk-workout-3',
    ])
    expect(r.calls.filter((c) => c.startsWith('softDelete'))).toEqual([])
  })

  test('sleep sessions do not count for the sleep baseline', async () => {
    const { deps, r } = fakeDeps()
    const b = batch({ sleep_sessions: [sleepSession({ client_record_id: 'synthetic-sleep-1' })] })
    b.sync.cursors.push(
      { cursor_kind: 'anchored_sleep_baseline_reset', cursor_value: 'v2:5', source_key: PHONE },
      { cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: PHONE },
    )

    expect(await ingest(b, deps)).toMatchObject({ kind: 'stored' })
    expect(r.replaced).toEqual([])
    expect(r.epochs).toEqual([])
  })
})

describe('notStoredLine', () => {
  test('lists the types, most frequent first', () => {
    expect(
      notStoredLine(
        new Map([
          ['b', 1],
          ['a', 1],
          ['c', 5],
        ]),
      ),
    ).toBe('c (5), a (1), b (1)')
  })

  test('caps the list at 20 types of at most 60 characters each', () => {
    const counts = new Map(
      Array.from({ length: 25 }, (_, i) => [`type_${String(i).padStart(2, '0')}`, 100 - i]),
    )
    counts.set('x'.repeat(200), 1000)

    const line = notStoredLine(counts)
    const parts = line.split(', ')

    expect(parts).toHaveLength(21)
    expect(parts[0]).toBe(`${'x'.repeat(60)} (1000)`)
    expect(parts[19]).toBe('type_18 (82)')
    expect(parts[20]).toBe('and 6 more types')
  })
})

describe('the sleep baseline', () => {
  const withReset = (value: string, sleep = true, sync = true): HealthBridgeBatch => {
    const b = batch({
      sleep_sessions: sleep
        ? [
            sleepSession(),
            sleepSession({
              client_record_id: 'hk-sleep-2',
              end_time: '2026-01-02T06:00:00Z',
              start_time: '2026-01-01T22:00:00Z',
              stage_intervals: [
                { end_time: '2026-01-02T05:00:00Z', stage: 'core', start_time: '2026-01-01T23:00:00Z' },
              ],
            }),
          ]
        : [],
    })
    b.sync.cursors.push({
      cursor_kind: 'anchored_sleep_baseline_reset',
      cursor_value: value,
      source_key: PHONE,
    })
    if (sync) {
      b.sync.cursors.push({ cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: PHONE })
    }
    return b
  }

  test('no reset cursor keeps everything', () => {
    expect(sleepBaselineOf(batch(), 5)).toEqual({ kind: 'keep' })
  })

  test('a reset that does not parse, or comes without a sleep sync cursor, is invalid', async () => {
    expect(sleepBaselineOf(withReset('v2:x'), null)).toEqual({ kind: 'invalid' })
    expect(sleepBaselineOf(withReset('v2:3', true, false), null)).toEqual({ kind: 'invalid' })
    const { deps, r } = fakeDeps()
    expect(await ingest(withReset('v2:0'), deps)).toEqual({ kind: 'invalid' })
    expect(r.calls).toEqual([])
  })

  test('a reset of the older unordered kind is stored normally and replaces nothing', async () => {
    expect(sleepBaselineOf(withReset('6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c'), 5)).toEqual({ kind: 'keep' })
    const { deps, r } = fakeDeps()
    expect((await ingest(withReset('legacy-namespace', true, false), deps, device(5))).kind).toBe('stored')
    expect(r.calls).not.toContain('softDeleteSourceSleepsInSpan')
    expect(r.epochs).toEqual([])
  })

  test("the app's epochs, counted from Unix milliseconds, are ordered as numbers", async () => {
    expect(sleepBaselineOf(withReset('v2:1765382400000'), 1765382400001)).toEqual({
      kind: 'conflict',
      minimum_reset_epoch: 1765382400001,
    })
    expect(sleepBaselineOf(withReset('v2:1765382400002'), 1765382400001)).toEqual({
      epoch: 1765382400002,
      kind: 'replace',
    })
  })

  test('an older epoch is a conflict and nothing is stored', async () => {
    const { deps, r } = fakeDeps()
    expect(await ingest(withReset('v2:4'), deps, device(5))).toEqual({
      kind: 'sleep_baseline_conflict',
      minimum_reset_epoch: 5,
    })
    expect(r.calls).toEqual([])
  })

  test('the same epoch is stored normally, without replacing', async () => {
    const { deps, r } = fakeDeps()
    expect((await ingest(withReset('v2:5'), deps, device(5))).kind).toBe('stored')
    expect(r.replaced).toEqual([])
    expect(r.epochs).toEqual([])
    expect(r.activities).toHaveLength(2)
  })

  test('a newer epoch without sleep sessions deletes nothing and is not recorded', async () => {
    const { deps, r } = fakeDeps()
    expect((await ingest(withReset('v2:6', false), deps, device(5))).kind).toBe('stored')
    expect(r.replaced).toEqual([])
    expect(r.epochs).toEqual([])
  })

  test('a newer epoch with sessions replaces the others within their span, then records the epoch last', async () => {
    const { deps, r } = fakeDeps()
    expect((await ingest(withReset('v2:6'), deps, device(5))).kind).toBe('stored')
    expect(r.replaced).toEqual([
      {
        keep: ['hk-sleep-1', 'hk-sleep-2'],
        raw_record: {
          device_id: 'device-1',
          installation_hash: hashInstallationId(SYNTHETIC_INSTALLATION),
          record_type: 'health_bridge_sleep_session',
        },
        span: { end: new Date('2026-01-02T06:00:00Z'), start: new Date('2025-12-31T22:00:00Z') },
      },
    ])
    expect(r.epochs).toEqual([6])
    expect(r.calls.at(-1)).toBe('setSleepResetEpoch')
    expect(r.calls.indexOf('softDeleteSourceSleepsInSpan')).toBeGreaterThan(
      r.calls.indexOf('insertActivities'),
    )
  })

  test('the first reset, with none stored, replaces too', async () => {
    const { deps, r } = fakeDeps()
    await ingest(withReset('v2:1'), deps)
    expect(r.epochs).toEqual([1])
  })
})

describe('activities', () => {
  test('a workout keeps its Health Bridge type, rounded totals and the HealthKit title', () => {
    expect(
      workoutActivity(
        workout({
          distance_meters: 5012.34,
          energy_kcal: 300.06,
          workout_type: 'traditional_strength_training',
        }),
      ),
    ).toEqual({
      activity_type: 'weightlifting',
      data: {
        calories: 300.1,
        distance: 5012.3,
        duration_seconds: 1800,
        source_detail: 'health_bridge',
        workout_type: 'traditional_strength_training',
      },
      end_time: new Date('2026-01-01T08:30:00Z'),
      external_id: 'hk-workout-1',
      source: 'apple_health',
      start_time: new Date('2026-01-01T08:00:00Z'),
      title: 'Traditional strength training',
    })
  })

  test.each([
    ['hiit', 'high_intensity_interval_training'],
    ['other', 'other_workout'],
    ['healthkit_activity_77', 'other_workout'],
    ['running', 'running'],
  ])('workout type %s → %s', (type, activityType) => {
    expect(workoutActivity(workout({ workout_type: type })).activity_type).toBe(activityType)
  })

  test.each(['constructor', 'toString', '__proto__'])(
    'a workout type %s that names an object key is other_workout with a plain title',
    (type) => {
      const activity = workoutActivity(workout({ workout_type: type }))
      expect(activity.activity_type).toBe('other_workout')
      expect(activity.title).toMatch(/^[A-Z][a-z ]*$/)
    },
  )

  test('a sleep carries the stages, asleep and awake minutes, and Health Bridge as its source name', () => {
    expect(sleepActivity(sleepSession())).toMatchObject({
      activity_type: 'sleep',
      data: { minutes_asleep: 390, minutes_awake: 30, source_name: 'Health Bridge' },
      external_id: 'hk-sleep-1',
      source: 'apple_health',
    })
  })
})

describe('plausibility gates (#1723)', () => {
  const hrv = (value: number, overrides: Parameters<typeof sample>[0] = {}) =>
    sample({
      client_record_id: `hk-hrv-${value}`,
      type_code: 'heart_rate_variability_sdnn',
      unit: 'ms',
      value,
      ...overrides,
    })

  const deepNight = sleepSession({
    client_record_id: 'hk-sleep-deep',
    end_time: '2026-01-01T06:30:00Z',
    stage_intervals: [
      { end_time: '2025-12-31T23:00:00Z', stage: 'core', start_time: '2025-12-31T22:00:00Z' },
      { end_time: '2026-01-01T04:00:00Z', stage: 'deep', start_time: '2025-12-31T23:00:00Z' },
      { end_time: '2026-01-01T04:15:00Z', stage: 'awake', start_time: '2026-01-01T04:00:00Z' },
      { end_time: '2026-01-01T04:45:00Z', stage: 'rem', start_time: '2026-01-01T04:15:00Z' },
    ],
    start_time: '2025-12-31T22:00:00Z',
  })

  const stagesOf = (activity: Activity) =>
    ((activity.data ?? {}).stages as { stage: number }[]).map((s) => s.stage)

  const sources = [
    { bundle_id: 'com.example.sleep', kind: 'app' as const, name: 'Sleep app', source_key: PHONE },
  ]

  test('an HRV past 300 ms makes no point and no stream row, but keeps a raw record', () => {
    const plan = planSamples([hrv(900)])
    expect(plan.points).toEqual([])
    expect(plan.streams).toEqual([])
    expect(plan.raw.map((r) => [r.record_type, r.external_id])).toEqual([
      ['health_bridge_sample', 'hk-hrv-900'],
    ])
    expect(plan.rejected).toEqual([
      { implausible: { kind: 'hrv_sdnn', limit: 300, value: 900 }, sample: hrv(900) },
    ])
  })

  test('an HRV of 40 ms is stored as before', () => {
    const plan = planSamples([hrv(40)])
    expect(plan.points).toEqual([
      { metric: 'hrv_sdnn', source: 'apple_health', time: new Date('2026-01-01T07:00:00Z'), value: 40 },
    ])
    expect(plan.streams).toEqual([
      { external_id: 'hk-hrv-40', metric: 'hrv_sdnn', time: new Date('2026-01-01T07:00:00Z') },
    ])
    expect(plan.raw).toEqual([])
    expect(plan.rejected).toEqual([])
  })

  test('a night mostly deep is stored without its split, and the rejections are reported with their apps', async () => {
    const reported: unknown[][] = []
    const { deps, r } = fakeDeps({
      onImplausibleValues: async (user, rejected) => {
        reported.push([user, rejected])
      },
    })

    await ingest(
      batch({
        samples: [hrv(900, { metadata: { healthkit_source_name: 'HRV app', sample_kind: 'raw_quantity' } })],
        sleep_sessions: [deepNight],
        sources,
      }),
      deps,
    )

    expect(r.activities).toHaveLength(1)
    expect(stagesOf(r.activities[0])).toEqual([2, 2, 1, 2])
    expect(r.activities[0].data).toMatchObject({ minutes_asleep: 390, minutes_awake: 15 })
    expect(r.raw.find((x) => x.external_id === 'hk-sleep-deep')?.data.stage_intervals).toEqual(
      deepNight.stage_intervals,
    )
    expect(reported).toEqual([
      [
        USER,
        [
          {
            kind: 'hrv_sdnn',
            limit: 300,
            origin: 'HRV app',
            time: new Date('2026-01-01T07:00:00Z'),
            value: 900,
          },
          {
            kind: 'sleep_stages',
            limit: 0.5,
            origin: 'com.example.sleep',
            time: new Date('2026-01-01T06:30:00Z'),
            value: 300 / 390,
          },
        ],
      ],
    ])
  })

  test('without a HealthKit source name or bundle id, the source name, then the key, names the app', async () => {
    const reported: { origin: string }[] = []
    const { deps } = fakeDeps({
      onImplausibleValues: async (_u, rejected) => {
        reported.push(...rejected)
      },
    })

    await ingest(
      batch({
        samples: [hrv(900), hrv(0.5, { source_key: 'apple_health.watch' })],
        sources: [{ kind: 'phone', name: 'Synthetic phone', source_key: PHONE }],
      }),
      deps,
    )

    expect(reported.map((x) => x.origin)).toEqual(['Synthetic phone', 'apple_health.watch'])
  })

  test('a batch with nothing past the limits reports nothing', async () => {
    let called = false
    const { deps, r } = fakeDeps({
      onImplausibleValues: async () => {
        called = true
      },
    })

    await ingest(batch({ samples: [hrv(40)], sleep_sessions: [sleepSession()] }), deps)

    expect(called).toBe(false)
    expect(stagesOf(r.activities[0])).toEqual([4, 1, 5, 6])
  })
})
