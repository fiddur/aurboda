import { describe, expect, test } from 'vitest'

import { isRunning, lastImportText, retryNote, runLine, runningNotice, runSummary } from './runSummary'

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

describe('lastImportText', () => {
  const now = new Date('2026-12-01T12:00:00Z')
  const run = {
    counts: { ...counts, imported: 12 },
    created_at: '2026-12-01T11:00:00Z',
    id: 'r1',
    status: 'completed' as const,
    updated_at: '2026-12-01T11:58:00Z',
  }
  const date = new Date(run.created_at).toLocaleDateString()
  const elsewhere = new Map()

  test('says when the last import was and how it went', () => {
    expect(lastImportText(run, now, elsewhere)).toBe(`Last import ${date}: 12 imported`)
  })

  test('says that an import is running, and how far it is', () => {
    expect(lastImportText({ ...run, status: 'open' }, now, elsewhere)).toBe('Import running: 12 imported')
    expect(lastImportText({ ...run, counts, status: 'open' }, now, elsewhere)).toBe('Import running')
  })

  test('an open import that nothing came in for lately is not running', () => {
    const left = { ...run, status: 'open' as const, updated_at: '2026-12-01T11:30:00Z' }
    expect(isRunning(left, now, elsewhere)).toBe(false)
    expect(lastImportText(left, now, elsewhere)).toBe(`Last import ${date}: 12 imported (not finished)`)
  })

  test('an open import this tab started is running for as long as the tab says so', () => {
    const open = { ...run, status: 'open' as const }
    expect(lastImportText(open, now, new Map([['r1', 'stopped']]))).toBe(
      `Last import ${date}: 12 imported (not finished)`,
    )
    const largeFile = { ...open, updated_at: '2026-12-01T11:30:00Z' }
    expect(isRunning(largeFile, now, new Map([['r1', 'running']]))).toBe(true)
    expect(isRunning(run, now, new Map([['r1', 'running']]))).toBe(false)
  })

  test('says Failed when nothing got through', () => {
    expect(lastImportText({ ...run, counts: { ...counts, failed: 3, skipped: 1 } }, now, elsewhere)).toBe(
      `Failed ${date}: 1 skipped, 3 failed`,
    )
    expect(lastImportText({ ...run, counts: { ...counts, failed: 3, imported: 1 } }, now, elsewhere)).toBe(
      `Last import ${date}: 1 imported, 3 failed`,
    )
  })
})

describe('runLine', () => {
  const now = new Date('2026-12-01T12:00:00Z')
  const run = {
    counts: { ...counts, imported: 12 },
    id: 'r1',
    status: 'open' as const,
    updated_at: '2026-12-01T11:58:00Z',
  }

  test('says that a run is running rather than that it did not finish', () => {
    expect(runLine(run, now, new Map())).toBe('12 imported (running)')
    expect(runLine({ ...run, counts }, now, new Map())).toBe('nothing yet (running)')
    expect(runLine(run, now, new Map([['r1', 'stopped']]))).toBe('12 imported (not finished)')
    expect(runLine({ ...run, status: 'completed' }, now, new Map())).toBe('12 imported')
  })
})

describe('runningNotice', () => {
  const stops = 'An import is running. Choosing a file stops it.'

  test('says that choosing a file stops the import that is running', () => {
    expect(runningNotice({ id: 'r1', source: 'strava' }, new Map())).toBe(stops)
    expect(runningNotice({ id: 'r1', source: 'activity_files' }, new Map([['r1', 'running']]))).toBe(stops)
  })

  test('leaves out the activity files a connected service may be importing', () => {
    expect(runningNotice({ id: 'r1', source: 'activity_files' }, new Map())).toBe(
      'An import is running. Choosing files stops it, unless it comes from Dropbox, Nextcloud or Wahoo.',
    )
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
