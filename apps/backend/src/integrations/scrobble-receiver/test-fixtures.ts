import type { Scrobble } from '../../services/scrobbles.ts'
import type { ScrobbleReceiverDeps } from './receive.ts'

import { createTestApiTokenAuth } from '../../test/fake-api-tokens-db.ts'

export const TOKEN = 'aur_pat_valid-token-for-tests'
export const SCROBBLER_TOKEN = 'aur_pat_for-scrobbles-only'
export const OTHER_SOURCE_TOKEN = 'aur_pat_for-owntracks-only'
export const EXPIRED_TOKEN = 'aur_pat_expired'
export const NOW = new Date('2026-12-15T12:00:00Z')

export const fakeReceiverDeps = (overrides: Partial<ScrobbleReceiverDeps> = {}) => {
  const stored: { user: string; scrobbles: Scrobble[] }[] = []
  const notified: { user: string; start: Date; end: Date }[] = []
  const { apiTokenAuth, calls } = createTestApiTokenAuth([
    { token: TOKEN, username: 'alice' },
    { scopes: ['source:scrobbles'], token: SCROBBLER_TOKEN, username: 'alice' },
    { scopes: ['source:owntracks'], token: OTHER_SOURCE_TOKEN, username: 'alice' },
    { expires_at: new Date(0), scopes: ['source:scrobbles'], token: EXPIRED_TOKEN, username: 'alice' },
  ])
  const deps: ScrobbleReceiverDeps = {
    authorizeApiToken: apiTokenAuth.authorize,
    now: () => NOW,
    onActivitySynced: (user, _type, start, end) => notified.push({ end, start, user }),
    listScrobbles: async () => [],
    readOnlyRefusal: async () => null,
    scrobbleSpan: async () => ({ count: 0, latest: null, oldest: null }),
    storeScrobbles: async (user, scrobbles) => {
      stored.push({ scrobbles, user })
      return { stored: scrobbles.length }
    },
    ...overrides,
  }
  return { deps, notified, stored, tokenUses: calls.recorded }
}

export const READ_ONLY = async () => ({ error: 'Your plan has expired', payment_url: null })
