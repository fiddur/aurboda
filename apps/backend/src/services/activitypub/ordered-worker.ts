import { setTimeout as sleepFor } from 'node:timers/promises'

export interface OrderedWorkerDeps<J> {
  /** Claims up to `limit` jobs. */
  fetch: (limit: number) => Promise<J[]>
  /** Runs one job to its end, including handing it back to the queue. */
  run: (job: J) => Promise<void>
  concurrency: number
  pollingIntervalMs: number
  signal?: AbortSignal
  /** Waits `ms`, or less if `signal` aborts; never rejects. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  logWarn: (message: string, error: unknown) => void
}

const defaultSleep = async (ms: number, signal: AbortSignal): Promise<void> => {
  try {
    await sleepFor(ms, undefined, { signal })
  } catch (error) {
    if (!signal.aborted) throw error
  }
}

/**
 * One fetch loop keeping up to `concurrency` jobs in flight. A finished job wakes the loop at once,
 * so the next job of its group (fetchable only once this one is gone) starts without waiting a
 * polling interval. Resolves once `signal` aborts and every job in flight has settled.
 */
export const runOrderedWorker = async <J>(deps: OrderedWorkerDeps<J>): Promise<void> => {
  const signal = deps.signal ?? new AbortController().signal
  const sleep = deps.sleep ?? defaultSleep
  const inFlight = new Set<Promise<void>>()
  let woken = false
  let waiter: AbortController | null = null

  const wakeUp = () => {
    woken = true
    waiter?.abort()
  }

  const idle = async () => {
    if (woken || signal.aborted) {
      woken = false
      return
    }
    waiter = new AbortController()
    try {
      await sleep(deps.pollingIntervalMs, waiter.signal)
    } finally {
      waiter = null
      woken = false
    }
  }

  const start = (job: J) => {
    const running: Promise<void> = deps
      .run(job)
      .catch((error: unknown) => deps.logWarn('⚠️ A queued job failed:', error))
      .finally(() => {
        inFlight.delete(running)
        wakeUp()
      })
    inFlight.add(running)
  }

  signal.addEventListener('abort', wakeUp, { once: true })
  try {
    while (!signal.aborted) {
      const free = deps.concurrency - inFlight.size
      if (free > 0) {
        try {
          for (const job of await deps.fetch(free)) start(job)
        } catch (error) {
          deps.logWarn('⚠️ Could not fetch queued jobs:', error)
          woken = false
        }
      }
      await idle()
    }
  } finally {
    signal.removeEventListener('abort', wakeUp)
  }
  await Promise.all(inFlight)
}
