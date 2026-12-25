import type { SendActivityOptions } from '@fedify/fedify'
import type { AddressInfo } from 'node:net'

import { Follow } from '@fedify/fedify/vocab'
import { generateKeyPairSync } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import * as PgBossModule from 'pg-boss'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

import type { PgBoss } from '../pg-boss.ts'

import { getTestConnectionUri, getTestDbClient, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import {
  ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS,
  createFederationDeliveryFailuresApi,
  CREATE_FEDERATION_DELIVERY_FAILURES_TABLE,
  type FederationDeliveryFailureRecord,
} from '../central-federation-delivery.ts'
import { createQueuedDelivery, OUTBOX_QUEUE } from './delivery-queue.ts'
import { createFeedFederation } from './federation.ts'
import { INSTANCE_ACTOR_ID } from './instance-actor.ts'

const SETUP_TIMEOUT = 120_000
const ORIGIN = 'https://aurboda.test'

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  publicKeyEncoding: { format: 'pem', type: 'spki' },
})

interface InboxPost {
  body: string
  arrivedAt: number
  answeredAt: number | null
}

const scripted = <T>(script: T[], index: number): T => script[Math.min(index, script.length - 1)]

/**
 * An inbox whose answers are scripted: each POST takes the next status and the next delay, the last
 * of each repeating. Fedify knocks twice per attempt when the first POST fails (one per HTTP
 * signature spec), so an attempt that fails is two POSTs.
 */
const scriptedInbox = async (statuses: number[], delaysMs: number[] = [0]) => {
  const received: string[] = []
  const posts: InboxPost[] = []
  const server: Server = createServer((req, res) => {
    const arrivedAt = Date.now()
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const index = received.length
      received.push(body)
      const post: InboxPost = { answeredAt: null, arrivedAt, body }
      posts.push(post)
      setTimeout(
        () => {
          post.answeredAt = Date.now()
          res.writeHead(scripted(statuses, index)).end()
        },
        scripted(delaysMs, index),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    host: `127.0.0.1:${port}`,
    inbox: `http://127.0.0.1:${port}/inbox`,
    posts,
    received,
  }
}

const waitFor = async <T>(probe: () => Promise<T | null>, timeoutMs = 15_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value != null) return value
    if (Date.now() > deadline) throw new Error('Timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

let boss: PgBoss

const failureRow = async (host: string): Promise<FederationDeliveryFailureRecord | null> => {
  const result = await getTestDbClient().query<FederationDeliveryFailureRecord>(
    'SELECT * FROM federation_delivery_failures WHERE inbox_host = $1',
    [host],
  )
  return result.rows[0] ?? null
}

const pendingOutboxJobs = async (): Promise<number> => {
  const result = await getTestDbClient().query<{ n: string }>(
    `SELECT count(*) AS n FROM pgboss.job WHERE name = $1 AND state IN ('created', 'retry', 'active')`,
    [OUTBOX_QUEUE],
  )
  return Number(result.rows[0].n)
}

const jobsFor = async (inbox: string): Promise<number> => {
  const result = await getTestDbClient().query<{ n: string }>(
    `SELECT count(*) AS n FROM pgboss.job WHERE name = $1 AND data->>'inbox' = $2`,
    [OUTBOX_QUEUE, inbox],
  )
  return Number(result.rows[0].n)
}

const noJobsLeftFor = (inbox: string) => waitFor(async () => ((await jobsFor(inbox)) === 0 ? true : null))

const pauseHost = async (host: string, inbox: string) => {
  await getTestDbClient().query(
    `INSERT INTO federation_delivery_failures
       (inbox_host, last_inbox, last_status, last_error, failures, first_failed_at, last_failed_at)
     VALUES ($1, $2, 503, 'HTTP 503 Service Unavailable', 30, NOW() - interval '8 days', NOW() - interval '1 hour')`,
    [host, inbox],
  )
}

const startFederation = async (allowPrivateAddress: boolean, logWarning?: (message: string) => void) => {
  const abort = new AbortController()
  const delivery = await createQueuedDelivery({
    boss,
    logWarning,
    queueOptions: { pollingIntervalSeconds: 0.5 },
    retryPolicy: ({ attempts }) => (attempts < 3 ? Temporal.Duration.from({ milliseconds: 300 }) : null),
    store: createFederationDeliveryFailuresApi(async () => getTestDbClient()),
  })
  const federation = createFeedFederation(
    ORIGIN,
    `${ORIGIN}/api`,
    undefined,
    undefined,
    'dev',
    undefined,
    undefined,
    undefined,
    {
      instanceKeys: async () => ({ private_key_pem: privateKey, public_key_pem: publicKey }),
      relays: { isRelayActor: async () => false, onAccept: async () => false, onReject: async () => false },
    },
    delivery,
    undefined,
    { allowPrivateAddress },
  )
  const stopped = federation.startQueue(undefined, { signal: abort.signal })
  return {
    send: async (inbox: string, n: number, options?: SendActivityOptions) => {
      const ctx = federation.createContext(new URL(ORIGIN))
      await ctx.sendActivity(
        { identifier: INSTANCE_ACTOR_ID },
        { id: new URL(inbox.replace('/inbox', '/actor')), inboxId: new URL(inbox) },
        new Follow({
          actor: ctx.getActorUri(INSTANCE_ACTOR_ID),
          id: new URL(`${ORIGIN}/actor/follows/${n}`),
          object: new URL(inbox.replace('/inbox', '/actor')),
        }),
        options,
      )
    },
    stop: async () => {
      abort.abort()
      await stopped
    },
  }
}

beforeAll(async () => {
  await startTestDb()
  await getTestDbClient().query(CREATE_FEDERATION_DELIVERY_FAILURES_TABLE)
  for (const stmt of ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS) await getTestDbClient().query(stmt)
  boss = new PgBossModule.PgBoss(getTestConnectionUri())
  await boss.start()
}, SETUP_TIMEOUT)

afterAll(async () => {
  await boss?.stop({ graceful: false })
  await stopTestDb()
})

describe('queued federation delivery', () => {
  let started: Awaited<ReturnType<typeof startFederation>>
  const send: typeof started.send = (...args) => started.send(...args)

  beforeAll(async () => {
    started = await startFederation(true)
  })

  afterAll(() => started?.stop())

  test('an inbox that fails once gets the activity on the retry, and its failure is cleared', async () => {
    const inbox = await scriptedInbox([503, 503, 202])
    try {
      await send(inbox.inbox, 1)
      await waitFor(async () => (inbox.received.length >= 3 ? true : null))
      expect(inbox.received).toHaveLength(3)
      expect(JSON.parse(inbox.received[2]).id).toBe(`${ORIGIN}/actor/follows/1`)
      const row = await waitFor(async () => {
        const r = await failureRow(inbox.host)
        return r?.last_succeeded_at != null ? r : null
      })
      expect(row).toMatchObject({ failures: 0, last_status: 503 })
      await noJobsLeftFor(inbox.inbox)
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('an inbox that keeps failing is recorded with its status', async () => {
    const inbox = await scriptedInbox([503])
    try {
      await send(inbox.inbox, 2)
      const row = await waitFor(async () => {
        const r = await failureRow(inbox.host)
        return r != null && r.failures >= 2 ? r : null
      })
      expect(row).toMatchObject({
        last_error: 'HTTP 503 Service Unavailable',
        last_inbox: inbox.inbox,
        last_status: 503,
        last_succeeded_at: null,
      })
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('an inbox that answers 410 Gone is given up on at once', async () => {
    const inbox = await scriptedInbox([410])
    try {
      await send(inbox.inbox, 3)
      const row = await waitFor(async () => failureRow(inbox.host))
      expect(row).toMatchObject({ failures: 1, last_status: 410 })
      await waitFor(async () => ((await pendingOutboxJobs()) === 0 ? true : null))
      expect(inbox.received).toHaveLength(2)
      await noJobsLeftFor(inbox.inbox)
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('a finished delivery leaves no job behind', async () => {
    const inbox = await scriptedInbox([202])
    try {
      await send(inbox.inbox, 4)
      await waitFor(async () => (inbox.posts[0]?.answeredAt != null ? true : null))
      await noJobsLeftFor(inbox.inbox)
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('two deliveries with one ordering key reach a server one after the other, in order', async () => {
    const inbox = await scriptedInbox([202], [1500, 0])
    try {
      await send(inbox.inbox, 5, { orderingKey: 'k' })
      await send(inbox.inbox, 6, { orderingKey: 'k' })
      await waitFor(async () => (inbox.posts.length >= 2 ? true : null))
      expect(inbox.posts.map((post) => JSON.parse(post.body).id)).toEqual([
        `${ORIGIN}/actor/follows/5`,
        `${ORIGIN}/actor/follows/6`,
      ])
      expect(inbox.posts[1].arrivedAt).toBeGreaterThanOrEqual(inbox.posts[0].answeredAt ?? Infinity)
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('four deliveries queued behind a slow one reach the server in order', async () => {
    const inbox = await scriptedInbox([202], [1500, 0])
    const ns = [20, 21, 22, 23, 24]
    try {
      for (const n of ns) {
        await send(inbox.inbox, n, { orderingKey: 'k-burst' })
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      await waitFor(async () => (inbox.posts.length >= ns.length ? true : null))
      expect(inbox.posts.map((post) => JSON.parse(post.body).id)).toEqual(
        ns.map((n) => `${ORIGIN}/actor/follows/${n}`),
      )
      for (let i = 1; i < inbox.posts.length; i++) {
        expect(inbox.posts[i].arrivedAt).toBeGreaterThanOrEqual(inbox.posts[i - 1].answeredAt ?? Infinity)
      }
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('a delivery with another key is not held behind a slow one', async () => {
    const slow = await scriptedInbox([202], [2000])
    const fast = await scriptedInbox([202])
    try {
      await send(slow.inbox, 7, { orderingKey: 'a' })
      await waitFor(async () => (slow.posts.length >= 1 ? true : null))
      await send(fast.inbox, 8, { orderingKey: 'b' })
      await waitFor(async () => (fast.posts.length >= 1 ? true : null))
      await waitFor(async () => (slow.posts[0].answeredAt != null ? true : null))
      expect(fast.posts[0].arrivedAt).toBeLessThan(slow.posts[0].answeredAt ?? -Infinity)
    } finally {
      await Promise.all([slow.close(), fast.close()])
    }
  }, 30_000)

  test('a server failing for a week gets one attempt, and the rest is dropped', async () => {
    const inbox = await scriptedInbox([503])
    try {
      await pauseHost(inbox.host, inbox.inbox)
      await send(inbox.inbox, 10)
      await waitFor(async () => {
        const r = await failureRow(inbox.host)
        return r != null && r.failures >= 31 ? r : null
      })
      await send(inbox.inbox, 11)
      await noJobsLeftFor(inbox.inbox)
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await noJobsLeftFor(inbox.inbox)
      expect(inbox.received).toHaveLength(2)
      expect(JSON.parse(inbox.received[0]).id).toBe(`${ORIGIN}/actor/follows/10`)
      const row = (await failureRow(inbox.host)) as FederationDeliveryFailureRecord & {
        last_probe_at: Date | null
      }
      expect(row.last_probe_at).not.toBeNull()
    } finally {
      await inbox.close()
    }
  }, 30_000)

  test('a paused server that accepts the day’s attempt is no longer paused', async () => {
    const inbox = await scriptedInbox([202])
    try {
      await pauseHost(inbox.host, inbox.inbox)
      await send(inbox.inbox, 12)
      await waitFor(async () => {
        const r = await failureRow(inbox.host)
        return r != null && r.failures === 0 && r.last_succeeded_at != null ? r : null
      })
      await send(inbox.inbox, 13)
      await waitFor(async () => (inbox.received.length >= 2 ? true : null))
      expect(inbox.received.map((body) => JSON.parse(body).id)).toEqual([
        `${ORIGIN}/actor/follows/12`,
        `${ORIGIN}/actor/follows/13`,
      ])
    } finally {
      await inbox.close()
    }
  }, 30_000)
})

describe('a delivery to a private address, not allowed', () => {
  let started: Awaited<ReturnType<typeof startFederation>>
  const logWarning = vi.fn()

  beforeAll(async () => {
    started = await startFederation(false, logWarning)
  })

  afterAll(() => started?.stop())

  test('is refused before any request, logged, and never held against the server', async () => {
    const inbox = await scriptedInbox([202])
    try {
      await started.send(inbox.inbox, 30)
      await waitFor(async () => (logWarning.mock.calls.length > 0 ? true : null))
      await noJobsLeftFor(inbox.inbox)
      expect(logWarning).toHaveBeenCalledOnce()
      expect(logWarning).toHaveBeenCalledWith(expect.stringContaining(inbox.host))
      expect(inbox.received).toEqual([])
      expect(await failureRow(inbox.host)).toBeNull()
    } finally {
      await inbox.close()
    }
  }, 30_000)
})
