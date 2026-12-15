import { describe, expect, test } from 'vitest'

import {
  createPgBossMessageQueue,
  fetchGroupHeads,
  type FetchedJob,
  type PgBossQueueClient,
} from './pg-boss-message-queue.ts'

interface FakeBossOptions {
  deleteError?: Error
  table?: string | null
  fetches?: FetchedJob[][]
}

const fakeBoss = ({ deleteError, fetches = [], table = 'job_common' }: FakeBossOptions = {}) => {
  const calls = {
    createQueue: [] as unknown[][],
    deleteJob: [] as unknown[][],
    executeSql: [] as { text: string; values: unknown[] | undefined }[],
    insert: [] as unknown[][],
    send: [] as unknown[][],
  }
  const events: string[] = []
  let fetchCount = 0
  const boss = {
    createQueue: async (...args: unknown[]) => {
      calls.createQueue.push(args)
    },
    deleteJob: async (name: string, id: string) => {
      calls.deleteJob.push([name, id])
      events.push(`delete ${id}`)
      if (deleteError) throw deleteError
      return { affected: 1, jobs: [], requested: 1 }
    },
    getDb: () => ({
      executeSql: async (text: string, values?: unknown[]) => {
        calls.executeSql.push({ text, values })
        return { rows: fetches[fetchCount++] ?? [] }
      },
    }),
    getQueue: async () => (table == null ? null : { table }),
    insert: async (...args: unknown[]) => {
      calls.insert.push(args)
      return null
    },
    send: async (...args: unknown[]) => {
      const n = (args[1] as { n?: number }).n
      events.push(`send ${n} start`)
      await new Promise((resolve) => setImmediate(resolve))
      calls.send.push(args)
      events.push(`send ${n} end`)
      return 'job-id'
    },
  } as unknown as PgBossQueueClient
  return { boss, calls, events }
}

const delay = (ms: number) => Temporal.Duration.from({ milliseconds: ms })

const waitFor = async (probe: () => boolean) => {
  const deadline = Date.now() + 5000
  while (!probe()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const FAST = { pollingIntervalSeconds: 0.005 }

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

  test('refuses a queue table name it could not put in SQL as it is', async () => {
    const { boss } = fakeBoss({ table: 'job; DROP TABLE x' })
    await expect(createPgBossMessageQueue(boss, 'q')).rejects.toThrow('table name')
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

  test('enqueueMany with an ordering key sends the messages one after the other, in order', async () => {
    const { boss, calls, events } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueueMany!([{ n: 1 }, { n: 2 }, { n: 3 }], { delay: delay(2000), orderingKey: 'k' })
    expect(events).toEqual([
      'send 1 start',
      'send 1 end',
      'send 2 start',
      'send 2 end',
      'send 3 start',
      'send 3 end',
    ])
    const options = { group: { id: 'k' }, retryLimit: 0, startAfter: 2 }
    expect(calls.send).toEqual([
      ['q', { n: 1 }, options],
      ['q', { n: 2 }, options],
      ['q', { n: 3 }, options],
    ])
    expect(calls.insert).toEqual([])
  })

  test('enqueues many messages without an ordering key in one insert', async () => {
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
    expect(calls.send).toEqual([])
  })

  test('enqueueMany with nothing inserts nothing', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    await queue.enqueueMany!([])
    expect(calls.insert).toEqual([])
  })

  test('listen claims group heads from the queue’s table, hands each to the handler, deletes it, and stops when the signal aborts', async () => {
    const { boss, calls, events } = fakeBoss({ fetches: [[{ data: { n: 1 }, id: 'j1' }]] })
    const queue = await createPgBossMessageQueue(boss, 'q', { ...FAST, localConcurrency: 2 })
    const abort = new AbortController()
    const listening = queue.listen((message) => void events.push(`handle ${JSON.stringify(message)}`), {
      signal: abort.signal,
    })
    await waitFor(() => calls.deleteJob.length === 1)
    expect(events).toEqual(['handle {"n":1}', 'delete j1'])
    expect(calls.executeSql[0].text).toContain('pgboss.job_common')
    expect(calls.executeSql[0].values).toEqual(['q', 2])
    abort.abort()
    await listening
    const fetchesAtStop = calls.executeSql.length
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls.executeSql).toHaveLength(fetchesAtStop)
  })

  test('listen falls back to the parent job table when the queue is not listed', async () => {
    const { boss, calls } = fakeBoss({ table: null })
    const queue = await createPgBossMessageQueue(boss, 'q', FAST)
    const abort = new AbortController()
    const listening = queue.listen(() => {}, { signal: abort.signal })
    await waitFor(() => calls.executeSql.length > 0)
    expect(calls.executeSql[0].text).toContain('pgboss.job ')
    abort.abort()
    await listening
  })

  test('a handler error is logged and the job is still deleted', async () => {
    const { boss, calls } = fakeBoss({ fetches: [[{ data: {}, id: 'j1' }]] })
    const warnings: unknown[][] = []
    const queue = await createPgBossMessageQueue(boss, 'q', {
      ...FAST,
      logWarn: (message, error) => void warnings.push([message, error]),
    })
    const abort = new AbortController()
    const listening = queue.listen(
      () => {
        throw new Error('boom')
      },
      { signal: abort.signal },
    )
    await waitFor(() => calls.deleteJob.length === 1)
    expect(calls.deleteJob).toEqual([['q', 'j1']])
    expect(warnings).toEqual([[expect.stringContaining('q job failed'), new Error('boom')]])
    abort.abort()
    await listening
  })

  test('a failed delete is logged', async () => {
    const { boss, calls } = fakeBoss({
      deleteError: new Error('db down'),
      fetches: [[{ data: {}, id: 'j1' }]],
    })
    const warnings: unknown[][] = []
    const queue = await createPgBossMessageQueue(boss, 'q', {
      ...FAST,
      logWarn: (message, error) => void warnings.push([message, error]),
    })
    const abort = new AbortController()
    const listening = queue.listen(() => {}, { signal: abort.signal })
    await waitFor(() => warnings.length === 1)
    expect(calls.deleteJob).toEqual([['q', 'j1']])
    expect(warnings).toEqual([[expect.stringContaining('delete a finished q job'), new Error('db down')]])
    abort.abort()
    await listening
  })

  test('listen with an already aborted signal claims nothing', async () => {
    const { boss, calls } = fakeBoss()
    const queue = await createPgBossMessageQueue(boss, 'q')
    const abort = new AbortController()
    abort.abort()
    await queue.listen(() => {}, { signal: abort.signal })
    expect(calls.executeSql).toEqual([])
  })
})

describe('fetchGroupHeads', () => {
  test('claims from the given table with the queue name and the limit', async () => {
    const executed: { text: string; values: unknown[] | undefined }[] = []
    const rows = [{ data: { n: 1 }, id: 'j1' }]
    const db = {
      executeSql: async (text: string, values?: unknown[]) => {
        executed.push({ text, values })
        return { rows }
      },
    }
    expect(await fetchGroupHeads(db, 'j0123abc', 'q', 3)).toEqual(rows)
    expect(executed[0].text).toContain('pgboss.j0123abc')
    expect(executed[0].text).toContain('FOR UPDATE SKIP LOCKED')
    expect(executed[0].values).toEqual(['q', 3])
  })

  test('refuses a table name it could not put in SQL as it is', async () => {
    const db = { executeSql: async () => ({ rows: [] }) }
    await expect(fetchGroupHeads(db, 'Job"x', 'q', 1)).rejects.toThrow('table name')
  })
})
