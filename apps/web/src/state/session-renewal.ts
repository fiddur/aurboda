import type { AuthState } from './auth'

export const RENEW_AFTER_MS = 24 * 60 * 60_000
export const RENEWAL_CHECK_MS = 60 * 60_000

export interface SessionRenewalDeps {
  embedded: () => boolean
  current: () => AuthState
  /** What this browser has stored, which another tab may have changed. */
  stored: () => AuthState
  store: (state: AuthState) => void
  /** Swaps the token for a renewed one. A `401` reaches the session check through axios. */
  request: (token: string) => Promise<string>
  now: () => number
}

/** A time in the future is a clock that was set back since: due, or it could stay undue past the 30 days. */
export const isRenewalDue = ({ token, token_renewed_at: at }: AuthState, now: number): boolean =>
  !!token && (typeof at !== 'number' || at > now || now - at >= RENEW_AFTER_MS)

/**
 * Renews the session token once a day while the app is used, so it does not reach its 30 days. The
 * Android app renews the token it holds itself (`SessionRenewal.kt`), so embedded it does nothing.
 * One renewal at a time; a failed one waits for the next call.
 */
export const createSessionRenewal = ({
  embedded,
  current,
  stored,
  store,
  request,
  now,
}: SessionRenewalDeps): (() => Promise<void>) => {
  let running: Promise<void> | null = null

  /**
   * True when storage holds this tab's token, after taking over a newer one another tab stored.
   * False when another tab signed out or signed in to another account: storing a renewed token
   * would undo that.
   */
  const syncWithStorage = (): boolean => {
    const mine = current()
    const saved = stored()
    if (saved.token === mine.token) return true
    if (!saved.token || saved.user !== mine.user) return false
    store(saved)
    return true
  }

  const renewOnce = async (): Promise<void> => {
    if (!current().token || !syncWithStorage()) return
    const { token } = current()
    if (!token || !isRenewalDue(current(), now())) return
    let renewed: string
    try {
      renewed = await request(token)
    } catch {
      return
    }
    if (current().token !== token) return
    if (stored().token !== token) {
      syncWithStorage()
      return
    }
    store({ ...current(), token: renewed, token_renewed_at: now() })
  }

  const run = async (): Promise<void> => {
    let before: string | undefined
    do {
      before = current().token
      await renewOnce()
    } while (current().token !== before && isRenewalDue(current(), now()))
  }

  return () => {
    if (embedded()) return Promise.resolve()
    running ??= Promise.resolve()
      .then(run)
      .finally(() => {
        running = null
      })
    return running
  }
}
