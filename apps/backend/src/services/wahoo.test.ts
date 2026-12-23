import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../db/index.ts'
import type { WahooSyncResult } from '../integrations/wahoo/sync.ts'

import { createWahooService, type WahooServiceDeps } from './wahoo.ts'

const done: WahooSyncResult = {
  status: 'success',
  workouts_failed: 0,
  workouts_found: 0,
  workouts_imported: 0,
  workouts_without_file: 0,
}

const setup = ({
  connected = true,
  states = [] as SyncState[],
  runPass = vi.fn(async () => done) as WahooServiceDeps['runPass'],
} = {}) => {
  const deps: WahooServiceDeps = {
    client: {
      disconnect: vi.fn(async () => {}),
      isConnected: vi.fn(async () => connected),
    },
    deleteHistory: vi.fn(async () => {}),
    deleteUserMapping: vi.fn(async () => true),
    getVisibleSyncStates: vi.fn(async () => states),
    resetSyncState: vi.fn(async () => {}),
    runPass,
  }
  return { deps, service: createWahooService(deps) }
}

describe('startSync', () => {
  test('starts a pass in the background', async () => {
    const { deps, service } = setup()
    expect(await service.startSync('alice')).toBe('syncing')
    expect(deps.runPass).toHaveBeenCalledWith('alice')
  })

  test('answers not_connected without a grant', async () => {
    const { deps, service } = setup({ connected: false })
    expect(await service.startSync('alice')).toBe('not_connected')
    expect(deps.runPass).not.toHaveBeenCalled()
  })

  test('answers already_syncing while a pass of this instance runs', async () => {
    let finish: (result: WahooSyncResult) => void = () => {}
    const runPass = vi.fn(() => new Promise<WahooSyncResult>((resolve) => (finish = resolve)))
    const { service } = setup({ runPass })
    expect(await service.startSync('alice')).toBe('syncing')
    expect(await service.startSync('alice')).toBe('already_syncing')
    expect(await service.syncNow('alice')).toBeNull()
    finish(done)
    await Promise.resolve()
    await Promise.resolve()
    expect(await service.startSync('alice')).toBe('syncing')
  })

  test('answers already_syncing while the sync state says syncing', async () => {
    const { service } = setup({ states: [{ data_type: 'workouts', provider: 'wahoo', status: 'syncing' }] })
    expect(await service.startSync('alice')).toBe('already_syncing')
  })
})

test('disconnect revokes and forgets the mapping, the sync state and the history position', async () => {
  const { deps, service } = setup()
  await service.disconnect('alice')
  expect(deps.client.disconnect).toHaveBeenCalledWith('alice')
  expect(deps.deleteUserMapping).toHaveBeenCalledWith('alice')
  expect(deps.resetSyncState).toHaveBeenCalledWith('alice')
  expect(deps.deleteHistory).toHaveBeenCalledWith('alice')
})
