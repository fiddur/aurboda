import { describe, expect, test } from 'vitest'

import { type OrderedWorkerDeps, runOrderedWorker } from './ordered-worker.ts'

const flush = async (times = 5) => {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve))
}

const deferred = () => {
  let resolve: () => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

interface Sleep {
  ms: number
  /** Ends the wait as if the polling interval had passed. */
  elapse: () => void
  woken: boolean
  done: boolean
}

/** A worker over scripted fetches, a manual sleep and jobs that end when the test says so. */
const harness = (script: (string[] | Error)[], overrides: Partial<OrderedWorkerDeps<string>> = {}) => {
  const events: string[] = []
  const fetchLimits: number[] = []
  const sleeps: Sleep[] = []
  const warnings: unknown[][] = []
  const jobs = new Map<string, ReturnType<typeof deferred>>()
  const abort = new AbortController()
  let fetches = 0

  const deps: OrderedWorkerDeps<string> = {
    concurrency: 2,
    fetch: async (limit) => {
      fetchLimits.push(limit)
      const step = script[Math.min(fetches++, script.length - 1)]
      events.push(`fetch ${limit}`)
      if (step instanceof Error) throw step
      return step
    },
    logWarn: (message, error) => void warnings.push([message, error]),
    pollingIntervalMs: 2000,
    run: async (job) => {
      events.push(`run ${job}`)
      const ending = deferred()
      jobs.set(job, ending)
      await ending.promise
      events.push(`deleted ${job}`)
    },
    signal: abort.signal,
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        const sleep: Sleep = {
          done: false,
          elapse: () => {
            sleep.done = true
            resolve()
          },
          ms,
          woken: false,
        }
        sleeps.push(sleep)
        signal.addEventListener('abort', () => {
          sleep.woken = !sleep.done
          sleep.done = true
          resolve()
        })
      }),
    ...overrides,
  }
  let finished = false
  const done = runOrderedWorker(deps).then(() => {
    finished = true
  })
  return {
    abort,
    done,
    end: (job: string) => jobs.get(job)?.resolve(),
    events,
    fail: (job: string, error: Error) => jobs.get(job)?.reject(error),
    fetchLimits,
    finished: () => finished,
    lastSleep: () => {
      const sleep = sleeps.at(-1)
      if (sleep == null) throw new Error('The worker has not slept yet')
      return sleep
    },
    sleeps,
    warnings,
  }
}

describe('runOrderedWorker', () => {
  test('fetches as many jobs as there are free slots', async () => {
    const worker = harness([['a'], []], { concurrency: 3 })
    await flush()
    worker.lastSleep().elapse()
    await flush()
    expect(worker.fetchLimits).toEqual([3, 2])
    worker.abort.abort()
    worker.end('a')
    await worker.done
  })

  test('fetches nothing while every slot is busy', async () => {
    const worker = harness([['a', 'b'], []])
    await flush()
    worker.lastSleep().elapse()
    await flush()
    expect(worker.fetchLimits).toEqual([2])
    worker.abort.abort()
    worker.end('a')
    worker.end('b')
    await worker.done
  })

  test('runs the jobs of one fetch at the same time', async () => {
    const worker = harness([['a', 'b'], []])
    await flush()
    expect(worker.events).toEqual(['fetch 2', 'run a', 'run b'])
    worker.abort.abort()
    worker.end('a')
    worker.end('b')
    await worker.done
  })

  test('a finished job wakes the next fetch at once, after the job is deleted', async () => {
    const worker = harness([['a'], [], ['b'], []])
    await flush()
    worker.lastSleep().elapse()
    await flush()
    expect(worker.events).toEqual(['fetch 2', 'run a', 'fetch 1'])
    worker.end('a')
    await flush()
    expect(worker.events).toEqual(['fetch 2', 'run a', 'fetch 1', 'deleted a', 'fetch 2', 'run b'])
    expect(worker.sleeps[1]).toMatchObject({ woken: true })
    worker.abort.abort()
    worker.end('b')
    await worker.done
  })

  test('a job that ends while a fetch runs is not missed', async () => {
    const fetching = deferred()
    let calls = 0
    const worker = harness([], {
      fetch: async () => {
        calls++
        if (calls === 1) return ['a']
        if (calls === 2) {
          await fetching.promise
          return []
        }
        return []
      },
    })
    await flush()
    worker.lastSleep().elapse()
    await flush()
    expect(calls).toBe(2)
    worker.end('a')
    await flush()
    fetching.resolve()
    await flush()
    expect(calls).toBe(3)
    worker.abort.abort()
    await worker.done
  })

  test('an empty fetch waits for the polling interval', async () => {
    const worker = harness([[]])
    await flush()
    expect(worker.sleeps).toHaveLength(1)
    expect(worker.lastSleep().ms).toBe(2000)
    expect(worker.fetchLimits).toEqual([2])
    worker.lastSleep().elapse()
    await flush()
    expect(worker.fetchLimits).toEqual([2, 2])
    worker.abort.abort()
    await worker.done
  })

  test('a failed fetch is logged and tried again after the polling interval', async () => {
    const error = new Error('db down')
    const worker = harness([error, []])
    await flush()
    expect(worker.warnings).toEqual([[expect.stringContaining('fetch'), error]])
    expect(worker.fetchLimits).toEqual([2])
    worker.lastSleep().elapse()
    await flush()
    expect(worker.fetchLimits).toEqual([2, 2])
    worker.abort.abort()
    await worker.done
  })

  test('a job whose run rejects is logged and frees its slot', async () => {
    const worker = harness([['a'], []])
    await flush()
    const error = new Error('boom')
    worker.fail('a', error)
    await flush()
    expect(worker.warnings).toEqual([[expect.stringContaining('job failed'), error]])
    expect(worker.fetchLimits.at(-1)).toBe(2)
    worker.abort.abort()
    await worker.done
  })

  test('an abort stops the fetching and resolves only once the job in flight has ended', async () => {
    const worker = harness([['a'], []])
    await flush()
    worker.abort.abort()
    await flush()
    expect(worker.finished()).toBe(false)
    const fetchesAtAbort = worker.fetchLimits.length
    worker.end('a')
    await worker.done
    expect(worker.events.at(-1)).toBe('deleted a')
    expect(worker.fetchLimits).toHaveLength(fetchesAtAbort)
  })

  test('an already aborted signal fetches nothing', async () => {
    const abort = new AbortController()
    abort.abort()
    const fetchLimits: number[] = []
    await runOrderedWorker({
      concurrency: 1,
      fetch: async (limit) => {
        fetchLimits.push(limit)
        return []
      },
      logWarn: () => {},
      pollingIntervalMs: 1000,
      run: async () => {},
      signal: abort.signal,
    })
    expect(fetchLimits).toEqual([])
  })

  test('waits with a real timer by default, which an abort cuts short', async () => {
    const abort = new AbortController()
    let fetches = 0
    const done = runOrderedWorker({
      concurrency: 1,
      fetch: async () => {
        fetches++
        return []
      },
      logWarn: () => {},
      pollingIntervalMs: 5,
      run: async () => {},
      signal: abort.signal,
    })
    while (fetches < 3) await new Promise((resolve) => setTimeout(resolve, 5))
    const startedAt = Date.now()
    abort.abort()
    await done
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })
})
