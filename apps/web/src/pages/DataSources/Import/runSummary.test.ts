import { describe, expect, test } from 'vitest'

import { retryNote, runSummary } from './runSummary'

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

describe('retryNote', () => {
  const run = { counts }

  test('says that choosing the archive again retries a file that did not get through', () => {
    expect(retryNote(run, [{ outcome: 'skipped' }, { outcome: 'failed' }])).toBe(
      'Choose the same archive again to retry what failed.',
    )
  })

  test('and an item the server failed', () => {
    expect(retryNote({ counts: { ...counts, failed: 1 } }, [])).toBe(
      'Choose the same archive again to retry what failed.',
    )
  })

  test('says nothing when nothing failed', () => {
    expect(retryNote({ counts: { ...counts, imported: 4 } }, [{ outcome: 'skipped' }])).toBeNull()
  })
})
