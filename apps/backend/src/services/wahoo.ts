import type { SyncState } from '../db/index.ts'
import type { WahooClient } from '../integrations/wahoo/client.ts'
import type { WahooSyncResult } from '../integrations/wahoo/sync.ts'

import { WAHOO_PROVIDER } from '../integrations/wahoo/client.ts'
import { WAHOO_DATA_TYPE } from '../integrations/wahoo/sync.ts'
import { createBackgroundSync } from './background-sync.ts'

export interface WahooServiceDeps {
  client: Pick<WahooClient, 'disconnect' | 'isConnected'>
  /** One pass over the workouts (`syncWahooWorkouts` with its deps). */
  runPass: (user: string) => Promise<WahooSyncResult>
  /** `resetProviderSyncState(user, 'wahoo')`: forgets the sync state, keeps the settled workouts. */
  resetSyncState: (user: string) => Promise<void>
  /** Forgets how far the history listing got, so a reconnected account is walked from the start. */
  deleteHistory: (user: string) => Promise<void>
  /** Drops the Wahoo user mapping, so webhook events for that account no longer reach the user. */
  deleteUserMapping: (user: string) => Promise<unknown>
  /** The sync states as the status routes show them, a stale `syncing` already read as idle. */
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
}

export const createWahooService = (deps: WahooServiceDeps) => {
  const sync = createBackgroundSync({
    dataTypes: [WAHOO_DATA_TYPE],
    getVisibleSyncStates: deps.getVisibleSyncStates,
    isConnected: (user) => deps.client.isConnected(user),
    provider: WAHOO_PROVIDER,
    runPass: deps.runPass,
  })

  return {
    startSync: sync.startSync,
    syncNow: sync.syncNow,

    isConnected: (user: string) => deps.client.isConnected(user),

    async disconnect(user: string): Promise<void> {
      await deps.client.disconnect(user)
      await deps.deleteUserMapping(user)
      await deps.resetSyncState(user)
      await deps.deleteHistory(user)
    },
  }
}

export type WahooService = ReturnType<typeof createWahooService>
