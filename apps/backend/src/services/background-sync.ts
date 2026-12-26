import type { SyncState } from '../db/index.ts'

export type BackgroundSyncStart = 'syncing' | 'not_connected' | 'already_syncing'

export interface BackgroundSyncDeps<Result> {
  provider: string
  /** The data types a pass syncs, each with a sync state of its own. */
  dataTypes: readonly string[]
  isConnected: (user: string) => Promise<boolean>
  runPass: (user: string) => Promise<Result>
  /** The sync states as the status routes show them, a stale `syncing` already read as idle. */
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
}

/**
 * At most one pass per user: one this process runs, or one another process marked `syncing` in the sync
 * state. `startSync` runs it in the background for the REST route, `syncNow` to its end for the scheduler.
 */
export const createBackgroundSync = <Result>(deps: BackgroundSyncDeps<Result>) => {
  const running = new Map<string, Promise<Result>>()

  const isSyncing = async (user: string): Promise<boolean> =>
    running.has(user) ||
    (await deps.getVisibleSyncStates(user, deps.provider)).some(
      (state) => deps.dataTypes.includes(state.data_type) && state.status === 'syncing',
    )

  const run = (user: string): Promise<Result> => {
    const pass = deps.runPass(user).finally(() => running.delete(user))
    running.set(user, pass)
    return pass
  }

  return {
    isSyncing,

    /** Starts a pass in the background unless one is running or the provider is not connected. */
    async startSync(user: string): Promise<BackgroundSyncStart> {
      if (!(await deps.isConnected(user))) return 'not_connected'
      if (await isSyncing(user)) return 'already_syncing'
      void run(user).catch(() => undefined)
      return 'syncing'
    },

    /** Runs a pass to its end; null when one is running already. */
    async syncNow(user: string): Promise<Result | null> {
      if (await isSyncing(user)) return null
      return run(user)
    },
  }
}
