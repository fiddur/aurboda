import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  clearSyncAuthFailures,
  getAllSyncStates,
  getSyncState,
  listSyncAuthFailures,
  setSyncHistory,
  upsertSyncState,
} from './sync-state.ts'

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

describe('sync state auth failures', () => {
  const t1 = new Date('2026-11-01T10:00:00Z')
  const t2 = new Date('2026-11-02T10:00:00Z')

  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('keeps the first refusal through later failing writes and clears it on a successful one', async () => {
    const user = getTestUser()
    const write = (status: 'error' | 'syncing' | 'rate_limited' | 'idle', auth_failed_at?: Date) =>
      upsertSyncState(user, { auth_failed_at, data_type: 'workouts', provider: 'gravl', status })

    await write('error', t1)
    expect((await getSyncState(user, 'gravl', 'workouts'))?.auth_failed_at).toEqual(t1)

    await write('error', t2)
    await write('syncing')
    await write('rate_limited')
    await write('error')
    expect((await getSyncState(user, 'gravl', 'workouts'))?.auth_failed_at).toEqual(t1)

    await write('idle')
    expect((await getSyncState(user, 'gravl', 'workouts'))?.auth_failed_at).toBeUndefined()

    await write('error', t2)
    expect((await getSyncState(user, 'gravl', 'workouts'))?.auth_failed_at).toEqual(t2)
  })

  test('a first write that succeeds has no refusal', async () => {
    const user = getTestUser()
    await upsertSyncState(user, { data_type: 'scrobbles', provider: 'lastfm', status: 'idle' })
    expect((await getSyncState(user, 'lastfm', 'scrobbles'))?.auth_failed_at).toBeUndefined()
  })

  test('listSyncAuthFailures lists only the rows with a refusal', async () => {
    const user = getTestUser()
    await upsertSyncState(user, {
      auth_failed_at: t1,
      data_type: 'workouts',
      provider: 'gravl',
      status: 'error',
    })
    await upsertSyncState(user, { data_type: 'scrobbles', provider: 'lastfm', status: 'error' })
    await upsertSyncState(user, { data_type: 'Work', provider: 'calendar', status: 'idle' })

    expect(await listSyncAuthFailures(user)).toEqual([
      { auth_failed_at: t1, data_type: 'workouts', provider: 'gravl' },
    ])
  })
  test('clearSyncAuthFailures clears the refusals of the named providers only', async () => {
    const user = getTestUser()
    const refuse = (provider: string, data_type: string) =>
      upsertSyncState(user, { auth_failed_at: t1, data_type, provider, status: 'error' })
    await refuse('rescuetime', 'productivity')
    await refuse('rescuetime', 'highlights')
    await refuse('lastfm', 'scrobbles')
    await refuse('gravl', 'workouts')

    await clearSyncAuthFailures(user, ['rescuetime', 'lastfm'])

    expect(await listSyncAuthFailures(user)).toEqual([
      { auth_failed_at: t1, data_type: 'workouts', provider: 'gravl' },
    ])
    expect((await getSyncState(user, 'rescuetime', 'productivity'))?.status).toBe('error')
  })

  test('clearSyncAuthFailures ends the wait after an error, but not a rate-limit hold', async () => {
    const user = getTestUser()
    const wait = { provider: 'calendar', retry_after: new Date('2030-01-01T00:00:00Z') }
    await upsertSyncState(user, { ...wait, auth_failed_at: t1, data_type: 'Work', status: 'error' })
    await upsertSyncState(user, { ...wait, data_type: 'Held', status: 'rate_limited' })

    await clearSyncAuthFailures(user, ['calendar'])

    expect((await getSyncState(user, 'calendar', 'Work'))?.retry_after).toBeUndefined()
    expect((await getSyncState(user, 'calendar', 'Held'))?.retry_after).toEqual(wait.retry_after)
  })
})
