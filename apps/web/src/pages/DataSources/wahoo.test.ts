import type { ProviderSyncStatus } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { wahooHistoryText, wahooHoldUntil } from './wahoo'

describe('wahooHoldUntil', () => {
  const now = new Date('2026-06-01T12:00:00Z')
  const state = (retry_after: string | null): ProviderSyncStatus => ({
    error_message: null,
    last_sync_time: null,
    provider: 'wahoo',
    retry_after,
    status: 'idle',
  })

  test('is the rate-limit hold while it lies ahead', () => {
    expect(wahooHoldUntil([state('2026-06-01T12:30:00Z')], now)).toEqual(new Date('2026-06-01T12:30:00Z'))
  })

  test('is null without a hold, or once it has passed', () => {
    expect(wahooHoldUntil(undefined, now)).toBeNull()
    expect(wahooHoldUntil([state(null)], now)).toBeNull()
    expect(wahooHoldUntil([state('2026-06-01T11:00:00Z')], now)).toBeNull()
  })
})

describe('wahooHistoryText', () => {
  test('says nothing once the history is complete, or when the server does not say', () => {
    expect(wahooHistoryText(true, 12)).toBeNull()
    expect(wahooHistoryText(undefined, undefined)).toBeNull()
  })

  test('counts the pages done while the history is still listed', () => {
    expect(wahooHistoryText(false, 1)).toBe('History: not listed yet; the next syncs go through it.')
    expect(wahooHistoryText(false, 2)).toBe('History: 1 page imported, continuing.')
    expect(wahooHistoryText(false, 5)).toBe('History: 4 pages imported, continuing.')
  })
})
