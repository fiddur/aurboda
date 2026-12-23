import {
  ARCHIVE_IMPORT_MAX_BASE64_LENGTH,
  type ArchiveImportFileResult,
  type ArchiveImportRun,
  type ArchiveImportSource,
  type ArchiveImportSourceInfo,
  type ImportArchiveFileBody,
  isSplitCsvPath,
  isSplitJsonPath,
  isSplitXmlPath,
  paddedPartPath,
} from '@aurboda/api-spec'

import type { ArchiveListing, ArchiveSource, ReadOptions } from './archiveSource'

import { type ArchiveFile, fileStream, MAX_READ_BYTES, TOO_LARGE_TO_READ } from './archiveEntries'
import { ARCHIVE_IMPORT_CSV_PART_BYTES, splitCsvRows } from './csvSplit'
import { ARCHIVE_IMPORT_JSON_PART_BYTES, splitJsonArray } from './jsonSplit'
import { countXmlSources, keepHealthElement, splitXml, textOf, type XmlSplitOptions } from './xmlSplit'

export interface ArchiveImportApi {
  start: (source: ArchiveImportSource) => Promise<ArchiveImportRun>
  sendFile: (
    runId: string,
    body: ImportArchiveFileBody,
    signal?: AbortSignal,
  ) => Promise<ArchiveImportFileResult>
  check: (runId: string, paths: string[]) => Promise<string[]>
  complete: (runId: string) => Promise<ArchiveImportRun>
  get: (runId: string) => Promise<ArchiveImportRun>
}

export type EncodedFile = Pick<ImportArchiveFileBody, 'content_base64' | 'encoding'>

export type ImportPhase = 'starting' | 'index' | 'checking' | 'items' | 'completing' | 'done'

/** A file this page did not get the server to take, and why. */
export interface LocalOutcome {
  path: string
  outcome: 'skipped' | 'failed'
  message: string
}

export interface ImportProgress {
  phase: ImportPhase
  /** Files and parts of files sent, or given up on here. */
  sent: number
  total: number
  /** How much of the archive is read, in percent, where it is read in order (tar) while the items are sent. */
  read?: number
  /** Requests waiting to be sent again after a timeout or a busy server. */
  retrying: number
  /** Requests whose file the server is still importing, waiting as it asked before being sent again. */
  working: number
  /** The file being cut into parts as it is read, and how much of it is read, in percent. */
  splitting?: { path: string; read: number }
  run?: ArchiveImportRun
  local: LocalOutcome[]
}

export interface RunArchiveImportOptions {
  info: ArchiveImportSourceInfo
  archive: ArchiveSource
  /** What `archive.list` found. */
  listing: ArchiveListing
  api: ArchiveImportApi
  encode?: (bytes: Uint8Array) => Promise<EncodedFile>
  onProgress?: (progress: ImportProgress) => void
  signal?: AbortSignal
  concurrency?: number
  /** Waits before each retry of a request that timed out or met a busy server; one entry per retry. */
  retryDelaysMs?: number[]
  /**
   * How long after its first send a request the server answers with `Retry-After` (still importing the file) is
   * sent again as it asks, without using up a retry.
   */
  stillWorkingLimitMs?: number
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
  /** The largest part a file the source splits as JSON is cut into. */
  partBytes?: number
  /** The largest part a file the source splits as CSV is cut into. */
  csvPartBytes?: number
  /** How large a part of a file the source splits as XML may grow. */
  xmlParts?: Pick<XmlSplitOptions, 'maxChars' | 'maxElements'>
  /** The sources (`sourceName`) whose elements are left out of a file the source splits as XML. */
  excludedSources?: ReadonlySet<string>
}

export const CHECK_CHUNK = 1000

const utf8 = new TextEncoder()
export const MAX_FAILURES_IN_A_ROW = 3

const isGzip = (bytes: Uint8Array): boolean => bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b

export const gzipBytes = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export const toBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)))
  }
  return btoa(chunks.join(''))
}

/** Gzips what is not gzip already, so the request carries less; the server inflates it. */
export const encodeForUpload = async (
  bytes: Uint8Array,
  compress: (bytes: Uint8Array) => Promise<Uint8Array> = gzipBytes,
): Promise<EncodedFile> =>
  isGzip(bytes)
    ? { content_base64: toBase64(bytes) }
    : { content_base64: toBase64(await compress(bytes)), encoding: 'gzip' }

const statusOf = (error: unknown): unknown =>
  (error as { response?: { status?: unknown } } | null)?.response?.status

const errorText = (error: unknown): string => {
  const data = (error as { response?: { data?: { error?: unknown } } }).response?.data?.error
  if (typeof data === 'string') return data
  return error instanceof Error ? error.message : String(error)
}

const abortError = () => new DOMException('The import was cancelled', 'AbortError')

/** Whole percent, so that progress changes a hundred times at most however large the archive. */
export const percentRead = (read: number, size: number): number =>
  size > 0 ? Math.floor((read * 100) / size) : 100

/** Passes the bytes on, telling `onRead` how many have gone through so far. */
const countingBytes = (onRead: (read: number) => void) => {
  let read = 0
  return new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      read += chunk.length
      onRead(read)
      controller.enqueue(chunk)
    },
  })
}

export interface SourceCount {
  name: string
  count: number
}

/** The sources, the one with the most elements first. */
export const sourceCounts = (counts: ReadonlyMap<string, number>): SourceCount[] =>
  [...counts]
    .map(([name, count]) => ({ count, name }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))

/**
 * The sources (`sourceName`) of the records and workouts in the files the source splits as XML, read once
 * through, for the person to choose from before the import.
 */
export const scanXmlSources = async (
  info: ArchiveImportSourceInfo,
  archive: ArchiveSource,
  listing: ArchiveListing,
  { onProgress, signal }: ReadOptions = {},
): Promise<SourceCount[]> => {
  const files = listing.items.filter((item) => isSplitXmlPath(info, item.path))
  const size = files.reduce((sum, file) => sum + file.size, 0)
  const counts = new Map<string, number>()
  let done = 0
  await archive.readItems(
    new Set(files.map((file) => file.path)),
    async (file) => {
      const bytes = fileStream(file).pipeThrough(
        countingBytes((read) => {
          signal?.throwIfAborted()
          onProgress?.(done + read, size)
        }),
      )
      for (const [name, count] of await countXmlSources(textOf(bytes))) {
        counts.set(name, (counts.get(name) ?? 0) + count)
      }
      done += file.size
    },
    { signal },
  )
  return sourceCounts(counts)
}

export const RETRY_DELAYS_MS = [5_000, 15_000, 45_000]

const TRANSIENT_STATUSES = new Set([408, 429, 502, 503, 504])

/**
 * A request that may succeed when sent again: no response at all, or a gateway or busy-server status. The
 * server's work for a file is idempotent, so a request the proxy gave up on is safe to repeat.
 */
export const isTransientError = (error: unknown): boolean => {
  const response = (error as { response?: { status?: unknown } } | null)?.response
  if (!response) return !(error instanceof DOMException && error.name === 'AbortError')
  return typeof response.status === 'number' && TRANSIENT_STATUSES.has(response.status)
}

const RETRY_AFTER_STATUSES = new Set([429, 503])
const MIN_RETRY_AFTER_MS = 1_000
const MAX_RETRY_AFTER_MS = 60_000

export const STILL_WORKING_LIMIT_MS = 30 * 60_000

const headerOf = (headers: unknown, name: string): unknown => {
  if (!headers || typeof headers !== 'object') return undefined
  const get = (headers as { get?: unknown }).get
  if (typeof get === 'function') return get.call(headers, name)
  return (headers as Record<string, unknown>)[name]
}

/**
 * How long a 503 or 429 answer asks to wait before sending again, when its `Retry-After` is a whole number of
 * seconds, kept between one second and a minute; null for any other answer (an HTTP date is not followed).
 */
export const retryAfterMs = (error: unknown): number | null => {
  const response = (error as { response?: { status?: unknown; headers?: unknown } } | null)?.response
  if (typeof response?.status !== 'number' || !RETRY_AFTER_STATUSES.has(response.status)) return null
  const value = headerOf(response.headers, 'retry-after')
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !/^\s*\d+\s*$/.test(text)) return null
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Number(text) * 1000))
}

export const waitFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/** Runs sends `limit` at a time. A send settles without rejecting: it records its own failure. */
const sendPool = (limit: number) => {
  const running = new Set<Promise<void>>()
  return {
    add: (send: Promise<void>) => {
      const task = send.finally(() => running.delete(task))
      running.add(task)
    },
    settled: () => Promise.all(running),
    /** Resolves once a send can start, calling `goOn` (which throws to stop) before and after each wait. */
    slot: async (goOn: () => void) => {
      goOn()
      while (running.size >= limit) {
        await Promise.race(running)
        goOn()
      }
    },
  }
}

/**
 * Starts an import, sends the index files, asks which item files are needed and sends those as the archive hands
 * them over (a few at a time, the reader kept no further ahead), then completes it, a batch per call. A file the
 * source splits is sent in parts, `<path>#<k>` (zero-padded to five digits for CSV and XML), each counted as a
 * file; one it splits as XML is read a piece at a time, cut into parts of whole elements (those of
 * `excludedSources` left out), and every part is answered before the next item is read. A request that timed out
 * or met a busy server is sent again after `retryDelaysMs`; one the server answers with `Retry-After` while it
 * still imports the file is sent again as it asks, for up to `stillWorkingLimitMs`, without counting as a retry.
 * A request for an item that still fails is counted and the import goes on, until `MAX_FAILURES_IN_A_ROW` fail
 * in a row; an index file that fails stops it, as there is then nothing to check the items against. Aborting
 * stops it where it is, leaving the run open.
 */
export const runArchiveImport = async ({
  api,
  archive,
  concurrency = 3,
  csvPartBytes = ARCHIVE_IMPORT_CSV_PART_BYTES,
  encode = encodeForUpload,
  excludedSources = new Set(),
  info,
  listing,
  now = Date.now,
  onProgress = () => {},
  partBytes = ARCHIVE_IMPORT_JSON_PART_BYTES,
  retryDelaysMs = RETRY_DELAYS_MS,
  signal,
  stillWorkingLimitMs = STILL_WORKING_LIMIT_MS,
  wait = waitFor,
  xmlParts = {},
}: RunArchiveImportOptions): Promise<ImportProgress> => {
  const progress: ImportProgress = {
    local: [],
    phase: 'starting',
    retrying: 0,
    sent: 0,
    total: listing.index.length,
    working: 0,
  }
  const report = (changes: Partial<ImportProgress>) => {
    Object.assign(progress, changes)
    onProgress({ ...progress, local: [...progress.local] })
  }
  const throwIfAborted = () => {
    if (signal?.aborted) throw abortError()
  }
  const withRetry = async <T>(call: () => Promise<T>): Promise<T> => {
    const firstSent = now()
    for (let attempt = 0; ; ) {
      try {
        return await call()
      } catch (error) {
        if (signal?.aborted) throw abortError()
        const asked = retryAfterMs(error)
        if (asked !== null && now() - firstSent < stillWorkingLimitMs) {
          report({ working: progress.working + 1 })
          try {
            await wait(asked, signal)
          } finally {
            report({ working: progress.working - 1 })
          }
          continue
        }
        if (attempt >= retryDelaysMs.length || !isTransientError(error)) throw error
        report({ retrying: progress.retrying + 1 })
        try {
          await wait(retryDelaysMs[attempt++], signal)
        } finally {
          report({ retrying: progress.retrying - 1 })
        }
      }
    }
  }
  let failuresInARow = 0
  let stopped: Error | null = null
  const goOn = () => {
    throwIfAborted()
    if (stopped) throw stopped
  }
  const skip = (path: string, message: string) => {
    progress.local.push({ message, outcome: 'skipped', path })
    failuresInARow = 0
  }
  const fail = (path: string, error: unknown) => {
    progress.local.push({ message: errorText(error), outcome: 'failed', path })
    failuresInARow++
    if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
      stopped = new Error(`Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row: ${errorText(error)}`)
    }
  }

  const sendOne = async (runId: string, path: string, bytes: Uint8Array): Promise<void> => {
    try {
      const encoded = await encode(bytes)
      if (encoded.content_base64.length > ARCHIVE_IMPORT_MAX_BASE64_LENGTH) {
        skip(path, 'Too large')
      } else {
        const result = await withRetry(() => api.sendFile(runId, { ...encoded, path }, signal))
        progress.run = result.run
        failuresInARow = 0
      }
    } catch (error) {
      if (signal?.aborted) return
      fail(path, error)
    }
    report({ sent: progress.sent + 1 })
  }

  const pool = sendPool(Math.max(1, concurrency))

  /**
   * Reads the file a piece at a time, sending each part as it is cut and a send can start, and returns once
   * every part is answered: the items after it may need what it holds (a route its workout).
   */
  const sendXmlParts = async (runId: string, file: ArchiveFile): Promise<void> => {
    await pool.slot(goOn)
    if (!file.stream && file.size > MAX_READ_BYTES) {
      skip(file.path, TOO_LARGE_TO_READ)
      report({ sent: progress.sent + 1 })
      return
    }
    report({ splitting: { path: file.path, read: 0 } })
    const onRead = (read: number) => {
      const percent = percentRead(read, file.size)
      if (percent !== progress.splitting?.read) report({ splitting: { path: file.path, read: percent } })
    }
    const parts = splitXml(textOf(fileStream(file).pipeThrough(countingBytes(onRead))), {
      ...xmlParts,
      keep: keepHealthElement(excludedSources),
    })
    let k = 0
    try {
      for (;;) {
        let next: IteratorResult<string>
        try {
          next = await parts.next()
        } catch (error) {
          throwIfAborted()
          fail(file.path, error)
          report({ sent: progress.sent + 1, total: progress.total + (k > 0 ? 1 : 0) })
          break
        }
        if (next.done) {
          if (k === 0) {
            skip(file.path, 'Nothing in it to send from the sources chosen')
            report({ sent: progress.sent + 1 })
          }
          break
        }
        k++
        if (k > 1) {
          await pool.slot(goOn)
          report({ total: progress.total + 1 })
        }
        pool.add(sendOne(runId, paddedPartPath(file.path, k), utf8.encode(next.value)))
      }
    } finally {
      await parts.return(undefined).catch(() => {})
    }
    await pool.settled()
    report({ splitting: undefined })
  }

  /** Reads the file once a send can start, and starts it, or its first part and the rest as sends end. */
  const sendItem = async (runId: string, file: ArchiveFile): Promise<void> => {
    if (isSplitXmlPath(info, file.path)) return sendXmlParts(runId, file)
    await pool.slot(goOn)
    if (file.size > MAX_READ_BYTES) {
      skip(file.path, TOO_LARGE_TO_READ)
      report({ sent: progress.sent + 1 })
      return
    }
    let bytes: Uint8Array
    try {
      bytes = await file.read()
    } catch (error) {
      throwIfAborted()
      fail(file.path, error)
      report({ sent: progress.sent + 1 })
      return
    }
    const csv = isSplitCsvPath(info, file.path)
    const parts = csv
      ? splitCsvRows(bytes, csvPartBytes)
      : isSplitJsonPath(info, file.path)
        ? splitJsonArray(bytes, partBytes)
        : [bytes]
    if (parts.length === 1) {
      pool.add(sendOne(runId, file.path, bytes))
      return
    }
    const partPath = csv ? paddedPartPath : (path: string, k: number) => `${path}#${k}`
    report({ total: progress.total + parts.length - 1 })
    for (const [i, part] of parts.entries()) {
      if (i > 0) await pool.slot(goOn)
      pool.add(sendOne(runId, partPath(file.path, i + 1), part))
    }
  }

  const sendIndex = async (runId: string, file: ArchiveFile): Promise<void> => {
    throwIfAborted()
    let result: ArchiveImportFileResult
    try {
      const encoded = await encode(await file.read())
      if (encoded.content_base64.length > ARCHIVE_IMPORT_MAX_BASE64_LENGTH) throw new Error('Too large')
      result = await withRetry(() => api.sendFile(runId, { ...encoded, path: file.path }, signal))
    } catch (error) {
      if (signal?.aborted) throw abortError()
      throw new Error(`Could not read ${file.path}: ${errorText(error)}`)
    }
    progress.run = result.run
    if (result.outcome === 'failed') {
      throw new Error(`Could not read ${file.path}: ${result.message ?? 'the server could not read it'}`)
    }
    report({ sent: progress.sent + 1 })
  }

  const onRead = (read: number, size: number) => {
    const percent = percentRead(read, size)
    if (percent !== progress.read) report({ read: percent })
  }

  /**
   * A complete whose answer was lost (the proxy gave up waiting) may have completed the run, so that its repeat
   * finds the run no longer open (409); the run then says whether it did.
   */
  const completeOnce = async (runId: string): Promise<ArchiveImportRun> => {
    try {
      return await withRetry(() => api.complete(runId))
    } catch (error) {
      if (statusOf(error) !== 409) throw error
      const current = await withRetry(() => api.get(runId))
      if (current.status === 'completed') return current
      throw error
    }
  }

  const checkReadable = async (): Promise<void> => {
    throwIfAborted()
    await archive.checkReadable?.()
    throwIfAborted()
  }

  /** Each call must settle some of what is left, or the loop would not end. */
  const completeAll = async (runId: string): Promise<ArchiveImportRun> => {
    let left = Number.POSITIVE_INFINITY
    for (;;) {
      throwIfAborted()
      const completed = await completeOnce(runId)
      if (completed.status === 'completed') return completed
      if (completed.counts.indexed >= left) {
        throw new Error(`Completing the import made no progress: ${completed.counts.indexed} items left`)
      }
      left = completed.counts.indexed
      report({ run: completed })
    }
  }

  await checkReadable()
  report({ phase: 'starting' })
  const run = await api.start(info.id)
  report({ phase: 'index', run })
  for (const file of listing.index) await sendIndex(run.id, file)

  report({ phase: 'checking' })
  const needed = new Set<string>()
  for (let i = 0; i < listing.items.length; i += CHECK_CHUNK) {
    throwIfAborted()
    const paths = listing.items.slice(i, i + CHECK_CHUNK).map((item) => item.path)
    for (const path of await withRetry(() => api.check(run.id, paths))) needed.add(path)
  }
  const wanted = listing.items.filter((item) => needed.has(item.path))
  report({ phase: 'items', total: listing.index.length + wanted.length })
  try {
    await archive.readItems(needed, (file) => sendItem(run.id, file), { onProgress: onRead, signal })
  } finally {
    await pool.settled()
  }
  goOn()

  report({ phase: 'completing' })
  report({ phase: 'done', run: await completeAll(run.id) })
  return { ...progress, local: [...progress.local] }
}
