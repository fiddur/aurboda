import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { measurementsQuerySchema, updateMeasurementBodySchema } from './measurements.ts'

describe('updateMeasurementBodySchema', () => {
  it('takes a new time, a new value or both, and refuses neither', () => {
    assert.ok(updateMeasurementBodySchema.safeParse({ new_value: 0 }).success)
    assert.ok(updateMeasurementBodySchema.safeParse({ new_time: '2026-01-15T08:00:00Z' }).success)
    assert.equal(updateMeasurementBodySchema.safeParse({}).success, false)
  })

  it('refuses a value that is not finite', () => {
    assert.equal(updateMeasurementBodySchema.safeParse({ new_value: Number.NaN }).success, false)
    assert.equal(updateMeasurementBodySchema.safeParse({ new_value: Infinity }).success, false)
  })
})

describe('measurementsQuerySchema', () => {
  it('reads limit from a query string and bounds it', () => {
    assert.equal(measurementsQuerySchema.parse({ limit: '20' }).limit, 20)
    assert.equal(measurementsQuerySchema.safeParse({ limit: '0' }).success, false)
    assert.equal(measurementsQuerySchema.safeParse({ limit: '201' }).success, false)
  })
})
