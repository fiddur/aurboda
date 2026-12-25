import { describe, expect, test, vi } from 'vitest'

import type { ArchiveImportDeps } from './types.ts'

import { serverSideActivityFileImports } from './server-side.ts'
import { createUserTurns } from './user-turns.ts'

const NOW = new Date('2026-06-01T12:00:00Z')

describe('serverSideActivityFileImports', () => {
  const RUN_ID = '2b0a3f5e-8c4d-4e1a-9b6f-0a1b2c3d4e5f'
  const run = {
    counts: {},
    created_at: NOW,
    id: RUN_ID,
    source: 'activity_files',
    status: 'open',
    updated_at: NOW,
  }

  const deps = (overrides: Partial<ArchiveImportDeps['db']> = {}) =>
    ({
      db: {
        createRun: vi.fn(async () => run),
        getRun: vi.fn(async () => run),
        setItemOutcomes: vi.fn(async () => {}),
        ...overrides,
      },
      inFlight: {
        join: vi.fn(async (_key: string, work: () => Promise<unknown>) => ({
          done: true,
          value: await work(),
        })),
      },
      inUserTurn: createUserTurns(),
    }) as unknown as ArchiveImportDeps

  test('start opens an activity_files run of its origin', async () => {
    const d = deps()
    expect(await serverSideActivityFileImports(d).start('alice', 'dropbox')).toBe(RUN_ID)
    expect(d.db.createRun).toHaveBeenCalledWith('alice', 'activity_files', 'dropbox')
  })

  test('recordFailed stores a failed item', async () => {
    const d = deps()
    await serverSideActivityFileImports(d).recordFailed('alice', RUN_ID, 'dropbox:id:a', 'boom')
    expect(d.db.setItemOutcomes).toHaveBeenCalledWith('alice', RUN_ID, [
      { key: 'dropbox:id:a', message: 'boom', outcome: 'failed' },
    ])
  })

  test('importFile answers a closed run as runClosed', async () => {
    const d = deps({ getRun: vi.fn(async () => ({ ...run, status: 'abandoned' })) } as never)
    const result = await serverSideActivityFileImports(d).importFile(
      'alice',
      RUN_ID,
      '/a.fit',
      new Uint8Array([1]),
    )
    expect(result).toEqual({
      error: 'This import is no longer open; start a new one',
      ok: false,
      runClosed: true,
    })
  })

  test('importFile waits out a file still importing', async () => {
    const d = deps()
    const join = vi
      .fn()
      .mockResolvedValueOnce({ done: false })
      .mockResolvedValueOnce({
        done: true,
        value: { ok: true, value: { message: 'x', outcome: 'imported' } },
      })
    ;(d as unknown as { inFlight: { join: typeof join } }).inFlight.join = join
    const pause = vi.fn(async () => {})
    const result = await serverSideActivityFileImports(d, pause).importFile(
      'alice',
      RUN_ID,
      '/a.fit',
      new Uint8Array([1]),
    )
    expect(result).toEqual({ ok: true, outcome: 'imported' })
    expect(pause).toHaveBeenCalledWith(5000)
  })

  test('importFile gives up on a file that never finishes', async () => {
    const d = deps()
    const join = vi.fn(async () => ({ done: false }))
    ;(d as unknown as { inFlight: { join: typeof join } }).inFlight.join = join
    const pause = vi.fn(async () => {})
    const result = await serverSideActivityFileImports(d, pause).importFile(
      'alice',
      RUN_ID,
      '/a.fit',
      new Uint8Array([1]),
    )
    expect(result).toEqual({
      error: 'The import of this file did not finish',
      ok: false,
      runClosed: false,
    })
    expect(join).toHaveBeenCalledTimes(60)
    expect(pause).toHaveBeenCalledTimes(59)
  })

  test('complete stops asking about a run that stays open', async () => {
    const listIndexedItems = vi.fn(async () => [])
    const getRun = vi.fn(async () => ({ ...run, counts: { indexed: 1 } }))
    const d = deps({ getRun, listIndexedItems, updateRun: vi.fn(async () => {}) } as never)
    await serverSideActivityFileImports(d).complete('alice', RUN_ID)
    // Each round reads the run twice: to find it open, and to count what is left.
    expect(getRun).toHaveBeenCalledTimes(200)
    expect(d.db.updateRun).not.toHaveBeenCalled()
  })
})
