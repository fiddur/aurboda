import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../db/index.ts'

import { createBackgroundSync } from './background-sync.ts'

const setup = ({
  connected = true,
  states = [] as SyncState[],
  runPass = vi.fn(async () => 'done'),
} = {}) => {
  const deps = {
    dataTypes: ['files'],
    getVisibleSyncStates: vi.fn(async () => states),
    isConnected: vi.fn(async () => connected),
    provider: 'dropbox',
    runPass,
  }
  return { deps, sync: createBackgroundSync<string>(deps) }
}

describe('createBackgroundSync', () => {
  test('starts a pass in the background', async () => {
    const { deps, sync } = setup()
    expect(await sync.startSync('alice')).toBe('syncing')
    expect(deps.runPass).toHaveBeenCalledWith('alice')
  })

  test('answers not_connected without a grant', async () => {
    const { deps, sync } = setup({ connected: false })
    expect(await sync.startSync('alice')).toBe('not_connected')
    expect(deps.runPass).not.toHaveBeenCalled()
  })

  test('runs one pass per user at a time, and another once it ended', async () => {
    let finish: (result: string) => void = () => {}
    const runPass = vi
      .fn(async () => 'again')
      .mockImplementationOnce(() => new Promise<string>((resolve) => (finish = resolve)))
    const { sync } = setup({ runPass })
    expect(await sync.startSync('alice')).toBe('syncing')
    expect(await sync.startSync('alice')).toBe('already_syncing')
    expect(await sync.syncNow('alice')).toBeNull()
    expect(await sync.isSyncing('bob')).toBe(false)
    finish('done')
    await Promise.resolve()
    await Promise.resolve()
    expect(await sync.syncNow('alice')).toBe('again')
  })

  test('answers already_syncing while the sync state of its data type says syncing', async () => {
    const syncing: SyncState = { data_type: 'files', provider: 'dropbox', status: 'syncing' }
    expect(await setup({ states: [syncing] }).sync.startSync('alice')).toBe('already_syncing')
    const other: SyncState = { ...syncing, data_type: 'other' }
    expect(await setup({ states: [other] }).sync.startSync('alice')).toBe('syncing')
  })

  test('a failed background pass is swallowed and frees the user', async () => {
    const runPass = vi.fn(async () => {
      throw new Error('boom')
    })
    const { sync } = setup({ runPass })
    expect(await sync.startSync('alice')).toBe('syncing')
    await Promise.resolve()
    await Promise.resolve()
    expect(await sync.isSyncing('alice')).toBe(false)
  })
})
