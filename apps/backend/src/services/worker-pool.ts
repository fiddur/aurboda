import type { Worker } from 'node:worker_threads'

const START_LIMIT_MS = 30_000

type Reply = { message: unknown } | 'timeout'

/** Running out of the worker's memory counts as a timeout: either way the job was more than it may use. */
const nextReply = (worker: Worker, limitMs: number, name: string): Promise<Reply> =>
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
      settle(() => reject(new Error(`The ${name} worker stopped with exit code ${code}`)))
    // When this thread was itself held up, the reply may be waiting behind the timer: let it in first.
    const timer = setTimeout(() => setImmediate(() => settle(() => resolve('timeout'))), limitMs)
    worker.on('message', onMessage).on('error', onError).on('exit', onExit)
  })

export interface WorkerPoolOptions {
  idleMs: number
  maxWorkers: number
  /** What the workers do, for messages: `The <name> worker …`. */
  name: string
  startWorker: () => Worker
}

/**
 * At most `maxWorkers` workers, started when a job needs one and stopped after `idleMs` unused. A
 * worker posts one message when it is ready and one answer per job. The time limit of a job starts
 * when a running worker is given it; a worker that exceeds it is stopped.
 */
export const createWorkerPool = <Job, Answer>({
  idleMs,
  maxWorkers,
  name,
  startWorker,
}: WorkerPoolOptions): ((job: Job, limitMs: number) => Promise<Answer | 'timeout'>) => {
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
    worker.on('error', (error) => console.warn(`⚠️ The ${name} worker failed:`, error))
    worker.once('exit', () => {
      clearTimeout(idle.get(worker))
      idle.delete(worker)
    })
    if ((await nextReply(worker, START_LIMIT_MS, name)) === 'timeout') {
      await worker.terminate()
      throw new Error(`The ${name} worker did not start`)
    }
    return worker
  }

  const runOn = async (worker: Worker, job: Job, limitMs: number): Promise<Reply> => {
    let reply: Reply = 'timeout'
    try {
      worker.postMessage(job)
      reply = await nextReply(worker, limitMs, name)
      return reply
    } finally {
      if (reply === 'timeout') await worker.terminate()
      else park(worker)
    }
  }

  return async (job, limitMs) => {
    await acquireSlot()
    try {
      const reply = await runOn(takeIdle() ?? (await start()), job, limitMs)
      return reply === 'timeout' ? reply : (reply.message as Answer)
    } finally {
      releaseSlot()
    }
  }
}
