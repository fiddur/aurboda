import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteHealthBridgeStreamSamples,
  deleteHealthBridgeStreamSamplesAt,
  getHealthBridgeStreamSamples,
  upsertHealthBridgeStreamSamples,
} from './health-bridge-stream-samples.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Health Bridge stream samples', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const at = (iso: string) => new Date(`2026-01-01T${iso}Z`)

  test('are written once per id, the last of a batch and a later write winning, and read back by id', async () => {
    const user = getTestUser()
    await upsertHealthBridgeStreamSamples(user, [
      { external_id: 'hk-hr-1', metric: 'heart_rate', time: at('07:00:00') },
      { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:01:00') },
      { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:02:00') },
      { external_id: 'hk-spo2-1', metric: 'spo2', time: at('07:00:00') },
    ])
    await upsertHealthBridgeStreamSamples(user, [
      { external_id: 'hk-spo2-1', metric: 'spo2', time: at('07:03:00') },
    ])
    await upsertHealthBridgeStreamSamples(user, [])

    expect(await getHealthBridgeStreamSamples(user, ['hk-hr-1', 'hk-hr-2', 'hk-spo2-1', 'hk-never'])).toEqual(
      [
        { external_id: 'hk-hr-1', metric: 'heart_rate', time: at('07:00:00') },
        { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:02:00') },
        { external_id: 'hk-spo2-1', metric: 'spo2', time: at('07:03:00') },
      ],
    )
    expect(await getHealthBridgeStreamSamples(user, [])).toEqual([])
  })

  test('are deleted by id', async () => {
    const user = getTestUser()
    await upsertHealthBridgeStreamSamples(user, [
      { external_id: 'hk-hr-1', metric: 'heart_rate', time: at('07:00:00') },
      { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:01:00') },
    ])
    expect(await deleteHealthBridgeStreamSamples(user, ['hk-hr-1', 'hk-never'])).toBe(1)
    expect(await deleteHealthBridgeStreamSamples(user, [])).toBe(0)
    expect(await getHealthBridgeStreamSamples(user, ['hk-hr-1', 'hk-hr-2'])).toEqual([
      { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:01:00') },
    ])
  })

  test('are deleted by the metric and time of their point, all samples written as it', async () => {
    const user = getTestUser()
    await upsertHealthBridgeStreamSamples(user, [
      { external_id: 'hk-hr-1', metric: 'heart_rate', time: at('07:00:00') },
      { external_id: 'hk-hr-2', metric: 'heart_rate', time: at('07:00:00') },
      { external_id: 'hk-hr-3', metric: 'heart_rate', time: at('07:01:00') },
      { external_id: 'hk-spo2-1', metric: 'spo2', time: at('07:00:00') },
    ])
    expect(await deleteHealthBridgeStreamSamplesAt(user, 'heart_rate', at('07:00:00'))).toBe(2)
    expect(await deleteHealthBridgeStreamSamplesAt(user, 'heart_rate', at('08:00:00'))).toBe(0)
    expect(await getHealthBridgeStreamSamples(user, ['hk-hr-1', 'hk-hr-2', 'hk-hr-3', 'hk-spo2-1'])).toEqual([
      { external_id: 'hk-spo2-1', metric: 'spo2', time: at('07:00:00') },
      { external_id: 'hk-hr-3', metric: 'heart_rate', time: at('07:01:00') },
    ])
  })
})
