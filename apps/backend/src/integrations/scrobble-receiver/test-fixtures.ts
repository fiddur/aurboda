import type { Scrobble } from '../../services/scrobbles.ts'
import type { ScrobbleReceiverDeps } from './receive.ts'

export const TOKEN = 'aur_pat_valid-token-for-tests'
export const NOW = new Date('2026-12-15T12:00:00Z')

export const fakeReceiverDeps = (overrides: Partial<ScrobbleReceiverDeps> = {}) => {
  const stored: { user: string; scrobbles: Scrobble[] }[] = []
  const notified: { user: string; start: Date; end: Date }[] = []
  const deps: ScrobbleReceiverDeps = {
    now: () => NOW,
    onActivitySynced: (user, _type, start, end) => notified.push({ end, start, user }),
    listScrobbles: async () => [],
    readOnlyRefusal: async () => null,
    resolveApiToken: async (token) => (token === TOKEN ? 'alice' : null),
    scrobbleSpan: async () => ({ count: 0, latest: null, oldest: null }),
    storeScrobbles: async (user, scrobbles) => {
      stored.push({ scrobbles, user })
      return { stored: scrobbles.length }
    },
    ...overrides,
  }
  return { deps, notified, stored }
}

export const READ_ONLY = async () => ({ error: 'Your plan has expired', payment_url: null })
