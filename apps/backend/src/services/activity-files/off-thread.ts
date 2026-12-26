import { Worker } from 'node:worker_threads'

import type { ActivityFileReader, ParsedActivityFile } from './types.ts'

import { createWorkerPool, type WorkerPoolOptions } from '../worker-pool.ts'
import { assertWithinCap, isGzip, MAX_ACTIVITY_FILE_BYTES, readActivityFileInline } from './parse.ts'

export type { ActivityFileReader } from './types.ts'

export interface ParseJob {
  bytes: Uint8Array
  fileName: string
  keepFit: boolean
  maxBytes: number
}

export type ParseJobAnswer = { error: string } | { file: ParsedActivityFile | null }

const INLINE_BELOW_BYTES = 512 * 1024
const MAX_WORKERS = 1
const IDLE_MS = 30_000
const LIMIT_MS = 60_000

const startParseWorker = () => new Worker(new URL('./parse-worker.ts', import.meta.url))

/** Posting a view clones the whole buffer behind it, so a partial view is copied out first. */
const cloneable = (raw: Uint8Array): Uint8Array =>
  raw.byteLength === raw.buffer.byteLength ? raw : new Uint8Array(raw)

export interface ActivityFileReaderOptions extends Partial<Omit<WorkerPoolOptions, 'name'>> {
  /** The largest file read on this thread; a gzipped one never is, as its inflated size is unknown. */
  inlineBelowBytes?: number
  /** How long one file may take. */
  limitMs?: number
}

/** Reads activity files without holding up the event loop. The caller's bytes stay usable. */
export const createActivityFileReader = ({
  idleMs = IDLE_MS,
  inlineBelowBytes = INLINE_BELOW_BYTES,
  limitMs = LIMIT_MS,
  maxWorkers = MAX_WORKERS,
  startWorker = startParseWorker,
}: ActivityFileReaderOptions = {}): ActivityFileReader => {
  const run = createWorkerPool<ParseJob, ParseJobAnswer>({
    idleMs,
    maxWorkers,
    name: 'activity file',
    startWorker,
  })

  return async (raw, fileName, { keepFit = false, maxBytes = MAX_ACTIVITY_FILE_BYTES } = {}) => {
    assertWithinCap(raw, fileName, maxBytes)
    if (raw.length <= inlineBelowBytes && !isGzip(raw)) {
      return readActivityFileInline(raw, fileName, { keepFit, maxBytes })
    }
    const answer = await run({ bytes: cloneable(raw), fileName, keepFit, maxBytes }, limitMs)
    if (answer === 'timeout') throw new Error(`${fileName} took too long or too much memory to read`)
    if ('error' in answer) throw new Error(answer.error)
    return answer.file
  }
}

export const readActivityFile = createActivityFileReader()
