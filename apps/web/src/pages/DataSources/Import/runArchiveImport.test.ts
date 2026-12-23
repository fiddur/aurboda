import type { ArchiveImportRun, ArchiveImportSourceInfo, ImportArchiveFileBody } from '@aurboda/api-spec'

import { archiveImportSourceInfo } from '@aurboda/api-spec'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, test, vi } from 'vitest'

import { type ArchiveFile, MAX_READ_BYTES, TOO_LARGE_TO_READ } from './archiveEntries'
import { type ArchiveListing, type ArchiveSource, openArchive, type ReadOptions } from './archiveSource'
import { ARCHIVE_IMPORT_CSV_PART_BYTES } from './csvSplit'
import {
  type ArchiveImportApi,
  CHECK_CHUNK,
  encodeForUpload,
  gzipBytes,
  type ImportProgress,
  isTransientError,
  RETRY_DELAYS_MS,
  retryAfterMs,
  runArchiveImport,
  scanXmlSources,
  sourceCounts,
  toBase64,
  waitFor,
} from './runArchiveImport'

/** An axios-like error: the server answered with `status`. */
const httpError = (message: string, status: number) =>
  Object.assign(new Error(message), { response: { status } })

/** An axios-like 503 whose server asks to be sent again after `seconds`. */
const stillWorking = (seconds?: string) =>
  Object.assign(new Error('Request failed with status code 503'), {
    response: { headers: seconds === undefined ? {} : { 'retry-after': seconds }, status: 503 },
  })

const run = (overrides: Partial<ArchiveImportRun> = {}): ArchiveImportRun => ({
  counts: { duplicate: 0, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 },
  created_at: '2026-11-29T12:00:00.000Z',
  id: 'run-1',
  source: 'strava',
  status: 'open',
  updated_at: '2026-11-29T12:00:00.000Z',
  warnings: [],
  ...overrides,
})

const file = (path: string, bytes = new Uint8Array([1, 2, 3])): ArchiveFile => ({
  path,
  read: async () => bytes,
  size: bytes.length,
})

const identity = async (bytes: Uint8Array) => ({ content_base64: toBase64(bytes) })

const strava = archiveImportSourceInfo('strava')
const garmin = archiveImportSourceInfo('garmin')

/**
 * A listed archive whose items are handed over in the order given, or as `order` arranges them, each awaited
 * before the next as a tar is read.
 */
const archiveOf = (
  index: ArchiveFile[],
  items: ArchiveFile[],
  {
    order = (files) => files,
    progress = [],
  }: { order?: (files: ArchiveFile[]) => ArchiveFile[]; progress?: [number, number][] } = {},
): { archive: ArchiveSource; listing: ArchiveListing } => {
  const listing: ArchiveListing = { index, items: items.map(({ path, size }) => ({ path, size })) }
  return {
    archive: {
      list: async () => listing,
      readItems: async (wanted, onFile, { onProgress }: ReadOptions = {}) => {
        for (const [read, size] of progress) onProgress?.(read, size)
        for (const item of order(items)) {
          if (wanted.has(item.path)) await onFile(item)
        }
      },
    },
    listing,
  }
}

interface FakeApi extends ArchiveImportApi {
  sent: ImportArchiveFileBody[]
  checks: string[][]
  completed: number
  maxInFlight: number
  attempts: Map<string, number>
}

const fakeApi = (
  options: {
    needed?: (path: string) => boolean
    fail?: (path: string) => boolean
    failedOutcome?: (path: string) => string | undefined
    /** What each complete answers, in turn; the last one again after them. */
    completions?: ArchiveImportRun[]
    /** How many times a request first answers 504 (a file by its path, or `check` / `complete`). */
    timeouts?: (key: string) => number
  } = {},
): FakeApi => {
  let inFlight = 0
  const timeOut = (key: string) => {
    const attempt = (api.attempts.get(key) ?? 0) + 1
    api.attempts.set(key, attempt)
    if (attempt <= (options.timeouts?.(key) ?? 0)) throw httpError('Request failed with status code 504', 504)
  }
  const api: FakeApi = {
    attempts: new Map(),
    check: async (_id, paths) => {
      timeOut('check')
      api.checks.push(paths)
      return paths.filter(options.needed ?? (() => true))
    },
    checks: [],
    complete: async () => {
      timeOut('complete')
      api.completed++
      const answers = options.completions
      if (answers) return answers[Math.min(api.completed, answers.length) - 1]
      return run({
        counts: { duplicate: 0, failed: 0, imported: api.sent.length, indexed: 0, skipped: 0, updated: 0 },
        status: 'completed',
      })
    },
    completed: 0,
    get: async () => run(),
    maxInFlight: 0,
    sendFile: async (_id, body) => {
      inFlight++
      api.maxInFlight = Math.max(api.maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight--
      timeOut(body.path)
      if (options.fail?.(body.path)) throw httpError(`cannot send ${body.path}`, 500)
      api.sent.push(body)
      const failed = options.failedOutcome?.(body.path)
      if (failed) return { message: failed, outcome: 'failed', path: body.path, run: run() }
      return { outcome: 'imported', path: body.path, run: run() }
    },
    sent: [],
    start: async () => run(),
  }
  return api
}

describe('runArchiveImport', () => {
  test('sends the index, checks the items in chunks, sends the needed ones and completes', async () => {
    const items = Array.from({ length: CHECK_CHUNK + 5 }, (_, i) => file(`activities/${i}.gpx`))
    const api = fakeApi({ needed: (path) => /\/[0-4]\.gpx$/.test(path) })
    const updates: ImportProgress[] = []

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([file('activities.csv')], items),
      onProgress: (progress) => updates.push(progress),
      info: strava,
    })

    expect(api.sent.map((body) => body.path)).toEqual([
      'activities.csv',
      'activities/0.gpx',
      'activities/1.gpx',
      'activities/2.gpx',
      'activities/3.gpx',
      'activities/4.gpx',
    ])
    expect(api.checks.map((paths) => paths.length)).toEqual([CHECK_CHUNK, 5])
    expect(api.completed).toBe(1)
    expect(result).toMatchObject({
      local: [],
      phase: 'done',
      run: { status: 'completed' },
      sent: 6,
      total: 6,
    })
    expect(updates.map((u) => u.phase)).toContain('items')
    expect(updates.at(-1)?.phase).toBe('done')
  })

  describe('an encrypted ZIP', () => {
    const PASSWORD = 'correct-horse-battery'
    const PATH = 'data/firestore.json'
    const zero = archiveImportSourceInfo('zero')

    /** Runs the import of the ZIP opened with `password`, keeping what each `api` method is called with. */
    const importWith = async (password?: string) => {
      const writer = new ZipWriter(new BlobWriter('application/zip'), { password: PASSWORD })
      await writer.add(PATH, new TextReader('[{"id":"a"}]'))
      const archive = await openArchive(await writer.close(), password)
      const listing = await archive.list(zero)
      const calls: { args: unknown[]; method: string }[] = []
      const fake = fakeApi()
      const kept =
        <A extends unknown[], R>(method: string, call: (...args: A) => R) =>
        (...args: A): R => {
          calls.push({ args, method })
          return call(...args)
        }
      const api: ArchiveImportApi = {
        check: kept('check', fake.check),
        complete: kept('complete', fake.complete),
        get: kept('get', fake.get),
        sendFile: kept('sendFile', fake.sendFile),
        start: kept('start', fake.start),
      }
      const phases: string[] = []
      const result = runArchiveImport({
        api,
        archive,
        encode: identity,
        info: zero,
        listing,
        onProgress: ({ phase }) => phases.push(phase),
      })
      return { calls, fake, phases, result }
    }

    test.each([
      ['without a password', undefined, 'This ZIP is encrypted: enter its password and choose it again.'],
      ['with a wrong one', 'guess', 'Wrong password for this ZIP.'],
    ])('chosen %s starts no run', async (_name, password, message) => {
      const { calls, phases, result } = await importWith(password)

      await expect(result).rejects.toThrow(message)
      expect(calls).toEqual([])
      expect(phases).toEqual([])
    })

    test('is imported without the password being sent', async () => {
      const { calls, fake, result } = await importWith(PASSWORD)

      expect(await result).toMatchObject({ local: [], phase: 'done' })
      expect(calls.map((call) => call.method)).toEqual(['start', 'check', 'sendFile', 'complete'])
      expect(fake.sent.map((body) => [body.path, atob(body.content_base64)])).toEqual([
        [PATH, '[{"id":"a"}]'],
      ])
      expect(JSON.stringify(calls)).not.toContain(PASSWORD)
    })
  })

  test('sends at most three files at a time', async () => {
    const api = fakeApi()
    const items = Array.from({ length: 10 }, (_, i) => file(`activities/${i}.fit`))

    await runArchiveImport({ api, encode: identity, ...archiveOf([], items), info: strava })

    expect(api.sent).toHaveLength(10)
    expect(api.maxInFlight).toBe(3)
  })

  test('counts a file too large to send as skipped here, without sending it', async () => {
    const api = fakeApi()

    const result = await runArchiveImport({
      api,
      encode: async () => ({ content_base64: 'A'.repeat(10_000_000) }),
      ...archiveOf([], [file('activities/1.gpx')]),
      info: strava,
    })

    expect(api.sent).toEqual([])
    expect(result.local).toEqual([{ message: 'Too large', outcome: 'skipped', path: 'activities/1.gpx' }])
    expect(api.completed).toBe(1)
  })

  test('a failed request is counted and the import goes on', async () => {
    const api = fakeApi({ fail: (path) => path === 'activities/1.gpx' })

    const result = await runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx'), file('activities/2.gpx')]),
      info: strava,
    })

    expect(result.local).toEqual([
      { message: 'cannot send activities/1.gpx', outcome: 'failed', path: 'activities/1.gpx' },
    ])
    expect(api.sent.map((body) => body.path)).toEqual(['activities/2.gpx'])
    expect(api.completed).toBe(1)
  })

  test('three failures in a row stop the import without completing it', async () => {
    const api = fakeApi({ fail: () => true })
    const items = Array.from({ length: 6 }, (_, i) => file(`activities/${i}.gpx`))

    await expect(
      runArchiveImport({
        api,
        concurrency: 1,
        encode: identity,
        ...archiveOf([], items),
        info: strava,
      }),
    ).rejects.toThrow('Stopped after 3 failures in a row: cannot send activities/2.gpx')
    expect(api.completed).toBe(0)
  })

  test('an index file that cannot be sent, or that the server fails to read, stops the import', async () => {
    const unsent = fakeApi({ fail: (path) => path === 'activities.csv' })
    const unread = fakeApi({
      failedOutcome: (path) =>
        path === 'activities.csv' ? 'activities.csv has no Activity ID column' : undefined,
    })
    const files = archiveOf([file('activities.csv')], [file('activities/1.gpx')])

    await expect(runArchiveImport({ api: unsent, encode: identity, ...files, info: strava })).rejects.toThrow(
      'Could not read activities.csv: cannot send activities.csv',
    )
    await expect(runArchiveImport({ api: unread, encode: identity, ...files, info: strava })).rejects.toThrow(
      'Could not read activities.csv: activities.csv has no Activity ID column',
    )
    for (const api of [unsent, unread]) {
      expect(api.checks).toEqual([])
      expect(api.completed).toBe(0)
    }
  })

  test('calls complete again while items are left, until the run is completed', async () => {
    const counts = (indexed: number) => ({
      duplicate: 0,
      failed: 0,
      imported: 0,
      indexed,
      skipped: 250 - indexed,
      updated: 0,
    })
    const api = fakeApi({
      completions: [run({ counts: counts(50) }), run({ counts: counts(0), status: 'completed' })],
    })
    const updates: ImportProgress[] = []

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([file('activities.csv')], []),
      onProgress: (progress) => updates.push(progress),
      info: strava,
    })

    expect(api.completed).toBe(2)
    expect(result.run).toMatchObject({ counts: { indexed: 0, skipped: 250 }, status: 'completed' })
    expect(updates.some((u) => u.phase === 'completing' && u.run?.counts.indexed === 50)).toBe(true)
  })

  test('stops when a complete settles nothing more', async () => {
    const left = run({
      counts: { duplicate: 0, failed: 0, imported: 0, indexed: 10, skipped: 0, updated: 0 },
    })
    const api = fakeApi({ completions: [left] })

    await expect(
      runArchiveImport({ api, encode: identity, ...archiveOf([], []), info: strava }),
    ).rejects.toThrow('Completing the import made no progress: 10 items left')
    expect(api.completed).toBe(2)
  })

  test('sends again a file that timed out, waiting longer each time, and counts no failure', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'activities/1.gpx' ? 2 : 0) })
    const waits: number[] = []
    let shown: ImportProgress | undefined
    const shownWhileWaiting: (number | undefined)[] = []

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx'), file('activities/2.gpx')]),
      info: garmin,
      onProgress: (progress) => {
        shown = progress
      },
      wait: async (ms) => {
        waits.push(ms)
        shownWhileWaiting.push(shown?.retrying)
      },
    })

    expect(api.attempts.get('activities/1.gpx')).toBe(3)
    expect(waits).toEqual(RETRY_DELAYS_MS.slice(0, 2))
    expect(api.sent.map((body) => body.path).sort()).toEqual(['activities/1.gpx', 'activities/2.gpx'])
    expect(result.local).toEqual([])
    expect(shownWhileWaiting).toEqual([1, 1])
    expect(shown?.retrying).toBe(0)
  })

  test('gives up on a file that keeps timing out, and counts it failed', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'activities/1.gpx' ? Number.POSITIVE_INFINITY : 0) })

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx'), file('activities/2.gpx')]),
      retryDelaysMs: [1, 1],
      info: garmin,
      wait: async () => {},
    })

    expect(api.attempts.get('activities/1.gpx')).toBe(3)
    expect(result.local).toEqual([
      { message: 'Request failed with status code 504', outcome: 'failed', path: 'activities/1.gpx' },
    ])
    expect(api.completed).toBe(1)
  })

  test('a server error is not sent again', async () => {
    const api = fakeApi({ fail: (path) => path === 'activities/1.gpx' })
    const waits: number[] = []

    await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx')]),
      info: strava,
      wait: async (ms) => {
        waits.push(ms)
      },
    })

    expect(api.attempts.get('activities/1.gpx')).toBe(1)
    expect(waits).toEqual([])
  })

  test('the check and the complete are sent again after a timeout', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'check' || key === 'complete' ? 1 : 0) })

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx')]),
      info: strava,
      wait: async () => {},
    })

    expect(api.attempts.get('check')).toBe(2)
    expect(api.attempts.get('complete')).toBe(2)
    expect(result.run?.status).toBe('completed')
  })

  test('a repeated complete that finds the run no longer open shows the run the first one completed', async () => {
    const api = fakeApi()
    const done = run({
      counts: { duplicate: 0, failed: 0, imported: 1, indexed: 0, skipped: 0, updated: 0 },
      status: 'completed',
    })
    const answers = [
      httpError('Request failed with status code 504', 504),
      httpError('This import is no longer open; start a new one', 409),
    ]
    api.complete = async () => {
      throw answers.shift()
    }
    api.get = async () => done

    const result = await runArchiveImport({
      api,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx')]),
      info: strava,
      wait: async () => {},
    })

    expect(answers).toEqual([])
    expect(result).toMatchObject({ phase: 'done', run: done })
  })

  test('a complete that finds the run no longer open, and not completed, fails', async () => {
    const api = fakeApi()
    api.complete = async () => {
      throw httpError('This import is no longer open; start a new one', 409)
    }
    api.get = async () => run({ status: 'abandoned' })

    await expect(
      runArchiveImport({ api, encode: identity, ...archiveOf([], []), info: strava }),
    ).rejects.toThrow('This import is no longer open; start a new one')
  })

  test('aborting while it waits to send a request again stops it and leaves the run open', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'activities/1.gpx' ? 1 : 0) })
    const controller = new AbortController()
    let aborting = false

    const running = runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      ...archiveOf([], [file('activities/1.gpx'), file('activities/2.gpx')]),
      info: strava,
      onProgress: (progress) => {
        if (progress.retrying === 0 || aborting) return
        aborting = true
        setTimeout(() => controller.abort(), 10)
      },
      retryDelaysMs: [60_000],
      signal: controller.signal,
    })

    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(api.attempts.get('activities/1.gpx')).toBe(1)
    expect(api.sent).toEqual([])
    expect(api.completed).toBe(0)
  })

  test('aborting stops it and leaves the run open', async () => {
    const api = fakeApi()
    const controller = new AbortController()
    const items = Array.from({ length: 5 }, (_, i) => file(`activities/${i}.gpx`))

    const running = runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      ...archiveOf([], items),
      onProgress: (progress) => {
        if (progress.sent === 2) controller.abort()
      },
      signal: controller.signal,
      info: strava,
    })

    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(api.sent).toHaveLength(2)
    expect(api.completed).toBe(0)
  })

  describe('a file the server is still importing', () => {
    /** Answers `answers` (an error to throw, or undefined for success) to the sends of `activities/1.gpx` in turn. */
    const answering = (answers: (Error | undefined)[]) => {
      const api = fakeApi()
      const send = api.sendFile
      const sends = { count: 0 }
      api.sendFile = async (id, body, signal) => {
        if (body.path === 'activities/1.gpx') {
          sends.count++
          const answer = answers.shift()
          if (answer) throw answer
        }
        return send(id, body, signal)
      }
      return { api, sends }
    }

    test('is sent again as Retry-After asks, using up no retry, until it answers', async () => {
      const { api, sends } = answering([...Array.from({ length: 5 }, () => stillWorking('5')), undefined])
      const waits: number[] = []
      let shown: ImportProgress | undefined
      const shownWhileWaiting: [number | undefined, number | undefined][] = []

      const result = await runArchiveImport({
        api,
        encode: identity,
        ...archiveOf([], [file('activities/1.gpx')]),
        info: strava,
        onProgress: (progress) => {
          shown = progress
        },
        retryDelaysMs: [1],
        wait: async (ms) => {
          waits.push(ms)
          shownWhileWaiting.push([shown?.working, shown?.retrying])
        },
      })

      expect(sends.count).toBe(6)
      expect(api.sent.map((body) => body.path)).toEqual(['activities/1.gpx'])
      expect(waits).toEqual([5000, 5000, 5000, 5000, 5000])
      expect(shownWhileWaiting).toEqual(Array.from({ length: 5 }, () => [1, 0]))
      expect(result).toMatchObject({ local: [], retrying: 0, sent: 1, working: 0 })
    })

    test('a 503 without Retry-After uses the retries, and fails after them', async () => {
      const { api, sends } = answering(Array.from({ length: 5 }, () => stillWorking()))
      const waits: number[] = []

      const result = await runArchiveImport({
        api,
        encode: identity,
        ...archiveOf([], [file('activities/1.gpx')]),
        info: strava,
        retryDelaysMs: [10, 20],
        wait: async (ms) => {
          waits.push(ms)
        },
      })

      expect(sends.count).toBe(3)
      expect(waits).toEqual([10, 20])
      expect(result.local).toEqual([
        { message: 'Request failed with status code 503', outcome: 'failed', path: 'activities/1.gpx' },
      ])
    })

    test('past the limit it stops waiting as asked and falls back to the retries', async () => {
      const { api, sends } = answering(Array.from({ length: 10 }, () => stillWorking('5')))
      const waits: number[] = []
      let clock = 0

      const result = await runArchiveImport({
        api,
        encode: identity,
        ...archiveOf([], [file('activities/1.gpx')]),
        info: strava,
        now: () => clock,
        retryDelaysMs: [7],
        stillWorkingLimitMs: 12_000,
        wait: async (ms) => {
          waits.push(ms)
          clock += ms
        },
      })

      expect(waits).toEqual([5000, 5000, 5000, 7])
      expect(sends.count).toBe(5)
      expect(result.local).toMatchObject([{ outcome: 'failed', path: 'activities/1.gpx' }])
    })
  })

  describe('retryAfterMs', () => {
    test('reads whole seconds from a 503 or 429, kept between a second and a minute', () => {
      expect(retryAfterMs(stillWorking('5'))).toBe(5000)
      expect(retryAfterMs(stillWorking('0'))).toBe(1000)
      expect(retryAfterMs(stillWorking('3600'))).toBe(60_000)
      expect(retryAfterMs({ response: { headers: { 'retry-after': '2' }, status: 429 } })).toBe(2000)
    })

    test('reads headers that have get, as AxiosHeaders do', () => {
      const headers = { get: (name: string) => (name === 'retry-after' ? '7' : undefined) }
      expect(retryAfterMs({ response: { headers, status: 503 } })).toBe(7000)
    })

    test('is null for an HTTP date, no header, another status or no response', () => {
      expect(retryAfterMs(stillWorking('Wed, 16 Dec 2026 10:00:00 GMT'))).toBeNull()
      expect(retryAfterMs(stillWorking())).toBeNull()
      expect(retryAfterMs({ response: { headers: { 'retry-after': '5' }, status: 504 } })).toBeNull()
      expect(retryAfterMs(new Error('Network Error'))).toBeNull()
      expect(retryAfterMs(null)).toBeNull()
    })
  })

  describe('a file the source splits', () => {
    const fitInfo: ArchiveImportSourceInfo = { ...garmin, split_json_paths: ['^Takeout/Fit/All Data/'] }
    const path = 'Takeout/Fit/All Data/derived_com.google.heart_rate.bpm.json'
    const points = Array.from({ length: 12 }, (_, i) => ({ bpm: 60 + i }))
    const json = new TextEncoder().encode(JSON.stringify({ 'Data Points': points, 'Data Source': 'hr' }))
    const parsed = (body: ImportArchiveFileBody) =>
      JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.content_base64), (c) => c.charCodeAt(0))))

    test('is checked as <path> and sent in parts, <path>#1 to #n, each counted', async () => {
      const api = fakeApi()

      const result = await runArchiveImport({
        api,
        concurrency: 1,
        encode: identity,
        info: fitInfo,
        partBytes: 80,
        ...archiveOf([], [file(path, json), file('Takeout/Fit/Activities/1.tcx')]),
      })

      expect(api.checks).toEqual([[path, 'Takeout/Fit/Activities/1.tcx']])
      const parts = api.sent.filter((body) => body.path.startsWith(`${path}#`))
      expect(parts.length).toBeGreaterThan(2)
      expect(parts.map((body) => body.path)).toEqual(parts.map((_, i) => `${path}#${i + 1}`))
      expect(parts.flatMap((body) => parsed(body)['Data Points'])).toEqual(points)
      expect(result).toMatchObject({ sent: parts.length + 1, total: parts.length + 1 })
    })

    test('sends a file no larger than a part as it is', async () => {
      const api = fakeApi()

      await runArchiveImport({ api, encode: identity, info: fitInfo, ...archiveOf([], [file(path, json)]) })

      expect(api.sent.map((body) => body.path)).toEqual([path])
    })

    test('counts a part that fails like a file, and goes on', async () => {
      const api = fakeApi({ fail: (sent) => sent === `${path}#2` })

      const result = await runArchiveImport({
        api,
        concurrency: 1,
        encode: identity,
        info: fitInfo,
        partBytes: 80,
        ...archiveOf([], [file(path, json)]),
      })

      expect(result.local).toEqual([
        { message: `cannot send ${path}#2`, outcome: 'failed', path: `${path}#2` },
      ])
      expect(api.sent.map((body) => body.path)).toContain(`${path}#3`)
      expect(api.completed).toBe(1)
    })
  })

  describe('a file the source splits as CSV', () => {
    const lastfm = archiveImportSourceInfo('lastfm')
    const path = 'scrobbles-alice-1797343200.csv'
    const header = '"uts","artist","track"\r\n'
    const rows = Array.from({ length: 12 }, (_, i) => `"${1_797_343_200 + i}","Artist","Track ${i}"\r\n`)
    const csv = new TextEncoder().encode(header + rows.join(''))
    const text = (body: ImportArchiveFileBody) =>
      new TextDecoder().decode(Uint8Array.from(atob(body.content_base64), (c) => c.charCodeAt(0)))

    test('is checked as <path> and sent in parts, <path>#00001 on, each the header and whole rows', async () => {
      const api = fakeApi()

      const result = await runArchiveImport({
        api,
        concurrency: 1,
        encode: identity,
        csvPartBytes: 120,
        info: lastfm,
        ...archiveOf([], [file(path, csv)]),
      })

      expect(api.checks).toEqual([[path]])
      expect(api.sent.length).toBeGreaterThan(2)
      expect(api.sent.map((body) => body.path)).toEqual(
        api.sent.map((_, i) => `${path}#${String(i + 1).padStart(5, '0')}`),
      )
      for (const body of api.sent) expect(text(body).startsWith(header)).toBe(true)
      expect(api.sent.map((body) => text(body).slice(header.length)).join('')).toBe(rows.join(''))
      expect(result).toMatchObject({ sent: api.sent.length, total: api.sent.length })
    })

    test('sends a file no larger than a part as it is', async () => {
      const api = fakeApi()

      await runArchiveImport({ api, encode: identity, info: lastfm, ...archiveOf([], [file(path, csv)]) })

      expect(api.sent.map((body) => body.path)).toEqual([path])
    })

    test('a large CSV goes out in parts of at most 1 MB, while a JSON file is cut by partBytes', async () => {
      const api = fakeApi()
      const big = new TextEncoder().encode(
        header +
          Array.from({ length: 100_000 }, (_, i) => `"${1_797_343_200 + i}","Artist","Track ${i}"\r\n`).join(
            '',
          ),
      )
      const jsonPath = 'points.json'
      const json = new TextEncoder().encode(
        JSON.stringify({ 'Data Points': Array.from({ length: 12 }, (_, i) => ({ bpm: 60 + i })) }),
      )
      const info = { ...lastfm, split_json_paths: ['\\.json$'] }

      await runArchiveImport({
        api,
        encode: identity,
        info,
        partBytes: 80,
        ...archiveOf([], [file(path, big), file(jsonPath, json)]),
      })

      const csvParts = api.sent.filter((body) => body.path.startsWith(`${path}#`))
      expect(big.length).toBeGreaterThan(3.5 * ARCHIVE_IMPORT_CSV_PART_BYTES)
      expect(csvParts.length).toBe(Math.ceil(big.length / ARCHIVE_IMPORT_CSV_PART_BYTES))
      for (const body of csvParts) {
        expect(text(body).length).toBeLessThanOrEqual(ARCHIVE_IMPORT_CSV_PART_BYTES)
      }
      expect(api.sent.filter((body) => body.path.startsWith(`${jsonPath}#`)).length).toBeGreaterThan(2)
    })
  })

  test('sends the items in the order the archive hands them over', async () => {
    const api = fakeApi()
    const items = Array.from({ length: 5 }, (_, i) => file(`activities/${i}.fit`))

    await runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      info: strava,
      ...archiveOf([], items, { order: (files) => [...files].reverse() }),
    })

    expect(api.sent.map((body) => body.path)).toEqual([4, 3, 2, 1, 0].map((i) => `activities/${i}.fit`))
  })

  test('reads an item only once a send can start', async () => {
    const api = fakeApi()
    let reads = 0
    let mostAhead = 0
    const items = Array.from(
      { length: 10 },
      (_, i): ArchiveFile => ({
        path: `activities/${i}.fit`,
        read: async () => {
          reads++
          mostAhead = Math.max(mostAhead, reads - api.sent.length)
          return new Uint8Array([i])
        },
        size: 1,
      }),
    )

    await runArchiveImport({ api, encode: identity, info: strava, ...archiveOf([], items) })

    expect(api.sent).toHaveLength(10)
    expect(mostAhead).toBeLessThanOrEqual(3)
  })

  test('counts a file too large to read as skipped without reading it, and one that cannot be read as failed', async () => {
    const api = fakeApi()
    const unreadable = (path: string, size: number, message: string): ArchiveFile => ({
      path,
      read: async () => {
        throw new Error(message)
      },
      size,
    })

    const result = await runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      info: strava,
      ...archiveOf(
        [],
        [
          unreadable('activities/huge.fit', MAX_READ_BYTES + 1, 'read a huge file'),
          unreadable('activities/broken.fit', 10, 'invalid entry'),
          file('activities/fine.fit'),
        ],
      ),
    })

    expect(result.local).toEqual([
      { message: TOO_LARGE_TO_READ, outcome: 'skipped', path: 'activities/huge.fit' },
      { message: 'invalid entry', outcome: 'failed', path: 'activities/broken.fit' },
    ])
    expect(api.sent.map((body) => body.path)).toEqual(['activities/fine.fit'])
    expect(result).toMatchObject({ sent: 3, total: 3 })
  })

  describe('a file the source splits as XML', () => {
    const appleHealth = archiveImportSourceInfo('apple_health')
    const xmlPath = 'apple_health_export/export.xml'
    const routePath = 'apple_health_export/workout-routes/route_2025-06-01_9.00am.gpx'
    const record = (source: string, value: number) =>
      `<Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${source}" unit="count/min" startDate="2025-06-01 09:00:00 +0200" endDate="2025-06-01 09:00:00 +0200" value="${value}"/>`
    const records = [record('Watch', 60), record('iPhone', 61), record('Watch', 62), record('Watch', 63)]
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_SE">\n <ExportDate value="2025-06-02 08:00:00 +0200"/>\n ${records.join('\n ')}\n</HealthData>\n`
    const decoded = (body: ImportArchiveFileBody) =>
      new TextDecoder().decode(Uint8Array.from(atob(body.content_base64), (c) => c.charCodeAt(0)))

    /** A file the archive streams in pieces of `size` bytes and will not read whole. */
    const streamed = (path: string, text: string, size = 50, length = text.length): ArchiveFile => {
      const bytes = new TextEncoder().encode(text)
      return {
        path,
        read: async () => {
          throw new Error('read whole')
        },
        size: length,
        stream: () =>
          new ReadableStream({
            start: (controller) => {
              for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size))
              controller.close()
            },
          }),
      }
    }

    /** Logs when each send starts and ends. */
    const logged = (api: FakeApi) => {
      const events: string[] = []
      const sendFile = api.sendFile
      api.sendFile = async (runId, body, signal) => {
        events.push(`start ${body.path}`)
        const result = await sendFile(runId, body, signal)
        events.push(`end ${body.path}`)
        return result
      }
      return events
    }

    test('is checked as <path>, sent in parts of whole elements, and the items after it once every part is answered', async () => {
      const api = fakeApi()
      const events = logged(api)

      const result = await runArchiveImport({
        api,
        encode: identity,
        info: appleHealth,
        xmlParts: { maxElements: 1 },
        ...archiveOf([], [streamed(xmlPath, xml), file(routePath)]),
      })

      expect(api.checks).toEqual([[xmlPath, routePath]])
      const parts = [1, 2, 3, 4].map((k) => `${xmlPath}#0000${k}`)
      expect(api.sent.map((body) => body.path).sort()).toEqual([...parts, routePath])
      expect(
        api.sent
          .filter((body) => body.path !== routePath)
          .map(decoded)
          .sort(),
      ).toEqual(records.map((text) => `<HealthData>\n${text}\n</HealthData>\n`).sort())
      expect(api.maxInFlight).toBeGreaterThan(1)
      const routeStart = events.indexOf(`start ${routePath}`)
      expect(parts.every((part) => events.indexOf(`end ${part}`) < routeStart)).toBe(true)
      expect(result).toMatchObject({ sent: 5, splitting: undefined, total: 5 })
    })

    test('leaves out the sources not chosen, and reports how much of the file is read', async () => {
      const api = fakeApi()
      const updates: ImportProgress[] = []

      await runArchiveImport({
        api,
        encode: identity,
        excludedSources: new Set(['iPhone']),
        info: appleHealth,
        onProgress: (progress) => updates.push(progress),
        ...archiveOf([], [streamed(xmlPath, xml, 100)]),
      })

      expect(api.sent.map(decoded)).toEqual([
        `<HealthData>\n${[records[0], records[2], records[3]].join('\n')}\n</HealthData>\n`,
      ])
      const read = updates.map((update) => update.splitting?.read)
      expect(read.filter((percent, i) => percent !== read[i - 1])).toEqual([
        0,
        ...Array.from({ length: Math.ceil(xml.length / 100) - 1 }, (_, i) =>
          Math.floor(((i + 1) * 100 * 100) / xml.length),
        ),
        100,
        undefined,
      ])
    })

    test('streams a file however large, and counts one with nothing to send as skipped here', async () => {
      const api = fakeApi()

      const result = await runArchiveImport({
        api,
        encode: identity,
        excludedSources: new Set(['Watch', 'iPhone']),
        info: appleHealth,
        ...archiveOf([], [streamed(xmlPath, xml, 50, MAX_READ_BYTES + 1), file(routePath)]),
      })

      expect(api.sent.map((body) => body.path)).toEqual([routePath])
      expect(result.local).toEqual([
        { message: 'Nothing in it to send from the sources chosen', outcome: 'skipped', path: xmlPath },
      ])
      expect(result).toMatchObject({ sent: 2, total: 2 })
    })

    test('a file that cannot be read whole is too large where the archive cannot stream it', async () => {
      const api = fakeApi()
      const { stream: _stream, ...unstreamed } = streamed(xmlPath, xml, 50, MAX_READ_BYTES + 1)

      const result = await runArchiveImport({
        api,
        encode: identity,
        info: appleHealth,
        ...archiveOf([], [unstreamed]),
      })

      expect(result.local).toEqual([{ message: TOO_LARGE_TO_READ, outcome: 'skipped', path: xmlPath }])
      expect(api.sent).toEqual([])
    })

    test('a file that ends in the middle of an element fails here, after the parts cut before it', async () => {
      const api = fakeApi()

      const result = await runArchiveImport({
        api,
        encode: identity,
        info: appleHealth,
        xmlParts: { maxElements: 1 },
        ...archiveOf([], [streamed(xmlPath, xml.slice(0, xml.indexOf(records[3]) + 20)), file(routePath)]),
      })

      expect(api.sent.map((body) => body.path).sort()).toEqual([
        `${xmlPath}#00001`,
        `${xmlPath}#00002`,
        `${xmlPath}#00003`,
        routePath,
      ])
      expect(result.local).toEqual([
        { message: 'The XML ends in the middle of an element', outcome: 'failed', path: xmlPath },
      ])
      expect(result).toMatchObject({ sent: 5, total: 5 })
    })

    test('aborting stops the reading where it is', async () => {
      const api = fakeApi()
      const controller = new AbortController()

      const running = runArchiveImport({
        api,
        concurrency: 1,
        encode: identity,
        info: appleHealth,
        onProgress: (progress) => {
          if (progress.sent === 2) controller.abort()
        },
        signal: controller.signal,
        xmlParts: { maxElements: 1 },
        ...archiveOf([], [streamed(xmlPath, xml), file(routePath)]),
      })

      await expect(running).rejects.toMatchObject({ name: 'AbortError' })
      expect(api.sent.map((body) => body.path)).toEqual([`${xmlPath}#00001`, `${xmlPath}#00002`])
      expect(api.completed).toBe(0)
    })

    test('scanXmlSources counts the elements of each source, the most first, reporting what it has read', async () => {
      const reads: [number, number][] = []
      const { archive, listing } = archiveOf(
        [],
        [streamed(xmlPath, xml), streamed('other/export.xml', xml), file(routePath)],
      )

      const sources = await scanXmlSources(appleHealth, archive, listing, {
        onProgress: (read, size) => reads.push([read, size]),
      })

      expect(sources).toEqual([
        { count: 6, name: 'Watch' },
        { count: 2, name: 'iPhone' },
      ])
      expect(reads.at(-1)).toEqual([xml.length * 2, xml.length * 2])
    })

    test('scanXmlSources stops when aborted', async () => {
      const controller = new AbortController()
      controller.abort()
      const { archive, listing } = archiveOf([], [streamed(xmlPath, xml)])

      await expect(
        scanXmlSources(appleHealth, archive, listing, { signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' })
    })

    test('sourceCounts puts the source with the most elements first, then by name', () => {
      expect(
        sourceCounts(
          new Map([
            ['b', 1],
            ['a', 1],
            ['c', 5],
          ]),
        ),
      ).toEqual([
        { count: 5, name: 'c' },
        { count: 1, name: 'a' },
        { count: 1, name: 'b' },
      ])
    })
  })

  test('reports how much of the archive is read, in whole percent', async () => {
    const api = fakeApi()
    const updates: ImportProgress[] = []

    await runArchiveImport({
      api,
      encode: identity,
      info: strava,
      onProgress: (progress) => updates.push(progress),
      ...archiveOf([], [file('activities/1.fit')], {
        progress: [
          [50, 200],
          [100, 200],
          [101, 200],
          [200, 200],
        ],
      }),
    })

    const changes = updates.filter((update, i) => update.read !== updates[i - 1]?.read)
    expect(changes.map((update) => update.read)).toEqual([25, 50, 100])
  })
})

describe('waitFor', () => {
  test('resolves after the wait, taking its listener off the signal', async () => {
    const { signal } = new AbortController()
    const added = vi.spyOn(signal, 'addEventListener')
    const removed = vi.spyOn(signal, 'removeEventListener')

    await waitFor(1, signal)

    expect(added).toHaveBeenCalledTimes(1)
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1])
  })

  test('rejects as aborted when the signal aborts while it waits, or had already', async () => {
    const controller = new AbortController()
    const waiting = waitFor(60_000, controller.signal)
    controller.abort()

    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
    await expect(waitFor(1, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('isTransientError', () => {
  test('a gateway or busy-server status, or no response at all, may succeed when sent again', () => {
    for (const status of [408, 429, 502, 503, 504]) {
      expect(isTransientError(httpError('x', status))).toBe(true)
    }
    expect(isTransientError(new Error('Network Error'))).toBe(true)
  })

  test('a client or server error, or a cancelled request, is final', () => {
    for (const status of [400, 404, 409, 413, 500]) {
      expect(isTransientError(httpError('x', status))).toBe(false)
    }
    expect(isTransientError(new DOMException('cancelled', 'AbortError'))).toBe(false)
  })
})

describe('encodeForUpload', () => {
  const inflate = async (base64: string) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return new TextDecoder().decode(await new Response(stream).arrayBuffer())
  }

  test('gzips a file that is not gzip yet', async () => {
    const encoded = await encodeForUpload(new TextEncoder().encode('Activity ID\n1\n'))

    expect(encoded.encoding).toBe('gzip')
    expect(await inflate(encoded.content_base64)).toBe('Activity ID\n1\n')
  })

  test('sends a gzip file as it is', async () => {
    const gz = await gzipBytes(new TextEncoder().encode('<gpx/>'))

    expect(await encodeForUpload(gz)).toEqual({ content_base64: toBase64(gz) })
  })

  test('toBase64 matches btoa, also past one chunk', () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256)

    expect(toBase64(bytes)).toBe(btoa(String.fromCharCode(...bytes)))
  })
})
