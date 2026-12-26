import { gzipSync } from 'node:zlib'
import { describe, expect, test, vi } from 'vitest'

import type { ArchiveImportDeps, ArchiveImportResult, FileOutcome } from './types.ts'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import { MAX_ACTIVITY_FILE_BYTES } from '../activity-files/parse.ts'
import { createInFlightWork } from './in-flight.ts'
import {
  ARCHIVE_IMPORT_NOT_FOUND,
  ARCHIVE_IMPORT_NOT_OPEN,
  ARCHIVE_IMPORT_STILL_WORKING,
  checkArchiveImportPaths,
  completeArchiveImport,
  getArchiveImport,
  importArchiveFile,
  listArchiveImportItems,
  listArchiveImports,
  listArchiveImportSources,
  startArchiveImport,
} from './index.ts'
import { MAX_ARCHIVE_FILES_IN_TURN } from './user-turns.ts'

const USER = 'alice'
const UNKNOWN = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
const CSV = 'Activity ID,Activity Date,Filename\n1,"Mar 4, 2019, 7:12:34 AM",activities/1.gpx\n'
const base64 = (text: string | Buffer) => Buffer.from(text).toString('base64')

describe('archive import service', () => {
  test('lists the sources', () => {
    expect(listArchiveImportSources().map((source) => source.id)).toEqual([
      'strava',
      'garmin',
      'google',
      'polar',
      'apple_health',
      'oura',
      'withings',
      'zero',
      'activity_files',
      'lastfm',
    ])
  })

  test('starts a run, abandoning the open one; gets and lists runs', async () => {
    const fake = fakeArchiveImport()
    const first = await startArchiveImport(USER, 'strava', fake.deps)
    const second = await startArchiveImport(USER, 'strava', fake.deps)

    expect(second).toMatchObject({
      counts: { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 },
      source: 'strava',
      status: 'open',
      warnings: [],
    })
    expect(typeof second.created_at).toBe('string')
    expect(await getArchiveImport(USER, first.id, fake.deps)).toMatchObject({
      ok: true,
      value: { status: 'abandoned' },
    })
    const runs = await listArchiveImports(USER, { limit: 20, source: 'strava' }, fake.deps)
    expect(runs.map((run) => run.id)).toEqual([second.id, first.id])
  })

  test('an unknown run is 404 everywhere', async () => {
    const { deps } = fakeArchiveImport()
    const notFound = { error: ARCHIVE_IMPORT_NOT_FOUND, ok: false, status: 404 }

    expect(await getArchiveImport(USER, UNKNOWN, deps)).toEqual(notFound)
    expect(await listArchiveImportItems(USER, UNKNOWN, { limit: 10 }, deps)).toEqual(notFound)
    expect(await checkArchiveImportPaths(USER, UNKNOWN, ['activities.csv'], deps)).toEqual(notFound)
    expect(
      await importArchiveFile(USER, UNKNOWN, { content_base64: '', path: 'activities.csv' }, deps),
    ).toEqual(notFound)
    expect(await completeArchiveImport(USER, UNKNOWN, deps)).toEqual(notFound)
    expect(await getArchiveImport(USER, 'not-a-uuid', deps)).toEqual(notFound)
  })

  test('a run that is not open is 409 for check, files and complete, but still readable', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)
    await completeArchiveImport(USER, run.id, deps)
    const notOpen = { error: ARCHIVE_IMPORT_NOT_OPEN, ok: false, status: 409 }

    expect(await checkArchiveImportPaths(USER, run.id, ['activities.csv'], deps)).toEqual(notOpen)
    expect(
      await importArchiveFile(USER, run.id, { content_base64: '', path: 'activities.csv' }, deps),
    ).toEqual(notOpen)
    expect(await completeArchiveImport(USER, run.id, deps)).toEqual(notOpen)
    expect(await getArchiveImport(USER, run.id, deps)).toMatchObject({
      ok: true,
      value: { status: 'completed' },
    })
  })

  test('check: index paths always, item paths when needed, other paths never', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)

    const before = await checkArchiveImportPaths(
      USER,
      run.id,
      ['activities.csv', 'activities/1.gpx', 'x.txt'],
      deps,
    )
    expect(before).toEqual({ ok: true, value: { needed: ['activities.csv'] } })

    await importArchiveFile(USER, run.id, { content_base64: base64(CSV), path: 'activities.csv' }, deps)
    const after = await checkArchiveImportPaths(
      USER,
      run.id,
      ['activities.csv', 'activities/1.gpx', 'x.txt'],
      deps,
    )
    expect(after).toEqual({ ok: true, value: { needed: ['activities.csv', 'activities/1.gpx'] } })
  })

  test('reads plain and gzipped content alike', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)

    const plain = await importArchiveFile(
      USER,
      run.id,
      { content_base64: base64(CSV), path: 'activities.csv' },
      deps,
    )
    const gzipped = await importArchiveFile(
      USER,
      run.id,
      { content_base64: base64(gzipSync(CSV)), encoding: 'gzip', path: 'activities.csv' },
      deps,
    )

    expect(plain).toMatchObject({ ok: true, value: { message: '1 activities listed', outcome: 'indexed' } })
    expect(gzipped).toMatchObject({ ok: true, value: { message: '1 activities listed', outcome: 'indexed' } })
  })

  test('refuses content that is not base64, or not gzip when it says so', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)

    expect(
      await importArchiveFile(USER, run.id, { content_base64: 'not base64!', path: 'activities.csv' }, deps),
    ).toMatchObject({ ok: false, status: 400 })
    expect(
      await importArchiveFile(
        USER,
        run.id,
        { content_base64: base64(CSV), encoding: 'gzip', path: 'activities.csv' },
        deps,
      ),
    ).toMatchObject({ ok: false, status: 400 })
  })

  test('refuses gzip that inflates past the size limit', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)
    const content_base64 = base64(gzipSync(Buffer.alloc(MAX_ACTIVITY_FILE_BYTES + 1)))

    expect(
      await importArchiveFile(
        USER,
        run.id,
        { content_base64, encoding: 'gzip', path: 'activities.csv' },
        deps,
      ),
    ).toEqual({
      error: 'content_base64 is not valid base64 of gzip within the size limit',
      ok: false,
      status: 400,
    })
  })

  test('inflates nothing for a run that is unknown or not open', async () => {
    const fake = fakeArchiveImport()
    const gunzip = vi.fn(fake.deps.gunzip)
    const deps = { ...fake.deps, gunzip }
    const run = await startArchiveImport(USER, 'strava', deps)
    await completeArchiveImport(USER, run.id, deps)
    const body = {
      content_base64: base64(gzipSync(CSV)),
      encoding: 'gzip' as const,
      path: 'activities.csv',
    }

    expect(await importArchiveFile(USER, UNKNOWN, body, deps)).toMatchObject({ ok: false, status: 404 })
    expect(await importArchiveFile(USER, run.id, body, deps)).toMatchObject({ ok: false, status: 409 })
    expect(gunzip).not.toHaveBeenCalled()
  })

  test('a file the import does not read is skipped without being recorded, and answers the run', async () => {
    const fake = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', fake.deps)

    const result = await importArchiveFile(
      USER,
      run.id,
      { content_base64: base64('x'), path: 'media/1.jpg' },
      fake.deps,
    )

    expect(result).toMatchObject({
      ok: true,
      value: {
        message: 'Not a file this import reads',
        outcome: 'skipped',
        path: 'media/1.jpg',
        run: { id: run.id },
      },
    })
    expect(fake.items(run.id)).toEqual([])
  })

  test('lists the items of a run by outcome', async () => {
    const { deps } = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'strava', deps)
    await importArchiveFile(USER, run.id, { content_base64: base64(CSV), path: 'activities.csv' }, deps)

    const items = await listArchiveImportItems(USER, run.id, { limit: 10, outcome: 'indexed' }, deps)

    expect(items).toMatchObject({ ok: true, value: [{ key: 'activities/1.gpx', outcome: 'indexed' }] })
    expect(await listArchiveImportItems(USER, run.id, { limit: 10, outcome: 'failed' }, deps)).toEqual({
      ok: true,
      value: [],
    })
  })

  describe('a file sent again while it is imported', () => {
    const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

    /** The real in-flight join, its budgets expiring when the test says; the Strava index write held until released. */
    const slowImport = () => {
      const fake = fakeArchiveImport()
      const budgets: (() => void)[] = []
      const inFlight = createInFlightWork<ArchiveImportResult<FileOutcome>>({
        answerWithinMs: 25_000,
        keepMs: 600_000,
        later: () => () => {},
        timer: () => {
          let expire!: () => void
          const expired = new Promise<false>((resolve) => {
            expire = () => resolve(false)
          })
          budgets.push(expire)
          return { cancel: () => {}, expired }
        },
      })
      const releases: (() => void)[] = []
      const upsertIndexItems = fake.deps.db.upsertIndexItems
      const writes: string[] = []
      const deps: ArchiveImportDeps = {
        ...fake.deps,
        db: {
          ...fake.deps.db,
          upsertIndexItems: async (...args) => {
            writes.push(args[1])
            await new Promise<void>((resolve) => releases.push(resolve))
            return upsertIndexItems(...args)
          },
        },
        inFlight,
      }
      return { budgets, deps, fake, releases, writes }
    }
    const index = { content_base64: base64(CSV), path: 'activities.csv' }

    test('answers 503 past the budget, does not import it twice, and answers the outcome once done', async () => {
      const { budgets, deps, releases, writes } = slowImport()
      const run = await startArchiveImport(USER, 'strava', deps)

      const first = importArchiveFile(USER, run.id, index, deps)
      await flush()
      budgets[0]()
      expect(await first).toEqual({
        error: ARCHIVE_IMPORT_STILL_WORKING,
        ok: false,
        retry_after_seconds: 5,
        status: 503,
      })

      const second = importArchiveFile(USER, run.id, index, deps)
      await flush()
      budgets[1]()
      expect(await second).toMatchObject({ ok: false, status: 503 })
      expect(writes).toEqual([run.id])

      releases[0]()
      await flush()
      const third = await importArchiveFile(USER, run.id, index, deps)
      expect(third).toMatchObject({
        ok: true,
        value: { outcome: 'indexed', path: 'activities.csv', run: { counts: { indexed: 1 }, id: run.id } },
      })
      expect(writes).toEqual([run.id])
    })

    test('a resend that joins in time gets the outcome without importing again', async () => {
      const { deps, releases, writes } = slowImport()
      const run = await startArchiveImport(USER, 'strava', deps)

      const first = importArchiveFile(USER, run.id, index, deps)
      const second = importArchiveFile(USER, run.id, index, deps)
      await flush()
      releases[0]()

      expect(await first).toMatchObject({ ok: true, value: { outcome: 'indexed' } })
      expect(await second).toMatchObject({ ok: true, value: { outcome: 'indexed' } })
      expect(writes).toEqual([run.id])
    })

    test('a resend while the first is still inflating joins it, inflating once', async () => {
      const slow = slowImport()
      const { promise: inflated, resolve } = Promise.withResolvers<Uint8Array>()
      const gunzip = vi.fn(() => inflated)
      const deps = { ...slow.deps, gunzip }
      const run = await startArchiveImport(USER, 'strava', deps)
      const body = { ...index, encoding: 'gzip' as const }

      const sends = [importArchiveFile(USER, run.id, body, deps), importArchiveFile(USER, run.id, body, deps)]
      await flush()
      resolve(new TextEncoder().encode(CSV))
      await flush()
      slow.releases[0]()

      expect(await Promise.all(sends)).toMatchObject([{ ok: true }, { ok: true }])
      expect(gunzip).toHaveBeenCalledTimes(1)
      expect(slow.writes).toEqual([run.id])
    })

    test('a file waiting its turn answers 503 past the budget, and its outcome once done', async () => {
      const { budgets, deps, releases, writes } = slowImport()
      const run = await startArchiveImport(USER, 'strava', deps)
      const waiting = { ...index, path: 'export/activities.csv' }

      const first = importArchiveFile(USER, run.id, index, deps)
      await flush()
      const second = importArchiveFile(USER, run.id, waiting, deps)
      await flush()
      budgets[1]()
      expect(await second).toMatchObject({ error: ARCHIVE_IMPORT_STILL_WORKING, ok: false, status: 503 })
      expect(writes).toEqual([run.id])

      releases[0]()
      expect(await first).toMatchObject({ ok: true })
      await flush()
      releases[1]()
      expect(await importArchiveFile(USER, run.id, waiting, deps)).toMatchObject({
        ok: true,
        value: { outcome: 'indexed', path: waiting.path },
      })
      expect(writes).toEqual([run.id, run.id])
    })

    test('a file whose run is closed while it waits its turn is refused, and nothing of it is inflated or imported', async () => {
      const slow = slowImport()
      const gunzip = vi.fn(slow.deps.gunzip)
      const deps = { ...slow.deps, gunzip }
      const run = await startArchiveImport(USER, 'strava', deps)

      const first = importArchiveFile(USER, run.id, index, deps)
      await flush()
      const waiting = importArchiveFile(
        USER,
        run.id,
        { content_base64: base64(gzipSync(CSV)), encoding: 'gzip', path: 'export/activities.csv' },
        deps,
      )
      await flush()
      await deps.db.updateRun(USER, run.id, { status: 'completed' })
      slow.releases[0]()

      expect(await first).toMatchObject({ ok: true })
      expect(await waiting).toEqual({ error: ARCHIVE_IMPORT_NOT_OPEN, ok: false, status: 409 })
      expect(gunzip).not.toHaveBeenCalled()
      expect(slow.writes).toEqual([run.id])
    })

    test('a file past the bound is refused at once, not queued, and imported when sent after one is done', async () => {
      const alice = slowImport()
      const bob = slowImport()
      const { deps, releases, writes } = alice
      const bobsDeps = { ...bob.deps, inFlight: deps.inFlight, inUserTurn: deps.inUserTurn }
      const run = await startArchiveImport(USER, 'strava', deps)
      const bobs = await startArchiveImport('bob', 'strava', bobsDeps)
      const nth = (n: number) => ({ ...index, path: `export${n}/activities.csv` })
      const refused = { error: ARCHIVE_IMPORT_STILL_WORKING, ok: false, retry_after_seconds: 5, status: 503 }

      const held = Array.from({ length: MAX_ARCHIVE_FILES_IN_TURN }, (_, n) =>
        importArchiveFile(USER, run.id, nth(n), deps),
      )
      await flush()
      const ninth = nth(MAX_ARCHIVE_FILES_IN_TURN)
      expect(await importArchiveFile(USER, run.id, ninth, deps)).toEqual(refused)

      const resend = importArchiveFile(USER, run.id, nth(1), deps)
      const other = importArchiveFile('bob', bobs.id, index, bobsDeps)
      await flush()
      expect([writes, bob.writes]).toEqual([[run.id], [bobs.id]])
      bob.releases[0]()
      expect(await other).toMatchObject({ ok: true })

      releases[0]()
      expect(await held[0]).toMatchObject({ ok: true })
      const again = importArchiveFile(USER, run.id, ninth, deps)
      for (let n = 1; n <= MAX_ARCHIVE_FILES_IN_TURN; n++) {
        await flush()
        releases[n]()
      }
      expect(await again).toMatchObject({ ok: true, value: { outcome: 'indexed', path: ninth.path } })
      expect(await resend).toMatchObject({ ok: true, value: { outcome: 'indexed' } })
      expect(await Promise.all(held)).toHaveLength(MAX_ARCHIVE_FILES_IN_TURN)
      expect(writes).toHaveLength(MAX_ARCHIVE_FILES_IN_TURN + 1)
    })

    test('two users import side by side', async () => {
      const alice = slowImport()
      const bob = slowImport()
      const { inFlight, inUserTurn } = alice.deps
      const bobsDeps = { ...bob.deps, inFlight, inUserTurn }
      const alices = await startArchiveImport(USER, 'strava', alice.deps)
      const bobs = await startArchiveImport('bob', 'strava', bobsDeps)

      const sends = [
        importArchiveFile(USER, alices.id, index, alice.deps),
        importArchiveFile('bob', bobs.id, index, bobsDeps),
      ]
      await flush()
      expect([alice.writes, bob.writes]).toEqual([[alices.id], [bobs.id]])

      for (const release of [...alice.releases, ...bob.releases]) release()
      expect(await Promise.all(sends)).toMatchObject([{ ok: true }, { ok: true }])
    })

    test('two paths of one run, and one path in two runs, do not join but take turns', async () => {
      const { deps, releases, writes } = slowImport()
      const first = await startArchiveImport(USER, 'strava', deps)
      const otherPath = { content_base64: base64(CSV), path: 'export/activities.csv' }

      const sends = [
        importArchiveFile(USER, first.id, index, deps),
        importArchiveFile(USER, first.id, otherPath, deps),
      ]
      await flush()
      expect(writes).toEqual([first.id])

      releases[0]()
      await flush()
      expect(writes).toEqual([first.id, first.id])

      const second = await startArchiveImport(USER, 'strava', deps)
      sends.push(importArchiveFile(USER, second.id, index, deps))
      await flush()
      expect(writes).toEqual([first.id, first.id])

      releases[1]()
      await flush()
      expect(writes).toEqual([first.id, first.id, second.id])

      releases[2]()
      expect(await Promise.all(sends)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }])
    })

    test('a run that is not open answers 409 and invalid base64 400, through the join', async () => {
      const { deps } = slowImport()
      const run = await startArchiveImport(USER, 'strava', deps)

      expect(
        await importArchiveFile(
          USER,
          run.id,
          { content_base64: 'not base64!', path: 'activities.csv' },
          deps,
        ),
      ).toMatchObject({ ok: false, status: 400 })

      await deps.db.updateRun(USER, run.id, { status: 'completed' })
      expect(await importArchiveFile(USER, run.id, index, deps)).toEqual({
        error: ARCHIVE_IMPORT_NOT_OPEN,
        ok: false,
        status: 409,
      })
    })
  })
})
