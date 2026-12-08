import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getAllSyncStates, getSyncState, setSyncHistory, upsertSyncState } from './sync-state.ts'

const CONTAINER_TIMEOUT = 120_000

describe('sync state history', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a new row has no history; setSyncHistory sets and clears it, and upsertSyncState keeps it', async () => {
    const user = getTestUser()
    await upsertSyncState(user, { data_type: 'heartRate', provider: 'oura', status: 'syncing' })

    const fresh = await getSyncState(user, 'oura', 'heartRate')
    expect(fresh?.history_version).toBeUndefined()
    expect(fresh?.history_cursor).toBeUndefined()

    await setSyncHistory(user, 'oura', 'heartRate', {
      cursor: new Date('2024-06-01T12:00:00Z'),
      version: null,
    })
    await upsertSyncState(user, { data_type: 'heartRate', provider: 'oura', status: 'rate_limited' })
    expect(await getSyncState(user, 'oura', 'heartRate')).toMatchObject({
      history_cursor: new Date('2024-06-01T12:00:00Z'),
      status: 'rate_limited',
    })

    await setSyncHistory(user, 'oura', 'heartRate', { cursor: null, version: 1 })
    await upsertSyncState(user, {
      data_type: 'heartRate',
      last_sync_time: new Date('2025-01-01T00:00:00Z'),
      provider: 'oura',
      status: 'idle',
    })
    const finished = await getSyncState(user, 'oura', 'heartRate')
    expect(finished?.history_version).toBe(1)
    expect(finished?.history_cursor).toBeUndefined()
    expect(finished?.status).toBe('idle')
  })

  test('setSyncHistory touches only its own row', async () => {
    const user = getTestUser()
    await upsertSyncState(user, { data_type: 'sleep', provider: 'oura', status: 'idle' })
    await upsertSyncState(user, { data_type: 'tags', provider: 'oura', status: 'idle' })

    await setSyncHistory(user, 'oura', 'sleep', { cursor: null, version: 1 })

    expect((await getSyncState(user, 'oura', 'sleep'))?.history_version).toBe(1)
    expect((await getSyncState(user, 'oura', 'tags'))?.history_version).toBeUndefined()
    expect(
      (await getAllSyncStates(user, 'oura')).map((state) => [state.data_type, state.history_version]),
    ).toEqual([
      ['sleep', 1],
      ['tags', undefined],
    ])
  })
})
