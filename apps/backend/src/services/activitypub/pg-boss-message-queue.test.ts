import { describe, expect, test } from 'vitest'

import { createPgBossMessageQueue, type PgBossQueueClient } from './pg-boss-message-queue.ts'

type Job = { id: string; data: object }
type WorkHandler = (jobs: Job[]) => Promise<void>

const fakeBoss = (deleteError?: Error) => {
  const calls = {
    createQueue: [] as unknown[][],
    deleteJob: [] as unknown[][],
    insert: [] as unknown[][],
    offWork: [] as unknown[][],
    send: [] as unknown[][],
    work: [] as unknown[][],
  }
  let handler: WorkHandler | null = null
  const boss = {
    createQueue: async (...args: unknown[]) => {
      calls.createQueue.push(args)
    },
    deleteJob: async (...args: unknown[]) => {
      calls.deleteJob.push(args)
      if (deleteError) throw deleteError
      return { affected: 1, jobs: [], requested: 1 }
    },
    insert: async (...args: unknown[]) => {
      calls.insert.push(args)
      return null
    },
    offWork: async (...args: unknown[]) => {
      calls.offWork.push(args)
    },
    send: async (...args: unknown[]) => {
      calls.send.push(args)
      return 'job-id'
    },
    work: async (name: string, options: unknown, work: WorkHandler) => {
      calls.work.push([name, options])
      handler = work
      return 'worker-id'
    },
  } as unknown as PgBossQueueClient
  return { boss, calls, deliver: (jobs: Job[]) => handler!(jobs) }
}

const delay = (ms: number) => Temporal.Duration.from({ milliseconds: ms })

const nextTick = () => new Promise((resolve) => setImmediate(resolve))

describe('pg-boss message queue', () => {
  test('creates its queue without pg-boss retries and with a bounded retention', async () => {
    const { boss, calls } = fakeBoss()
    await createPgBossMessageQueue(boss, 'fedify-outbox')
    expect(calls.createQueue).toEqual([['fedify-outbox', { deleteAfterSeconds: 3600, retryLimit: 0 }]])
  })

  test('leaves the retries to Fedify', async () => {
    const { boss } = fakeBoss()
    expect((await createPgBossMessageQueue(boss, 'q')).nativeRetrial).toBe(false)
  })

  test('enqueues a message to start at once', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueue({ type: 'outbox' })
    expect(calls.send).toEqual([['q', { type: 'outbox' }, { retryLimit: 0 }]])
  })

  test('enqueues a delayed message to start after the delay, in seconds', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueue({ type: 'outbox' }, { delay: delay(90_500) })
    expect(calls.send).toEqual([['q', { type: 'outbox' }, { retryLimit: 0, startAfter: 90.5 }]])
  })

  test('enqueues a message with an ordering key in a pg-boss group of that key', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueue({ type: 'outbox' }, { orderingKey: 'k' })
    expect(calls.send).toEqual([['q', { type: 'outbox' }, { group: { id: 'k' }, retryLimit: 0 }]])
  })

  test('enqueues a delayed message with an ordering key with both the delay and the group', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueue({ type: 'outbox' }, { delay: delay(1000), orderingKey: 'k' })
    expect(calls.send).toEqual([
      ['q', { type: 'outbox' }, { group: { id: 'k' }, retryLimit: 0, startAfter: 1 }],
    ])
  })

  test('an empty ordering key puts the message in no group', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueue({ type: 'outbox' }, { orderingKey: '' })
    expect(calls.send).toEqual([['q', { type: 'outbox' }, { retryLimit: 0 }]])
  })

  test('enqueueMany with an ordering key puts every message in its group', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueueMany!([{ n: 1 }, { n: 2 }], { orderingKey: 'k' })
    expect(calls.insert).toEqual([
      [
        'q',
        [
          { data: { n: 1 }, group: { id: 'k' }, retryLimit: 0 },
          { data: { n: 2 }, group: { id: 'k' }, retryLimit: 0 },
        ],
      ],
    ])
  })

  test('enqueues many messages in one insert', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueueMany!([{ n: 1 }, { n: 2 }], { delay: delay(2000) })
    expect(calls.insert).toEqual([
      [
        'q',
        [
          { data: { n: 1 }, retryLimit: 0, startAfter: 2 },
          { data: { n: 2 }, retryLimit: 0, startAfter: 2 },
        ],
      ],
    ])
  })

  test('enqueueMany with nothing inserts nothing', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueueMany!([])
    expect(calls.insert).toEqual([])
  })

  test('listen hands each job to the handler, then deletes it, and stops working when the signal aborts', async () => {
    const { boss, calls, deliver } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q', {
      localConcurrency: 2,
      pollingIntervalSeconds: 1,
    })
    const events: unknown[] = []
    const realDelete = boss.deleteJob
    boss.deleteJob = async (name, id) => {
      events.push(['delete', name, id])
      return realDelete(name, id)
    }
    const abort = new AbortController()
    let stopped = false
    const listening = queue
      .listen((message) => void events.push(['handle', message]), { signal: abort.signal })
      .then(() => {
        stopped = true
      })
    await nextTick()
    expect(calls.work).toEqual([
      ['q', { batchSize: 1, localConcurrency: 2, localGroupConcurrency: 1, pollingIntervalSeconds: 1 }],
    ])

    await deliver([{ data: { n: 1 }, id: 'j1' }])
    expect(events).toEqual([
      ['handle', { n: 1 }],
      ['delete', 'q', 'j1'],
    ])
    expect(stopped).toBe(false)

    abort.abort()
    await listening
    expect(calls.offWork).toEqual([['q', { id: 'worker-id', wait: true }]])
  })

  test('a handler error fails the job (pg-boss does not retry it) and the job is still deleted', async () => {
    const { boss, calls, deliver } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    const abort = new AbortController()
    const listening = queue.listen(
      () => {
        throw new Error('boom')
      },
      { signal: abort.signal },
    )
    await nextTick()
    await expect(deliver([{ data: {}, id: 'j1' }])).rejects.toThrow('boom')
    expect(calls.deleteJob).toEqual([['q', 'j1']])
    abort.abort()
    await listening
  })

  test('a failed delete is logged and does not fail the job', async () => {
    const { boss, calls, deliver } = fakeBoss(new Error('db down'))
    const warnings: unknown[][] = []
    const queue = await createPgBossMessageQueue(boss, 'q', {
      logWarn: (message, error) => void warnings.push([message, error]),
    })
    const abort = new AbortController()
    const listening = queue.listen(() => {}, { signal: abort.signal })
    await nextTick()
    await expect(deliver([{ data: {}, id: 'j1' }])).resolves.toBeUndefined()
    expect(calls.deleteJob).toEqual([['q', 'j1']])
    expect(warnings).toEqual([[expect.stringContaining('q job'), new Error('db down')]])
    abort.abort()
    await listening
  })

  test('listen with an already aborted signal starts no worker', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    const abort = new AbortController()
    abort.abort()
    await queue.listen(() => {}, { signal: abort.signal })
    expect(calls.work).toEqual([])
  })
})
