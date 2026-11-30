import type { ArchiveImportRun, ImportArchiveFileBody } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { ArchiveFile } from './archiveEntries'

import {
  type ArchiveImportApi,
  CHECK_CHUNK,
  encodeForUpload,
  gzipBytes,
  type ImportProgress,
  isTransientError,
  RETRY_DELAYS_MS,
  runArchiveImport,
  toBase64,
} from './runArchiveImport'

/** An axios-like error: the server answered with `status`. */
const httpError = (message: string, status: number) =>
  Object.assign(new Error(message), { response: { status } })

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
      files: { index: [file('activities.csv')], items },
      onProgress: (progress) => updates.push(progress),
      source: 'strava',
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

  test('sends at most three files at a time', async () => {
    const api = fakeApi()
    const items = Array.from({ length: 10 }, (_, i) => file(`activities/${i}.fit`))

    await runArchiveImport({ api, encode: identity, files: { index: [], items }, source: 'strava' })

    expect(api.sent).toHaveLength(10)
    expect(api.maxInFlight).toBe(3)
  })

  test('counts a file too large to send as skipped here, without sending it', async () => {
    const api = fakeApi()

    const result = await runArchiveImport({
      api,
      encode: async () => ({ content_base64: 'A'.repeat(10_000_000) }),
      files: { index: [], items: [file('activities/1.gpx')] },
      source: 'strava',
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
      files: { index: [], items: [file('activities/1.gpx'), file('activities/2.gpx')] },
      source: 'strava',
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
        files: { index: [], items },
        source: 'strava',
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
    const files = { index: [file('activities.csv')], items: [file('activities/1.gpx')] }

    await expect(
      runArchiveImport({ api: unsent, encode: identity, files, source: 'strava' }),
    ).rejects.toThrow('Could not read activities.csv: cannot send activities.csv')
    await expect(
      runArchiveImport({ api: unread, encode: identity, files, source: 'strava' }),
    ).rejects.toThrow('Could not read activities.csv: activities.csv has no Activity ID column')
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
      files: { index: [file('activities.csv')], items: [] },
      onProgress: (progress) => updates.push(progress),
      source: 'strava',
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
      runArchiveImport({ api, encode: identity, files: { index: [], items: [] }, source: 'strava' }),
    ).rejects.toThrow('Completing the import made no progress: 10 items left')
    expect(api.completed).toBe(2)
  })

  test('sends again a file that timed out, waiting longer each time, and counts no failure', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'activities/1.gpx' ? 2 : 0) })
    const waits: number[] = []

    const result = await runArchiveImport({
      api,
      encode: identity,
      files: { index: [], items: [file('activities/1.gpx'), file('activities/2.gpx')] },
      source: 'garmin',
      wait: async (ms) => {
        waits.push(ms)
      },
    })

    expect(api.attempts.get('activities/1.gpx')).toBe(3)
    expect(waits).toEqual(RETRY_DELAYS_MS.slice(0, 2))
    expect(api.sent.map((body) => body.path).sort()).toEqual(['activities/1.gpx', 'activities/2.gpx'])
    expect(result.local).toEqual([])
  })

  test('gives up on a file that keeps timing out, and counts it failed', async () => {
    const api = fakeApi({ timeouts: (key) => (key === 'activities/1.gpx' ? Number.POSITIVE_INFINITY : 0) })

    const result = await runArchiveImport({
      api,
      encode: identity,
      files: { index: [], items: [file('activities/1.gpx'), file('activities/2.gpx')] },
      retryDelaysMs: [1, 1],
      source: 'garmin',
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
      files: { index: [], items: [file('activities/1.gpx')] },
      source: 'strava',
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
      files: { index: [], items: [file('activities/1.gpx')] },
      source: 'strava',
      wait: async () => {},
    })

    expect(api.attempts.get('check')).toBe(2)
    expect(api.attempts.get('complete')).toBe(2)
    expect(result.run?.status).toBe('completed')
  })

  test('aborting stops it and leaves the run open', async () => {
    const api = fakeApi()
    const controller = new AbortController()
    const items = Array.from({ length: 5 }, (_, i) => file(`activities/${i}.gpx`))

    const running = runArchiveImport({
      api,
      concurrency: 1,
      encode: identity,
      files: { index: [], items },
      onProgress: (progress) => {
        if (progress.sent === 2) controller.abort()
      },
      signal: controller.signal,
      source: 'strava',
    })

    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(api.sent).toHaveLength(2)
    expect(api.completed).toBe(0)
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
