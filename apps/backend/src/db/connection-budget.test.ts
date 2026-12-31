import { EventEmitter } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool, type PoolClient, type PoolConfig } from 'pg'
import { describe, expect, test, vi } from 'vitest'

import type { PoolLike } from './pool.ts'

import { createConnectionBudget, userConnectionsMax } from './connection-budget.ts'

/** Counts the connections of the clients it makes, which take a moment to open and to close. */
const fakeServer = () => {
  const open = new Set<string>()
  const closed: string[] = []
  const state = { closing: 0, made: 0, peak: 0, refusing: false }

  const makeClient = (config: PoolConfig) => {
    state.made += 1
    const name = `${config.database}#${state.made}`
    open.add(name)
    state.peak = Math.max(state.peak, open.size)
    const refused = state.refusing
    const close = () => {
      open.delete(name)
      closed.push(name)
    }
    return Object.assign(new EventEmitter(), {
      _queryable: true,
      connect: (callback: (err?: Error) => void) => {
        setTimeout(() => {
          if (!refused) return callback()
          close()
          callback(new Error('refused'))
        }, 1)
      },
      connection: { stream: new EventEmitter() },
      end: (callback: () => void) => {
        state.closing += 1
        setTimeout(() => {
          state.closing -= 1
          close()
          callback()
        }, 5)
      },
      name,
    })
  }

  // `pg-pool` calls it with `new`, which an arrow function does not take.
  const Client = function (config: PoolConfig) {
    return makeClient(config)
  } as unknown as PoolConfig['Client']

  return { Client, closed, open, state }
}

const setup = (max: number) => {
  const server = fakeServer()
  const budget = createConnectionBudget(max, (config) => new Pool({ ...config, Client: server.Client }))
  const pool = (database: string, config: PoolConfig = {}): PoolLike => {
    const made = budget.makePool({ connectionTimeoutMillis: 5000, database, max: 5, ...config })
    made.on('error', () => {})
    return made
  }
  return { pool, server }
}

const nameOf = (client: PoolClient) => (client as unknown as { name: string }).name

const use = async (pool: PoolLike, ms = 1) => {
  const client = await pool.connect()
  await sleep(ms)
  client.release()
  return nameOf(client)
}

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index))

/** Records whether the checkout has been answered. */
const watch = (checkout: Promise<PoolClient>) => {
  const seen = { answered: false }
  void checkout.then(
    () => (seen.answered = true),
    () => (seen.answered = true),
  )
  return seen
}

describe('createConnectionBudget', () => {
  test('visiting many pools one after another stays within the cap', async () => {
    const { pool, server } = setup(12)

    for (const visited of times(20, (index) => pool(`db${index}`))) {
      await Promise.all(times(5, () => use(visited)))
    }

    expect(server.state.peak).toBe(12)
  })

  test('visiting many pools at once stays within the cap', async () => {
    const { pool, server } = setup(7)
    const pools = times(10, (index) => pool(`db${index}`))

    const names = await Promise.all(pools.flatMap((visited) => times(12, () => use(visited))))

    expect(names).toHaveLength(120)
    expect(server.state.peak).toBe(7)
  })

  test('at the cap an idle connection of the same pool is reused and nothing is closed', async () => {
    const { pool, server } = setup(2)
    const [a, b] = [pool('a'), pool('b')]
    const first = await use(a)
    await use(b)

    expect(await use(a)).toBe(first)

    await sleep(10)
    expect(server.closed).toEqual([])
    expect(server.state.made).toBe(2)
  })

  test('closes the idle connection of the least recently used pool, never a busy one', async () => {
    const { pool, server } = setup(4)
    const [busy, a, b, c] = [pool('busy'), pool('a'), pool('b'), pool('c')]
    const held = await busy.connect()
    await use(a)
    await use(b)
    await use(c)
    await use(a)

    await use(pool('d'))
    expect(server.closed.map((name) => name.split('#')[0])).toEqual(['b'])
    await use(pool('e'))
    expect(server.closed.map((name) => name.split('#')[0])).toEqual(['b', 'c'])

    expect(server.open).toContain(nameOf(held))
    held.release()
  })

  test('a pool with more callers than its maximum closes only as many as it can use', async () => {
    const { pool, server } = setup(8)
    const a = pool('a', { max: 8 })
    await Promise.all(times(8, () => use(a)))

    const b = pool('b', { max: 2 })
    await Promise.all(times(20, () => use(b)))

    expect(server.closed).toHaveLength(2)
  })

  test('when all are busy, checkouts wait for a release, first come first served', async () => {
    const { pool, server } = setup(2)
    const a = pool('a')
    const [first, second] = [await a.connect(), await a.connect()]
    const third = pool('b').connect()
    const fourth = pool('c').connect()
    const [thirdSeen, fourthSeen] = [watch(third), watch(fourth)]

    await sleep(20)
    expect([thirdSeen.answered, fourthSeen.answered]).toEqual([false, false])

    first.release()
    const thirdClient = await third
    await sleep(20)
    expect(fourthSeen.answered).toBe(false)

    second.release()
    ;(await fourth).release()
    thirdClient.release()
    expect(server.state.peak).toBe(2)
  })

  test('a checkout that waited too long is refused and takes no place later', async () => {
    const { pool, server } = setup(1)
    const held = await pool('a').connect()
    const b = pool('b', { connectionTimeoutMillis: 20 })

    await expect(b.connect()).rejects.toThrow(
      'timeout exceeded when trying to connect: all 1 user database connections are busy',
    )

    held.release()
    await sleep(20)
    expect(server.state.made).toBe(1)
    expect([...server.open]).toEqual([nameOf(held)])
  })

  test('a failed connect gives its place to the next in line', async () => {
    const { pool, server } = setup(1)
    server.state.refusing = true
    const refused = pool('a').connect()
    const next = use(pool('b'))
    server.state.refusing = false

    await expect(refused).rejects.toThrow('refused')
    expect(await next).toBe('b#2')
    expect(server.state.peak).toBe(1)
  })

  test('ending a pool refuses its waiters and frees its places once they have closed', async () => {
    const { pool, server } = setup(2)
    const [a, b, c] = [pool('a'), pool('b'), pool('c')]
    await use(a)
    const held = await b.connect()
    const heldToo = await pool('d').connect()
    const waiting = b.connect()
    const next = c.connect()

    const ended = b.end()
    await expect(waiting).rejects.toThrow('Cannot use a pool after calling end on the pool')
    held.release()
    await ended
    ;(await next).release()
    heldToo.release()

    expect(server.state.peak).toBe(2)
  })

  test('a connection dropped with an error is counted until it has closed, whoever waits', async () => {
    const { pool, server } = setup(3)
    const a = pool('a', { max: 2 })
    const clients = await Promise.all([a.connect(), a.connect()])
    const heldElsewhere = await pool('b').connect()
    const samePool = times(3, () => use(a))
    const otherPool = use(pool('c'))

    for (const client of clients) client.release(new Error('broken'))
    await Promise.all(samePool)
    heldElsewhere.release()
    await otherPool

    expect(server.state.peak).toBe(3)
  })

  test('a caller of a full pool that is handing out its idle connection does not replace a dropped one early', async () => {
    const { pool, server } = setup(2)
    const a = pool('a', { max: 2 })
    const [broken, idle] = await Promise.all([a.connect(), a.connect()])
    idle.release()

    const checkouts = [use(a), use(a)]
    broken.release(new Error('broken'))
    await Promise.all(checkouts)

    expect(server.state.peak).toBe(2)
  })

  test('a connection closed for being idle is counted until it has closed', async () => {
    const { pool, server } = setup(1)
    await use(pool('a', { idleTimeoutMillis: 5 }))
    await vi.waitUntil(() => server.state.closing === 1, { interval: 1 })
    expect(await use(pool('b'))).toBe('b#2')

    expect(server.state.peak).toBe(1)
  })
})

describe('userConnectionsMax', () => {
  test.each([
    [undefined, 30],
    ['', 30],
    [' ', 30],
    ['5', 5],
    ['80', 80],
  ])('%j gives %i without a warning', (value, expected) => {
    const warn = vi.fn()
    expect(userConnectionsMax(value, 5, warn)).toBe(expected)
    expect(warn).not.toHaveBeenCalled()
  })

  test.each(['4', '0', '-10', '12.5', 'many', '1e2'])('%j warns and gives the default', (value) => {
    const warn = vi.fn()
    expect(userConnectionsMax(value, 5, warn)).toBe(30)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `⚠️ USER_DB_CONNECTIONS_MAX=${value} is not an integer of at least 5; using 30`,
    )
  })
})
