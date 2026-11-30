import { describe, expect, test } from 'vitest'

import { runSummary } from './runSummary'

const counts = { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 }

describe('runSummary', () => {
  test('names the outcomes that happened', () => {
    expect(runSummary({ counts: { ...counts, duplicate: 3, imported: 12 }, status: 'completed' })).toBe(
      '12 imported, 3 already in Aurboda',
    )
  })

  test('counts activities already in Aurboda that the archive updated', () => {
    expect(
      runSummary({ counts: { ...counts, duplicate: 3, imported: 2, updated: 5 }, status: 'completed' }),
    ).toBe('2 imported, 5 updated, 3 already in Aurboda')
  })

  test('says when a run did not finish, or listed nothing', () => {
    expect(runSummary({ counts: { ...counts, indexed: 4 }, status: 'abandoned' })).toBe(
      '4 not imported yet (stopped before it finished)',
    )
    expect(runSummary({ counts, status: 'open' })).toBe('nothing listed (not finished)')
  })
})
