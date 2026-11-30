import {
  ARCHIVE_IMPORT_MAX_BASE64_LENGTH,
  type ArchiveImportFileResult,
  type ArchiveImportRun,
  type ArchiveImportSource,
  type ImportArchiveFileBody,
} from '@aurboda/api-spec'

import type { ArchiveEntries, ArchiveFile } from './archiveEntries'

export interface ArchiveImportApi {
  start: (source: ArchiveImportSource) => Promise<ArchiveImportRun>
  sendFile: (
    runId: string,
    body: ImportArchiveFileBody,
    signal?: AbortSignal,
  ) => Promise<ArchiveImportFileResult>
  check: (runId: string, paths: string[]) => Promise<string[]>
  complete: (runId: string) => Promise<ArchiveImportRun>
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
  /** Files sent, or given up on here. */
  sent: number
  total: number
  run?: ArchiveImportRun
  local: LocalOutcome[]
}

export interface RunArchiveImportOptions {
  source: ArchiveImportSource
  files: ArchiveEntries
  api: ArchiveImportApi
  encode?: (bytes: Uint8Array) => Promise<EncodedFile>
  onProgress?: (progress: ImportProgress) => void
  signal?: AbortSignal
  concurrency?: number
  /** Waits before each retry of a request that timed out or met a busy server; one entry per retry. */
  retryDelaysMs?: number[]
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export const CHECK_CHUNK = 1000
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

const errorText = (error: unknown): string => {
  const data = (error as { response?: { data?: { error?: unknown } } }).response?.data?.error
  if (typeof data === 'string') return data
  return error instanceof Error ? error.message : String(error)
}

const abortError = () => new DOMException('The import was cancelled', 'AbortError')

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

const waitFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(abortError())
      },
      { once: true },
    )
  })

/**
 * Starts an import, sends the index files, asks which item files are needed and sends those (a few at a
 * time), then completes it, a batch per call. A request that timed out or met a busy server is sent again after
 * `retryDelaysMs`. A request for an item that still fails is counted and the import goes on, until
 * `MAX_FAILURES_IN_A_ROW` fail in a row; an index file that fails stops it, as there is then nothing to check
 * the items against. Aborting stops it where it is, leaving the run open.
 */
export const runArchiveImport = async ({
  api,
  concurrency = 3,
  encode = encodeForUpload,
  files,
  onProgress = () => {},
  retryDelaysMs = RETRY_DELAYS_MS,
  signal,
  source,
  wait = waitFor,
}: RunArchiveImportOptions): Promise<ImportProgress> => {
  const progress: ImportProgress = { local: [], phase: 'starting', sent: 0, total: files.index.length }
  const report = (changes: Partial<ImportProgress>) => {
    Object.assign(progress, changes)
    onProgress({ ...progress, local: [...progress.local] })
  }
  const throwIfAborted = () => {
    if (signal?.aborted) throw abortError()
  }
  const withRetry = async <T>(call: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call()
      } catch (error) {
        if (signal?.aborted) throw abortError()
        if (attempt >= retryDelaysMs.length || !isTransientError(error)) throw error
        await wait(retryDelaysMs[attempt], signal)
      }
    }
  }
  let failuresInARow = 0
  let stopped: Error | null = null

  const sendOne = async (runId: string, file: ArchiveFile): Promise<void> => {
    try {
      const encoded = await encode(await file.read())
      if (encoded.content_base64.length > ARCHIVE_IMPORT_MAX_BASE64_LENGTH) {
        progress.local.push({ message: 'Too large', outcome: 'skipped', path: file.path })
      } else {
        const result = await withRetry(() => api.sendFile(runId, { ...encoded, path: file.path }, signal))
        progress.run = result.run
      }
      failuresInARow = 0
    } catch (error) {
      if (signal?.aborted) throw abortError()
      progress.local.push({ message: errorText(error), outcome: 'failed', path: file.path })
      failuresInARow++
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        stopped = new Error(`Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row: ${errorText(error)}`)
      }
    }
    report({ sent: progress.sent + 1 })
  }

  const sendAll = async (runId: string, queue: ArchiveFile[], workers: number) => {
    let next = 0
    const work = async () => {
      while (next < queue.length && !stopped) {
        throwIfAborted()
        await sendOne(runId, queue[next++])
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, queue.length)) }, work))
    if (stopped) throw stopped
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

  /** Each call must settle some of what is left, or the loop would not end. */
  const completeAll = async (runId: string): Promise<ArchiveImportRun> => {
    let left = Number.POSITIVE_INFINITY
    for (;;) {
      throwIfAborted()
      const completed = await withRetry(() => api.complete(runId))
      if (completed.status === 'completed') return completed
      if (completed.counts.indexed >= left) {
        throw new Error(`Completing the import made no progress: ${completed.counts.indexed} items left`)
      }
      left = completed.counts.indexed
      report({ run: completed })
    }
  }

  throwIfAborted()
  report({ phase: 'starting' })
  const run = await api.start(source)
  report({ phase: 'index', run })
  for (const file of files.index) await sendIndex(run.id, file)

  report({ phase: 'checking' })
  const needed = new Set<string>()
  for (let i = 0; i < files.items.length; i += CHECK_CHUNK) {
    throwIfAborted()
    const paths = files.items.slice(i, i + CHECK_CHUNK).map((file) => file.path)
    for (const path of await withRetry(() => api.check(run.id, paths))) needed.add(path)
  }
  const queue = files.items.filter((file) => needed.has(file.path))
  report({ phase: 'items', total: files.index.length + queue.length })
  await sendAll(run.id, queue, concurrency)

  report({ phase: 'completing' })
  report({ phase: 'done', run: await completeAll(run.id) })
  return { ...progress, local: [...progress.local] }
}
