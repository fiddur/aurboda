import { describe, expect, test, vi } from 'vitest'

import type { SyncState } from '../db/index.ts'

import {
  getSyncStatus,
  serializeSyncStatus,
  type SyncStatusDeps,
  syncStatusProviders,
} from './sync-status.ts'

const row = (provider: string): SyncState => ({ data_type: 'sleep', provider, status: 'idle' })

const fakeDeps = () =>
  ({
    getVisibleSyncStates: vi.fn(async (_user: string, provider: string) => [row(provider)]),
    getWahooHistory: vi.fn(async () => ({ complete: false, next_page: 4 })),
  }) satisfies SyncStatusDeps

const fakeQueue = () => ({ getStatus: vi.fn(async () => ({ active_count: 1, queued_count: 3 })) })

describe('getSyncStatus', () => {
  test('reads every provider for all, the default', async () => {
    const deps = fakeDeps()
    const status = await getSyncStatus('alice', undefined, undefined, deps)
    expect(Object.keys(status.states)).toEqual([...syncStatusProviders])
    expect(status.states.garmin).toEqual([row('garmin')])
    expect(deps.getVisibleSyncStates).toHaveBeenCalledTimes(syncStatusProviders.length)
    expect(deps.getVisibleSyncStates).toHaveBeenCalledWith('alice', 'home_assistant')
  })

  test('reads only the provider asked for', async () => {
    const deps = fakeDeps()
    const status = await getSyncStatus('alice', 'lastfm', undefined, deps)
    expect(status).toEqual({ states: { lastfm: [row('lastfm')] } })
    expect(deps.getVisibleSyncStates).toHaveBeenCalledOnce()
  })

  test('includes the strava queue for all', async () => {
    const queue = fakeQueue()
    const status = await getSyncStatus('alice', 'all', queue, fakeDeps())
    expect(status.strava_queue).toEqual({ active_count: 1, queued_count: 3 })
  })

  test('includes the strava queue for strava', async () => {
    const status = await getSyncStatus('alice', 'strava', fakeQueue(), fakeDeps())
    expect(status).toEqual({
      states: { strava: [row('strava')] },
      strava_queue: { active_count: 1, queued_count: 3 },
    })
  })

  test('leaves the strava queue out for another provider', async () => {
    const queue = fakeQueue()
    const status = await getSyncStatus('alice', 'oura', queue, fakeDeps())
    expect(status).toEqual({ states: { oura: [row('oura')] } })
    expect(queue.getStatus).not.toHaveBeenCalled()
  })

  test.each(['all', 'wahoo'] as const)('tells how far the Wahoo history is for %s', async (provider) => {
    const status = await getSyncStatus('alice', provider, undefined, fakeDeps())
    expect(status.wahoo_history).toEqual({ history_complete: false, history_next_page: 4 })
  })

  test('leaves the Wahoo history out of all for someone whose Wahoo has no sync states', async () => {
    const deps = {
      ...fakeDeps(),
      getVisibleSyncStates: vi.fn(async (_user: string, provider: string) =>
        provider === 'wahoo' ? [] : [row(provider)],
      ),
    }
    expect((await getSyncStatus('alice', 'all', undefined, deps)).wahoo_history).toBeUndefined()
    expect(deps.getWahooHistory).not.toHaveBeenCalled()
    expect((await getSyncStatus('alice', 'wahoo', undefined, deps)).wahoo_history).toBeDefined()
  })

  test('leaves the strava queue out when there is no queue', async () => {
    const status = await getSyncStatus('alice', 'strava', undefined, fakeDeps())
    expect(status).toEqual({ states: { strava: [row('strava')] } })
  })
})

describe('serializeSyncStatus', () => {
  test('writes times as ISO strings and keeps the queue', () => {
    const state: SyncState = {
      data_type: 'activities',
      error_message: 'rate limited',
      id: 'abc',
      last_sync_time: new Date('2026-11-30T10:00:00Z'),
      provider: 'strava',
      retry_after: new Date('2026-11-30T11:00:00Z'),
      status: 'rate_limited',
      sync_start_date: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-11-30T10:05:00Z'),
    }
    expect(
      serializeSyncStatus({
        states: { strava: [state] },
        strava_queue: { active_count: 0, queued_count: 2 },
      }),
    ).toEqual({
      states: {
        strava: [
          {
            data_type: 'activities',
            error_message: 'rate limited',
            id: 'abc',
            last_sync_time: '2026-11-30T10:00:00.000Z',
            provider: 'strava',
            retry_after: '2026-11-30T11:00:00.000Z',
            status: 'rate_limited',
            sync_start_date: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-11-30T10:05:00.000Z',
          },
        ],
      },
      strava_queue: { active_count: 0, queued_count: 2 },
      success: true,
    })
  })

  test('keeps the Wahoo history', () => {
    const wahoo_history = { history_complete: true, history_next_page: 9 }
    expect(serializeSyncStatus({ states: { wahoo: [] }, wahoo_history })).toEqual({
      states: { wahoo: [] },
      success: true,
      wahoo_history,
    })
  })

  test('omits the queue when there is none', () => {
    expect(serializeSyncStatus({ states: { lastfm: [] } })).toEqual({ states: { lastfm: [] }, success: true })
  })
})
