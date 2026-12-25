import type { Worker } from 'node:worker_threads'

import type { RegexJobAnswer, RegexJobInput, RegexJobKind, RegexJobMessage } from './user-regex-jobs.ts'

const START_LIMIT_MS = 30_000

type Reply = { message: unknown } | 'timeout'

/** Running out of the worker's memory counts as a timeout: either way the job was more than it may use. */
const nextReply = (worker: Worker, limitMs: number): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer)
      worker.off('message', onMessage).off('error', onError).off('exit', onExit)
      finish()
    }
    const onMessage = (message: unknown) => settle(() => resolve({ message }))
    const onError = (error: Error & { code?: string }) =>
      settle(() => (error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? resolve('timeout') : reject(error)))
    const onExit = (code: number) =>
      settle(() => reject(new Error(`The regular expression worker stopped with exit code ${code}`)))
    // When this thread was itself held up, the reply may be waiting behind the timer: let it in first.
    const timer = setTimeout(() => setImmediate(() => settle(() => resolve('timeout'))), limitMs)
    worker.on('message', onMessage).on('error', onError).on('exit', onExit)
  })

export interface WorkerPoolOptions {
  idleMs: number
  maxWorkers: number
  startWorker: () => Worker
}

/**
 * At most `maxWorkers` workers, started when a job needs one and stopped after `idleMs` unused. The
 * time limit of a job starts when a running worker is given it; a worker that exceeds it is stopped.
 */
export const createWorkerPool = ({ idleMs, maxWorkers, startWorker }: WorkerPoolOptions) => {
  const idle = new Map<Worker, NodeJS.Timeout>()
  const waiting: (() => void)[] = []
  let busy = 0

  const acquireSlot = async (): Promise<void> => {
    if (busy < maxWorkers) busy++
    else await new Promise<void>((resolve) => waiting.push(resolve))
  }

  const releaseSlot = () => {
    const next = waiting.shift()
    if (next) next()
    else busy--
  }

  const takeIdle = (): Worker | undefined => {
    const worker = [...idle.keys()].at(-1)
    if (!worker) return undefined
    clearTimeout(idle.get(worker))
    idle.delete(worker)
    worker.ref()
    return worker
  }

  const park = (worker: Worker) => {
    worker.unref()
    const stop = () => {
      idle.delete(worker)
      void worker.terminate()
    }
    idle.set(worker, setTimeout(stop, idleMs).unref())
  }

  const start = async (): Promise<Worker> => {
    const worker = startWorker()
    worker.on('error', (error) => console.warn('⚠️ The regular expression worker failed:', error))
    worker.once('exit', () => {
      clearTimeout(idle.get(worker))
      idle.delete(worker)
    })
    if ((await nextReply(worker, START_LIMIT_MS)) === 'timeout') {
      await worker.terminate()
      throw new Error('The regular expression worker did not start')
    }
    return worker
  }

  const runOn = async (worker: Worker, job: RegexJobMessage, limitMs: number): Promise<Reply> => {
    let reply: Reply = 'timeout'
    try {
      worker.postMessage(job)
      reply = await nextReply(worker, limitMs)
      return reply
    } finally {
      if (reply === 'timeout') await worker.terminate()
      else park(worker)
    }
  }

  return async <K extends RegexJobKind>(
    kind: K,
    input: RegexJobInput<K>,
    limitMs: number,
  ): Promise<RegexJobAnswer<K> | 'timeout'> => {
    await acquireSlot()
    try {
      const reply = await runOn(takeIdle() ?? (await start()), { input, kind }, limitMs)
      return reply === 'timeout' ? reply : (reply.message as RegexJobAnswer<K>)
    } finally {
      releaseSlot()
    }
  }
}
