import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { healthBridgeBatchSchema } from './health-bridge.ts'

const batch = () => ({
  deleted_records: [
    {
      client_record_id: 'synthetic-deleted-1',
      deleted_at: '2026-01-02T08:00:00Z',
      record_family: 'sample',
      source_key: 'synthetic.phone',
    },
  ],
  export_window: { end_time: '2026-01-02T09:00:00Z', start_time: '2026-01-01T00:00:00Z' },
  generated_at: '2026-01-02T09:00:00.123Z',
  health_types: [
    {
      aliases: [],
      category: 'vitals',
      default_unit: 'bpm',
      display_name: 'Heart rate',
      sensitivity: 'normal',
      type_code: 'heart_rate',
    },
  ],
  samples: [
    {
      client_record_id: 'synthetic-hr-1',
      end_time: '2026-01-01T07:00:00Z',
      metadata: { sample_kind: 'raw_quantity' },
      source_key: 'synthetic.phone',
      start_time: '2026-01-01T07:00:00Z',
      type_code: 'heart_rate',
      unit: 'bpm',
      value: 61,
    },
  ],
  schema_id: 'health_bridge.batch.v1',
  schema_version: '1.2.0',
  sleep_sessions: [
    {
      client_record_id: 'synthetic-sleep-1',
      end_time: '2026-01-01T06:00:00Z',
      source_key: 'synthetic.phone',
      stage_intervals: [
        { end_time: '2026-01-01T05:00:00Z', stage: 'core', start_time: '2026-01-01T00:00:00Z' },
      ],
      start_time: '2025-12-31T23:00:00Z',
    },
  ],
  sources: [{ kind: 'phone', name: 'Synthetic phone', source_key: 'synthetic.phone' }],
  sync: {
    cursors: [{ cursor_kind: 'anchored_sleep_sync', cursor_value: '{}', source_key: 'synthetic.phone' }],
    sync_window: { end_time: '2026-01-02T09:00:00Z', start_time: '2026-01-01T00:00:00Z' },
  },
  workouts: [
    {
      client_record_id: 'synthetic-workout-1',
      duration_seconds: 1800,
      end_time: '2026-01-01T08:30:00Z',
      source_key: 'synthetic.phone',
      start_time: '2026-01-01T08:00:00Z',
      workout_type: 'running',
    },
  ],
})

type Batch = ReturnType<typeof batch>

const parses = (change: (b: Batch) => unknown) => {
  const b = batch()
  change(b)
  return healthBridgeBatchSchema.safeParse(b).success
}

describe('healthBridgeBatchSchema', () => {
  it('parses a valid synthetic batch', () => {
    const result = healthBridgeBatchSchema.safeParse(batch())
    assert.equal(result.success, true, JSON.stringify(result.error?.issues))
  })

  it('takes a phone sleep source named by an installation id in capitals', () => {
    assert.equal(
      parses((b) => {
        const key = 'apple_health.phone.6F1C2A4B-9D3E-4F5A-8B7C-1D2E3F4A5B6C'
        b.sources.push({ kind: 'phone', name: 'Phone', source_key: key })
        b.sleep_sessions[0].source_key = key
      }),
      true,
    )
  })

  it('ignores a key it does not know, at the top and in a record', () => {
    const b = batch()
    Object.assign(b, { extra: 1 })
    Object.assign(b.samples[0], { note: 'x' })
    const result = healthBridgeBatchSchema.safeParse(b)
    assert.equal(result.success, true)
    assert.equal('extra' in (result.data ?? {}), false)
    assert.equal('note' in (result.data?.samples[0] ?? {}), false)
  })

  it('refuses null for a key that may be omitted', () => {
    assert.equal(
      parses((b) => Object.assign(b.workouts[0], { energy_kcal: null })),
      false,
    )
    assert.equal(
      parses((b) => Object.assign(b.workouts[0], { energy_kcal: 250 })),
      true,
    )
  })

  it('refuses a timestamp that is not UTC with Z, or not a real time', () => {
    assert.equal(
      parses((b) => (b.generated_at = '2026-01-02T09:00:00+00:00')),
      false,
    )
    assert.equal(
      parses((b) => (b.generated_at = '2026-01-02 09:00:00Z')),
      false,
    )
    assert.equal(
      parses((b) => (b.generated_at = '2026-02-30T09:00:00Z')),
      false,
    )
  })

  it('refuses an end before its start', () => {
    assert.equal(
      parses((b) => (b.workouts[0].end_time = '2026-01-01T07:59:59Z')),
      false,
    )
    assert.equal(
      parses((b) => (b.export_window.end_time = '2025-12-31T00:00:00Z')),
      false,
    )
  })

  it('refuses a stage outside its session', () => {
    assert.equal(
      parses((b) => (b.sleep_sessions[0].stage_intervals[0].end_time = '2026-01-01T06:30:00Z')),
      false,
    )
  })

  it('takes a record of a source or a type the app listed in an earlier batch, and a sample without metadata', () => {
    assert.equal(
      parses((b) => (b.workouts[0].source_key = 'synthetic.watch')),
      true,
    )
    assert.equal(
      parses((b) => (b.samples[0].type_code = 'steps')),
      true,
    )
    assert.equal(
      parses((b) => {
        delete (b.samples[0] as { metadata?: unknown }).metadata
      }),
      true,
    )
    assert.equal(
      parses((b) => (b.workouts[0].workout_type = 'HKWorkoutActivityType84')),
      true,
    )
  })

  it('refuses a malformed id, a non-finite value and too many metadata keys', () => {
    assert.equal(
      parses((b) => (b.samples[0].client_record_id = 'other-1')),
      false,
    )
    assert.equal(
      parses((b) => (b.samples[0].value = Number.POSITIVE_INFINITY)),
      false,
    )
    assert.equal(
      parses((b) => {
        Object.assign(
          b.samples[0].metadata,
          Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, 'v'])),
        )
      }),
      false,
    )
  })

  it('needs a source and a health type', () => {
    assert.equal(
      parses((b) => (b.sources = [])),
      false,
    )
    assert.equal(
      parses((b) => {
        b.health_types = []
        b.samples = []
      }),
      false,
    )
  })
})
