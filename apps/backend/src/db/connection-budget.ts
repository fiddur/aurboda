import { Pool, type PoolClient, type PoolConfig } from 'pg'

import type { MakePool } from './pool.ts'

const DEFAULT_USER_CONNECTIONS_MAX = 30

/** How long a connection may take to close. One to a host that is gone would keep its place for minutes. */
const CLOSE_TIMEOUT_MS = 5000

/** The cap from `USER_DB_CONNECTIONS_MAX`; at least `min`, so that one user can always fill their pool. */
export const userConnectionsMax = (
  value: string | undefined,
  min: number,
  warn: (message: string) => void = console.warn,
): number => {
  const text = value?.trim() ?? ''
  if (text === '') return DEFAULT_USER_CONNECTIONS_MAX
  if (/^\d+$/.test(text) && Number(text) >= min) return Number(text)
  warn(
    `⚠️ USER_DB_CONNECTIONS_MAX=${value} is not an integer of at least ${min}; using ${DEFAULT_USER_CONNECTIONS_MAX}`,
  )
  return DEFAULT_USER_CONNECTIONS_MAX
}

interface Member {
  pool: Pool
  /** Clients whose connection is open, also after the pool dropped them and until it has closed. */
  connected: Set<PoolClient>
  checkedOut: Set<PoolClient>
  /** Idle clients picked for closing that the pool still counts. */
  evicting: number
  lastUsed: number
}

interface Waiter {
  member: Member
  start: () => void
  timer?: NodeJS.Timeout
}

/** Clients the pool has dropped whose connection is still open. */
const closing = ({ checkedOut, connected, pool }: Member) => connected.size - checkedOut.size - pool.idleCount

/** What the pool holds, and what it will open by itself for callers already queued in it. */
const held = ({ evicting, pool }: Member) =>
  pool.ending
    ? pool.totalCount
    : pool.totalCount +
      Math.min(Math.max(pool.waitingCount - pool.idleCount, 0), pool.options.max - pool.totalCount + evicting)

/** What it holds once the evictions under way are done. */
const staying = (member: Member) => held(member) - (member.pool.ending ? 0 : member.evicting)

const hasFreeIdle = ({ pool }: Member) => pool.idleCount > pool.waitingCount

/**
 * Not while idle clients are being handed out: `pg-pool` then checks its queue once per caller, and
 * would open a connection for one of them if another client was dropped, but not yet closed, before that.
 */
const isFull = ({ evicting, pool }: Member) =>
  pool.totalCount >= pool.options.max && pool.idleCount === 0 && evicting === 0

/**
 * Caps the open connections of all the pools it makes together at `max`. A checkout that needs a new
 * connection at the cap closes the least recently used idle one of another pool first, and waits in
 * line when there is none.
 *
 * What is open is computed from the pools' own counters. That holds only while every checkout starts
 * in the same synchronous step as its check.
 */
export const createConnectionBudget = (
  max: number,
  createPool: (config: PoolConfig) => Pool = (config) => new Pool(config),
  closeTimeoutMs = CLOSE_TIMEOUT_MS,
): { makePool: MakePool } => {
  const members = new Set<Member>()
  const waiters = new Set<Waiter>()
  let uses = 0

  const sum = (count: (member: Member) => number) =>
    members.values().reduce((total, member) => total + count(member), 0)
  const open = () => sum((member) => held(member) + closing(member))

  const mayStart = (member: Member) =>
    member.pool.ending || hasFreeIdle(member) || isFull(member) || open() < max

  const startWaiters = () => {
    for (const waiter of waiters) {
      if (!mayStart(waiter.member)) continue
      waiters.delete(waiter)
      waiter.start()
    }
  }

  /** A pool's waiters beyond its own maximum have no use for a place. */
  const placesWanted = () =>
    sum((member) =>
      Math.min(
        [...waiters].filter((waiter) => waiter.member === member).length,
        member.pool.options.max - staying(member),
      ),
    )

  const evict = async (member: Member) => {
    member.evicting += 1
    let client: PoolClient | undefined
    try {
      client = await member.pool.connect()
    } catch {
      // The pool ended, or lost the client, in the meantime.
    }
    member.evicting -= 1
    client?.release(true)
    pump()
  }

  const evictForWaiters = () => {
    while (max - sum(staying) < placesWanted()) {
      const victim = [...members]
        .filter((member) => !member.pool.ending && hasFreeIdle(member))
        .sort((a, b) => a.lastUsed - b.lastUsed)[0]
      if (!victim) return
      void evict(victim)
    }
  }

  let pumping = false
  let pumpAgain = false
  const pump = () => {
    if (pumping) {
      pumpAgain = true
      return
    }
    pumping = true
    try {
      do {
        pumpAgain = false
        startWaiters()
        if (waiters.size > 0) evictForWaiters()
      } while (pumpAgain)
    } finally {
      pumping = false
    }
  }

  const pumpSoon = () => {
    if (waiters.size > 0) queueMicrotask(pump)
  }

  const checkOut = async (member: Member): Promise<PoolClient> => {
    member.lastUsed = ++uses
    try {
      return await member.pool.connect()
    } catch (err) {
      pumpSoon()
      throw err
    }
  }

  const connect = (member: Member): Promise<PoolClient> =>
    new Promise((resolve, reject) => {
      const waiter: Waiter = {
        member,
        start: () => {
          clearTimeout(waiter.timer)
          resolve(checkOut(member))
        },
      }
      waiters.add(waiter)
      pump()

      const timeout = member.pool.options.connectionTimeoutMillis
      if (!timeout || !waiters.has(waiter)) return
      waiter.timer = setTimeout(() => {
        waiters.delete(waiter)
        reject(
          new Error(`timeout exceeded when trying to connect: all ${max} user database connections are busy`),
        )
        pump()
      }, timeout)
      waiter.timer.unref()
    })

  const makePool: MakePool = (config) => {
    const pool = createPool(config)
    const member: Member = { checkedOut: new Set(), connected: new Set(), evicting: 0, lastUsed: 0, pool }
    members.add(member)

    // A pool counts as ended while its last connections are still closing.
    const forgetEnded = () => {
      if (pool.ended && member.connected.size === 0) members.delete(member)
    }

    pool.on('connect', (client) => {
      member.connected.add(client)
      const { stream } = client.connection
      stream.once('finish', () => {
        const timer = setTimeout(() => stream.destroy(), closeTimeoutMs)
        timer.unref()
        stream.once('close', () => clearTimeout(timer))
      })
    })
    pool.on('acquire', (client) => {
      member.checkedOut.add(client)
      pumpSoon()
    })
    // Emitted before the client is idle or dropped.
    pool.on('release', (_err, client) => {
      member.checkedOut.delete(client)
      pumpSoon()
    })
    pool.on('remove', (client) => {
      member.connected.delete(client)
      forgetEnded()
      pump()
    })

    const end = async () => {
      const ended = pool.end()
      pump()
      await ended
      forgetEnded()
      pump()
    }

    return { connect: () => connect(member), end, on: (event, listener) => pool.on(event, listener) }
  }

  return { makePool }
}
