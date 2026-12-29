import type { AuthState } from './auth'

export interface SessionCheckDeps {
  current: () => AuthState
  /** What this browser has stored, which another tab may have changed. */
  stored: () => AuthState
  /** Takes over the newer session of the same account that another tab stored. */
  adopt: (state: AuthState) => void
  /** Resolves to the HTTP status of an authenticated request with `token`; rejects on a network error. */
  probe: (token: string) => Promise<number>
  /** The session has ended, and this browser has no newer one of the same account. */
  leave: () => void
  embedded: () => boolean
}

/**
 * Called with the Authorization header of a request the server answered 401. Several routes
 * answer 401 for reasons that are not about the session (a wrong current password, a Garmin
 * sign-in), so it probes before it leaves, one probe at a time. In the Android app the app
 * checks for itself.
 */
export const createSessionCheck = ({ current, stored, adopt, probe, leave, embedded }: SessionCheckDeps) => {
  let probing: Promise<void> | null = null

  const adoptNewer = (refused: string): boolean => {
    const saved = stored()
    if (!saved.token || saved.token === refused || saved.user !== current().user) return false
    adopt(saved)
    return true
  }

  return (refusedAuthorization: unknown): void => {
    if (embedded()) return
    const { token } = current()
    if (!token || refusedAuthorization !== `Bearer ${token}`) return
    if (adoptNewer(token) || probing) return
    probing = probe(token)
      .then((status) => {
        if (status === 401 && current().token === token && !adoptNewer(token)) leave()
      })
      .catch(() => {})
      .finally(() => {
        probing = null
      })
  }
}
