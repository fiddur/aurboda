export interface SessionCheckDeps {
  currentToken: () => string | undefined
  /** The token another tab of this browser stored, if any. */
  storedToken: () => string | undefined
  adopt: (token: string) => void
  /** Resolves to the HTTP status of an authenticated request with `token`; rejects on a network error. */
  probe: (token: string) => Promise<number>
  signOut: () => void
  embedded: () => boolean
}

/**
 * Called with the Authorization header of a request the server answered 401. Several routes
 * answer 401 for reasons that are not about the session (a wrong current password, a Garmin
 * sign-in), so it probes before it signs out, one probe at a time. In the Android app the app
 * checks for itself.
 */
export const createSessionCheck = ({
  currentToken,
  storedToken,
  adopt,
  probe,
  signOut,
  embedded,
}: SessionCheckDeps) => {
  let probing: Promise<void> | null = null

  return (refusedAuthorization: unknown): void => {
    if (embedded()) return
    const token = currentToken()
    if (!token || refusedAuthorization !== `Bearer ${token}`) return
    const stored = storedToken()
    if (stored && stored !== token) {
      adopt(stored)
      return
    }
    if (probing) return
    probing = probe(token)
      .then((status) => {
        if (status === 401 && currentToken() === token) signOut()
      })
      .catch(() => {})
      .finally(() => {
        probing = null
      })
  }
}
