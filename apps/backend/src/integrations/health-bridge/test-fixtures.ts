import type {
  HealthBridgeBatch,
  HealthBridgeBatchSample,
  HealthBridgeBatchSleepSession,
  HealthBridgeBatchWorkout,
} from '@aurboda/api-spec'

export const SYNTHETIC_INSTALLATION = '6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c'
export const PHONE = 'apple_health.phone'

export const sample = (overrides: Partial<HealthBridgeBatchSample> = {}): HealthBridgeBatchSample => ({
  client_record_id: 'hk-sample-1',
  end_time: '2026-01-01T07:00:00Z',
  metadata: { sample_kind: 'raw_quantity' },
  source_key: PHONE,
  start_time: '2026-01-01T07:00:00Z',
  type_code: 'heart_rate',
  unit: 'bpm',
  value: 61,
  ...overrides,
})

export const dailySteps = (
  day: string,
  value: number,
  timezone = 'Europe/Stockholm',
): HealthBridgeBatchSample =>
  sample({
    client_record_id: `hk-daily-activity-steps-${day.replaceAll('-', '')}`,
    end_time: `${day}T22:00:00Z`,
    metadata: { calendar_day: day, sample_kind: 'daily_aggregate', time_zone_identifier: timezone },
    start_time: `${day}T00:00:00Z`,
    type_code: 'steps',
    unit: 'count',
    value,
  })

export const dailyEnergy = (
  typeCode: 'energy' | 'active_energy' | 'basal_energy',
  day: string,
  value: number,
  timezone = 'Europe/Stockholm',
): HealthBridgeBatchSample => ({
  ...dailySteps(day, value, timezone),
  client_record_id: `hk-daily-${typeCode}-${day.replaceAll('-', '')}`,
  type_code: typeCode,
  unit: 'kcal',
})

export const dailyMinutes = (
  typeCode: 'stand_time' | 'exercise_time',
  day: string,
  value: number,
  timezone = 'Europe/Stockholm',
): HealthBridgeBatchSample => ({
  ...dailySteps(day, value, timezone),
  client_record_id: `hk-daily-${typeCode}-${day.replaceAll('-', '')}`,
  type_code: typeCode,
  unit: 'minutes',
})

export const workout = (overrides: Partial<HealthBridgeBatchWorkout> = {}): HealthBridgeBatchWorkout => ({
  client_record_id: 'hk-workout-1',
  duration_seconds: 1800,
  end_time: '2026-01-01T08:30:00Z',
  source_key: PHONE,
  start_time: '2026-01-01T08:00:00Z',
  workout_type: 'running',
  ...overrides,
})

export const sleepSession = (
  overrides: Partial<HealthBridgeBatchSleepSession> = {},
): HealthBridgeBatchSleepSession => ({
  client_record_id: 'hk-sleep-1',
  end_time: '2026-01-01T06:00:00Z',
  source_key: PHONE,
  stage_intervals: [
    { end_time: '2026-01-01T06:00:00Z', stage: 'in_bed', start_time: '2025-12-31T22:00:00Z' },
    { end_time: '2026-01-01T01:00:00Z', stage: 'core', start_time: '2025-12-31T22:30:00Z' },
    { end_time: '2026-01-01T01:30:00Z', stage: 'awake', start_time: '2026-01-01T01:00:00Z' },
    { end_time: '2026-01-01T03:00:00Z', stage: 'deep', start_time: '2026-01-01T01:30:00Z' },
    { end_time: '2026-01-01T05:30:00Z', stage: 'rem', start_time: '2026-01-01T03:00:00Z' },
  ],
  start_time: '2025-12-31T22:00:00Z',
  ...overrides,
})

const TYPES = [
  'heart_rate',
  'steps',
  'weight',
  'height',
  'blood_glucose',
  'active_energy',
  'body_mass_index',
  'distance_walking_running',
  'oxygen_saturation',
]

export const batch = (overrides: Partial<HealthBridgeBatch> = {}): HealthBridgeBatch => ({
  deleted_records: [],
  export_window: { end_time: '2026-01-02T09:00:00Z', start_time: '2025-12-31T00:00:00Z' },
  generated_at: '2026-01-02T09:00:00Z',
  health_types: TYPES.map((type_code) => ({
    aliases: [],
    category: 'synthetic',
    default_unit: 'unit',
    display_name: type_code,
    sensitivity: 'normal',
    type_code,
  })),
  samples: [],
  schema_id: 'health_bridge.batch.v1',
  schema_version: '1.0.0',
  sleep_sessions: [],
  sources: [{ kind: 'phone', name: 'Synthetic phone', source_key: PHONE }],
  sync: {
    cursors: [{ cursor_kind: 'anchored_step_sync', cursor_value: 'synthetic', source_key: PHONE }],
    sync_window: { end_time: '2026-01-02T09:00:00Z', start_time: '2025-12-31T00:00:00Z' },
  },
  workouts: [],
  ...overrides,
})
