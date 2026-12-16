import type { MessageQueue } from '@fedify/fedify'

import * as PgBossModule from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import type { PgBoss } from '../pg-boss.ts'

import { getTestConnectionUri, getTestDbClient, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { createPgBossMessageQueue, type PgBossMessageQueueOptions } from './pg-boss-message-queue.ts'

const SETUP_TIMEOUT = 120_000
const TEST_TIMEOUT = 30_000

interface Message {
  n: number
  group: string
  delayMs?: number
}

interface QueueEvent {
  kind: 'start' | 'end'
  n: number
  group: string
  at: number
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const waitFor = async (probe: () => boolean, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!probe()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await sleep(20)
  }
}

const recorder = (onStart?: (message: Message) => Promise<void>) => {
  const events: QueueEvent[] = []
  const handler = async (raw: unknown) => {
    const message = raw as Message
    events.push({ at: Date.now(), group: message.group, kind: 'start', n: message.n })
    if (onStart != null) await onStart(message)
    if (message.delayMs != null && message.delayMs > 0) await sleep(message.delayMs)
    events.push({ at: Date.now(), group: message.group, kind: 'end', n: message.n })
  }
  const ended = (group?: string) =>
    events.filter((event) => event.kind === 'end' && (group == null || event.group === group))
  /** A group's events as `start n`/`end n`, which interleave only if two of its jobs overlapped. */
  const trace = (group: string) =>
    events.filter((event) => event.group === group).map((event) => `${event.kind} ${event.n}`)
  return { ended, events, handler, trace }
}

const serialTrace = (ns: number[]) => ns.flatMap((n) => [`start ${n}`, `end ${n}`])

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('pg-boss message queue, against PostgreSQL', () => {
  let boss: PgBoss
  const extraBosses: PgBoss[] = []
  const listeners: { abort: AbortController; done: Promise<void> }[] = []
  let queueCount = 0

  const newQueue = async (
    options: PgBossMessageQueueOptions = {},
    on: PgBoss = boss,
    name = `ordered-${++queueCount}`,
  ): Promise<{ name: string; queue: MessageQueue }> => ({
    name,
    queue: await createPgBossMessageQueue(on, name, { pollingIntervalSeconds: 0.1, ...options }),
  })

  const listen = (queue: MessageQueue, handler: (message: unknown) => Promise<void>) => {
    const abort = new AbortController()
    const listener = { abort, done: queue.listen(handler, { signal: abort.signal }) }
    listeners.push(listener)
    return listener
  }

  const stopListening = async () => {
    const stopping = listeners.splice(0)
    for (const listener of stopping) listener.abort.abort()
    await Promise.all(stopping.map((listener) => listener.done))
  }

  const jobId = async (name: string, n: number): Promise<string> => {
    const result = await getTestDbClient().query<{ id: string }>(
      `SELECT id FROM pgboss.job WHERE name = $1 AND (data->>'n')::int = $2`,
      [name, n],
    )
    return result.rows[0].id
  }

  beforeAll(async () => {
    await startTestDb()
    boss = new PgBossModule.PgBoss(getTestConnectionUri())
    await boss.start()
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await stopListening()
    for (const extra of extraBosses) await extra.stop({ graceful: false })
    await boss?.stop({ graceful: false })
    await stopTestDb()
  })

  test(
    'jobs of one group run one at a time, in the order they were queued, with several waiting',
    async () => {
      const { name, queue } = await newQueue({ localConcurrency: 4 })
      const { ended, handler, trace } = recorder()
      listen(queue, handler)
      try {
        for (let round = 0; round < 5; round++) {
          const group = `g-${round}`
          const ns = range(1, 6).map((i) => round * 10 + i)
          for (const [i, n] of ns.entries()) {
            const message: Message = { delayMs: i === 0 ? 300 : 20 + ((i * 7) % 31), group, n }
            await queue.enqueue(message, { orderingKey: group })
          }
          await waitFor(() => ended(group).length === ns.length)
          expect(trace(group), `${name} round ${round}`).toEqual(serialTrace(ns))
        }
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'two processes on one queue still run a group in order, one at a time',
    async () => {
      const other = new PgBossModule.PgBoss(getTestConnectionUri())
      extraBosses.push(other)
      await other.start()
      const options = { localConcurrency: 4, pollingIntervalSeconds: 0.05 }
      const first = await newQueue(options)
      const second = await newQueue(options, other, first.name)
      const { ended, handler, trace } = recorder()
      listen(first.queue, handler)
      listen(second.queue, handler)
      const groups = ['a', 'b', 'c']
      const ns = range(1, 8)
      try {
        for (const n of ns) {
          for (const group of groups) {
            await first.queue.enqueue(
              { delayMs: Math.floor(Math.random() * 31), group, n } satisfies Message,
              { orderingKey: group },
            )
          }
        }
        await waitFor(() => ended().length === groups.length * ns.length)
        for (const group of groups) expect(trace(group), group).toEqual(serialTrace(ns))
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'jobs of different groups run at the same time',
    async () => {
      const { queue } = await newQueue()
      let started = 0
      let release: () => void = () => {}
      const barrier = new Promise<void>((resolve) => (release = resolve))
      let timedOut = false
      const { ended, handler } = recorder(async () => {
        started++
        if (started === 3) release()
        await Promise.race([
          barrier,
          sleep(5000).then(() => {
            timedOut = true
          }),
        ])
      })
      listen(queue, handler)
      try {
        for (const group of ['x', 'y', 'z']) {
          await queue.enqueue({ group, n: 1 } satisfies Message, { orderingKey: group })
        }
        await waitFor(() => ended().length === 3)
        expect(timedOut).toBe(false)
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'a retry waiting for its time does not hold back a newer job of its group',
    async () => {
      const { queue } = await newQueue()
      const { ended, events, handler } = recorder()
      listen(queue, handler)
      try {
        const queuedAt = Date.now()
        await queue.enqueue({ group: 'g', n: 1 } satisfies Message, {
          delay: Temporal.Duration.from({ seconds: 2 }),
          orderingKey: 'g',
        })
        await queue.enqueue({ group: 'g', n: 2 } satisfies Message, { orderingKey: 'g' })
        await waitFor(() => ended().length === 2)
        expect(ended().map((event) => event.n)).toEqual([2, 1])
        const retryStartedAt = events.find((event) => event.kind === 'start' && event.n === 1)?.at ?? 0
        expect(retryStartedAt - queuedAt).toBeGreaterThanOrEqual(1900)
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'a job a dead process left active holds its group until it expires',
    async () => {
      const { name, queue } = await newQueue()
      const { ended, events, handler } = recorder()
      await queue.enqueue({ group: 'g', n: 0 } satisfies Message, { orderingKey: 'g' })
      const leftActive = await jobId(name, 0)
      await getTestDbClient().query(
        `UPDATE pgboss.job SET state = 'active', started_on = now() WHERE name = $1 AND id = $2`,
        [name, leftActive],
      )
      await queue.enqueue({ group: 'g', n: 1 } satisfies Message, { orderingKey: 'g' })
      listen(queue, handler)
      try {
        await sleep(1500)
        expect(events).toEqual([])
        await getTestDbClient().query(
          `UPDATE pgboss.job SET started_on = now() - interval '1 hour' WHERE name = $1 AND id = $2`,
          [name, leftActive],
        )
        await waitFor(() => ended().length === 1, 5000)
        await sleep(300)
        expect(events.map((event) => `${event.kind} ${event.n}`)).toEqual(serialTrace([1]))
      } finally {
        await stopListening()
        await getTestDbClient().query('DELETE FROM pgboss.job WHERE name = $1 AND id = $2', [
          name,
          leftActive,
        ])
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'enqueueMany with an ordering key keeps the array order',
    async () => {
      const { queue } = await newQueue()
      const { ended, handler, trace } = recorder()
      const ns = range(1, 5)
      await queue.enqueueMany!(
        ns.map((n) => ({ delayMs: n === 1 ? 200 : 10, group: 'g', n }) satisfies Message),
        { orderingKey: 'g' },
      )
      listen(queue, handler)
      try {
        await waitFor(() => ended().length === ns.length)
        expect(trace('g')).toEqual(serialTrace(ns))
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )

  test(
    'a job without a group is not held by a busy group',
    async () => {
      const { queue } = await newQueue()
      const { ended, events, handler } = recorder()
      listen(queue, handler)
      try {
        await queue.enqueue({ delayMs: 1000, group: 'busy', n: 1 } satisfies Message, {
          orderingKey: 'busy',
        })
        await queue.enqueue({ group: 'busy', n: 2 } satisfies Message, { orderingKey: 'busy' })
        await waitFor(() => events.some((event) => event.kind === 'start' && event.n === 1))
        await queue.enqueue({ group: 'none', n: 3 } satisfies Message)
        await waitFor(() => ended('none').length === 1)
        expect(ended('busy')).toEqual([])
        await waitFor(() => ended('busy').length === 2)
      } finally {
        await stopListening()
      }
    },
    TEST_TIMEOUT,
  )
})
