import { parentPort } from 'node:worker_threads'

import type { FeedJob, FeedJobAnswer } from './off-thread.ts'

import { parseCalendarFeed } from './feed.ts'

const answer = ({ ics, now }: FeedJob): FeedJobAnswer => {
  try {
    return { feed: parseCalendarFeed(ics, now) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

parentPort?.on('message', (job: FeedJob) => parentPort?.postMessage(answer(job)))
parentPort?.postMessage('ready')
