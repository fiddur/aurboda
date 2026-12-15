/**
 * When each account's session tokens start being valid, for the accounts that ended their other
 * sessions (a password reset or change). Held in memory so the auth path checks it without a query
 * per request: loaded at startup, set in-process when a password changes, and reloaded
 * periodically so an instance overlapping a deploy learns of changes made by the other one.
 */

export const SESSIONS_VALID_FROM_REFRESH_MS = 2 * 60_000

export interface SessionsValidFrom {
  get: (username: string) => Date | null
  set: (username: string, at: Date) => void
  /** Replaces the map with the stored times, keeping a later local one. Throws when they cannot be read. */
  load: () => Promise<void>
  /** `load`, but a failure is logged and keeps the map. */
  refresh: () => Promise<void>
  /** Refreshes every `intervalMs` until the returned function is called. */
  startRefreshing: (intervalMs?: number) => () => void
}

export interface SessionsValidFromDeps {
  list: () => Promise<{ username: string; sessions_valid_from: Date }[]>
  setInterval?: (fn: () => void, ms: number) => { unref?: () => void }
  clearInterval?: (handle: unknown) => void
}

const later = (a: Date | undefined, b: Date): Date => (a && a.getTime() > b.getTime() ? a : b)

export const createSessionsValidFrom = ({
  list,
  setInterval: schedule = setInterval,
  clearInterval: cancel = clearInterval as (handle: unknown) => void,
}: SessionsValidFromDeps): SessionsValidFrom => {
  let times = new Map<string, Date>()
  const local = new Map<string, Date>()

  const load = async () => {
    const loaded = new Map<string, Date>()
    for (const row of await list()) loaded.set(row.username, row.sessions_valid_from)
    for (const [username, at] of local) loaded.set(username, later(loaded.get(username), at))
    times = loaded
  }

  const refresh = async () => {
    try {
      await load()
    } catch (error) {
      console.error('⚠️ Failed to load session valid-from times:', error)
    }
  }

  return {
    get: (username) => times.get(username) ?? null,
    load,
    refresh,
    set: (username, at) => {
      local.set(username, later(local.get(username), at))
      times.set(username, later(times.get(username), at))
    },
    startRefreshing: (intervalMs = SESSIONS_VALID_FROM_REFRESH_MS) => {
      const handle = schedule(() => void refresh(), intervalMs)
      handle.unref?.()
      return () => cancel(handle)
    },
  }
}
