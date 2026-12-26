import { parentPort } from 'node:worker_threads'

import type { ParseJob, ParseJobAnswer } from './off-thread.ts'

import { readActivityFileInline } from './parse.ts'

const errorOf = (error: unknown): ParseJobAnswer => ({
  error: error instanceof Error ? error.message : String(error),
})

const answer = async ({ bytes, fileName, keepFit, maxBytes }: ParseJob): Promise<ParseJobAnswer> => {
  try {
    return { file: await readActivityFileInline(bytes, fileName, { keepFit, maxBytes }) }
  } catch (error) {
    return errorOf(error)
  }
}

parentPort?.on('message', async (job: ParseJob) => {
  const reply = await answer(job)
  try {
    parentPort?.postMessage(reply)
  } catch (error) {
    parentPort?.postMessage(errorOf(error))
  }
})
parentPort?.postMessage('ready')
