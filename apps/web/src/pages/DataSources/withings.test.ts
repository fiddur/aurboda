import { describe, expect, it } from 'vitest'

import { withingsSyncError } from './withings'

const counts = { groups_processed: 0, points_written: 0 }

describe('withingsSyncError', () => {
  it('is null for a sync that succeeded', () => {
    expect(withingsSyncError({ result: { ...counts, status: 'success' }, success: true })).toBeNull()
  })

  it("is the result's error for one that failed", () => {
    expect(
      withingsSyncError({
        result: { ...counts, error: 'Withings said no', status: 'error' },
        success: false,
      }),
    ).toBe('Withings said no')
  })

  it.each(['rate_limited', 'skipped'] as const)('says when to try again for a %s one', (status) => {
    const retry_after = '2026-12-01T10:10:00.000Z'
    expect(withingsSyncError({ result: { ...counts, retry_after, status }, success: false })).toContain(
      new Date(retry_after).toLocaleTimeString(),
    )
  })

  it('falls back to the error of an answer without a result', () => {
    expect(withingsSyncError({ error: 'Withings is not connected', success: false })).toBe(
      'Withings is not connected',
    )
    expect(withingsSyncError({ success: false })).toBe('Sync failed')
  })
})
