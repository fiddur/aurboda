import { describe, expect, it } from 'vitest'

import type { SyncState } from '../db/types.ts'

import { isRateLimited, rateLimitedState } from './sync-hold.ts'

const NOW = new Date('2026-12-21T10:00:00Z')
const state = (overrides: Partial<SyncState>): SyncState => ({
  data_type: 'files',
  provider: 'dropbox',
  status: 'idle',
  ...overrides,
})

describe('isRateLimited', () => {
  it('holds while a rate_limited state names a later retry', () => {
    const held = state(rateLimitedState(new Date('2026-12-21T10:05:00Z'), 'Rate limited'))
    expect(isRateLimited(held, NOW)).toBe(true)
    expect(isRateLimited(held, new Date('2026-12-21T10:06:00Z'))).toBe(false)
  })

  it('does not hold for another status or without a retry time', () => {
    expect(isRateLimited(null, NOW)).toBe(false)
    expect(
      isRateLimited(state({ retry_after: new Date('2026-12-21T11:00:00Z'), status: 'error' }), NOW),
    ).toBe(false)
    expect(isRateLimited(state({ status: 'rate_limited' }), NOW)).toBe(false)
  })
})

describe('rateLimitedState', () => {
  it('records the hold and why', () => {
    const until = new Date('2026-12-21T10:05:00Z')
    expect(rateLimitedState(until, 'Rate limited by the API')).toEqual({
      error_message: 'Rate limited by the API',
      retry_after: until,
      status: 'rate_limited',
    })
  })
})
