import { Worker } from 'node:worker_threads'

import type { CalendarFeed } from './feed.ts'

import { createWorkerPool, type WorkerPoolOptions } from '../../services/worker-pool.ts'

export interface FeedJob {
  ics: string
  now: Date
}

export type FeedJobAnswer = { error: string } | { feed: CalendarFeed }

export type CalendarFeedReader = (ics: string, now: Date) => Promise<CalendarFeed>

const MAX_WORKERS = 1
const IDLE_MS = 30_000
/** More than the time `parseCalendarFeed` gives itself, which it cannot check while node-ical reads. */
const LIMIT_MS = 15_000

const startFeedWorker = () =>
  new Worker(new URL('./feed-worker.ts', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  })

export interface CalendarFeedReaderOptions extends Partial<Omit<WorkerPoolOptions, 'name'>> {
  /** How long one feed may take. */
  limitMs?: number
}

/** Parses and expands feeds without holding up the event loop, also small ones: one dense rule takes seconds. */
export const createCalendarFeedReader = ({
  idleMs = IDLE_MS,
  limitMs = LIMIT_MS,
  maxWorkers = MAX_WORKERS,
  startWorker = startFeedWorker,
}: CalendarFeedReaderOptions = {}): CalendarFeedReader => {
  const run = createWorkerPool<FeedJob, FeedJobAnswer>({
    idleMs,
    maxWorkers,
    name: 'calendar feed',
    startWorker,
  })
  return async (ics, now) => {
    const answer = await run({ ics, now }, limitMs)
    if (answer === 'timeout') throw new Error('The calendar takes too long or too much memory to read')
    if ('error' in answer) throw new Error(answer.error)
    return answer.feed
  }
}

export const readCalendarFeed = createCalendarFeedReader()
