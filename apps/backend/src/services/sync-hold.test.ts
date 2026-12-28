import { describe, expect, it } from 'vitest'

import type { SyncState } from '../db/types.ts'

import {
  isRateLimited,
  isRefusedLately,
  isSyncedWithin,
  isWaitingAfterError,
  rateLimitedState,
} from './sync-hold.ts'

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

describe('isWaitingAfterError', () => {
  const until = new Date('2026-12-21T10:05:00Z')

  it('waits until the retry time of an error state', () => {
    const failed = state({ retry_after: until, status: 'error' })
    expect(isWaitingAfterError(failed, NOW)).toBe(true)
    expect(isWaitingAfterError(failed, until)).toBe(false)
  })

  it('does not wait for another status or without a retry time', () => {
    expect(isWaitingAfterError(null, NOW)).toBe(false)
    expect(isWaitingAfterError(state({ retry_after: until, status: 'rate_limited' }), NOW)).toBe(false)
    expect(isWaitingAfterError(state({ status: 'error' }), NOW)).toBe(false)
  })
})

describe('isRefusedLately', () => {
  const refusedAt = new Date('2026-12-01T00:00:00Z')

  it('holds for six hours after the last refused try, however old the refusal is', () => {
    const tried = (iso: string) =>
      state({ auth_failed_at: refusedAt, status: 'error', updated_at: new Date(iso) })
    expect(isRefusedLately(tried('2026-12-21T04:01:00Z'), NOW)).toBe(true)
    expect(isRefusedLately(tried('2026-12-21T04:00:00Z'), NOW)).toBe(false)
  })

  it('does not hold without a refusal', () => {
    expect(isRefusedLately(null, NOW)).toBe(false)
    expect(isRefusedLately(state({ status: 'error', updated_at: NOW }), NOW)).toBe(false)
  })
})

describe('isSyncedWithin', () => {
  it('compares the last successful sync with the interval', () => {
    const synced = state({ last_sync_time: new Date('2026-12-21T09:30:00Z') })
    expect(isSyncedWithin(synced, 31, NOW)).toBe(true)
    expect(isSyncedWithin(synced, 30, NOW)).toBe(false)
    expect(isSyncedWithin(state({}), 30, NOW)).toBe(false)
    expect(isSyncedWithin(null, 30, NOW)).toBe(false)
  })
})
