import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'

const CONTAINER_TIMEOUT = 120_000

const adminUri = () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  return new URL(uri)
}

const databaseUri = (database: string) => {
  const uri = adminUri()
  uri.pathname = `/${database}`
  return uri.toString()
}

const centralDatabase = `central_confirmations_${randomBytes(4).toString('hex')}`
/** As many renewals at once as the test of ending waits runs, one ending and one query beside them. */
const RENEWALS = 12
const POOL_MAX = RENEWALS + 2
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  admin = new Client({ connectionString: adminUri().toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  centralPool = createRolePool({ connectionString: databaseUri(centralDatabase), max: POOL_MAX })
  centralDb = createCentralDb({
    getClient: async () => centralPool,
    withTransaction: (fn) => withTransaction(centralPool, fn),
  })
  // Twice, as every start runs it: the table and index are created once and kept.
  await centralDb.initializeCentralDb()
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

beforeEach(async () => {
  await centralPool.query('TRUNCATE TABLE session_confirmations')
})

const T0 = Date.UTC(2026, 11, 28, 12)
const at = (minutes: number) => new Date(T0 + minutes * 60_000)

const row = (token_hash: string, from = 0, username = 'alice') => ({
  confirmed_from: at(from),
  confirmed_until: at(from + 30),
  token_hash,
  username,
})

const DAYS = 24 * 60
const wait = (token_hash: string, from = 0, username = 'alice') => ({
  confirmed_from: at(from + 3 * DAYS),
  confirmed_until: at(from + 6 * DAYS),
  token_hash,
  username,
})
const told = async () => {}

const hashes = async () =>
  (
    await centralPool.query<{ token_hash: string }>(
      'SELECT token_hash FROM session_confirmations ORDER BY token_hash',
    )
  ).rows.map(({ token_hash }) => token_hash)

describe('session_confirmations', () => {
  test('answers the row saved for a token, and null for another', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a'))
    expect(await centralDb.getSessionConfirmation('b')).toBeNull()
  })

  test("saving drops every account's ended rows and keeps the others", async () => {
    await centralDb.saveSessionConfirmation(row('ended', 0), at(0))
    await centralDb.saveSessionConfirmation(row('ended-bob', 0, 'bob'), at(0))
    await centralDb.saveSessionConfirmation(row('running', 1), at(1))
    expect(await hashes()).toEqual(['ended', 'ended-bob', 'running'])

    await centralDb.saveSessionConfirmation(row('new', 30), at(30))
    expect(await hashes()).toEqual(['new', 'running'])
  })

  test('saving does not wait for an ended row someone else has locked', async () => {
    await centralDb.saveSessionConfirmation(row('locked', 0, 'bob'), at(0))
    await centralDb.saveSessionConfirmation(row('ended', 0), at(0))
    await withTransaction(centralPool, async (other) => {
      await other.query("DELETE FROM session_confirmations WHERE token_hash = 'locked'")
      await centralDb.saveSessionConfirmation(row('new', 30), at(30))
      expect(await hashes()).toEqual(['locked', 'new'])
    })
    expect(await hashes()).toEqual(['new'])
  })

  test('copies a running row with the same times, and leaves the first', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.copySessionConfirmation('a', 'b', at(29))
    expect(await centralDb.getSessionConfirmation('b')).toEqual(row('b'))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a'))
  })

  test('copies nothing of an ended row or of a token without one', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.copySessionConfirmation('a', 'b', at(30))
    await centralDb.copySessionConfirmation('unknown', 'c', at(0))
    expect(await hashes()).toEqual(['a'])
  })

  test('copying onto a token that has a row keeps that one', async () => {
    await centralDb.saveSessionConfirmation(row('a', 0), at(0))
    await centralDb.saveSessionConfirmation(row('b', 10), at(10))
    await centralDb.copySessionConfirmation('b', 'a', at(10))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a', 0))
  })

  test("deleting an account's central data removes its rows only", async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.saveSessionConfirmation(row('b', 0, 'bob'), at(0))
    expect(await centralDb.deleteAllCentralUserData('alice')).toMatchObject({ session_confirmations: 1 })
    expect(await hashes()).toEqual(['b'])
  })
})

describe('startConfirmationWait', () => {
  test('stores the wait, told before anyone can see it', async () => {
    const tell = vi.fn(async () => {
      expect(await centralDb.getSessionConfirmation('a')).toBeNull()
    })
    expect(await centralDb.startConfirmationWait(wait('a'), at(0), tell)).toBe(true)
    expect(tell).toHaveBeenCalledTimes(1)
    expect(await centralDb.getSessionConfirmation('a')).toEqual(wait('a'))
  })

  test.each([
    ['a running wait', () => centralDb.startConfirmationWait(wait('a'), at(0), told), wait('a'), 5],
    [
      'a wait that is over and still counts',
      () => centralDb.startConfirmationWait(wait('a'), at(0), told),
      wait('a'),
      4 * DAYS,
    ],
    ['a confirmed row', () => centralDb.saveSessionConfirmation(row('a'), at(0)), row('a'), 29],
  ])('leaves %s as it is, and tells nothing', async (_name, before, kept, minutes) => {
    await before()
    const tell = vi.fn(told)
    expect(await centralDb.startConfirmationWait(wait('a', minutes), at(minutes), tell)).toBe(false)
    expect(tell).not.toHaveBeenCalled()
    expect(await centralDb.getSessionConfirmation('a')).toEqual(kept)
  })

  test('starts on a token whose confirmation or wait has ended', async () => {
    await centralDb.saveSessionConfirmation(row('a', 0, 'bob'), at(0))
    expect(await centralDb.startConfirmationWait(wait('a', 30), at(30), told)).toBe(true)
    expect(await centralDb.getSessionConfirmation('a')).toEqual(wait('a', 30))
    const later = 30 + 6 * DAYS
    expect(await centralDb.startConfirmationWait(wait('a', later), at(later), told)).toBe(true)
    expect(await centralDb.getSessionConfirmation('a')).toEqual(wait('a', later))
  })

  const latch = () => {
    let open: () => void = () => {}
    let fail: (error: Error) => void = () => {}
    const opened = new Promise<void>((resolve, reject) => {
      open = resolve
      fail = reject
    })
    return { fail, open, opened }
  }

  /** Two starts for one token: the second is asked for while the first is still telling. */
  const twoAtOnce = async () => {
    const first = latch()
    const telling = latch()
    const tellSecond = vi.fn(told)
    const starts = [
      centralDb.startConfirmationWait(wait('a'), at(0), () => {
        telling.open()
        return first.opened
      }),
    ]
    await telling.opened
    const settled = vi.fn()
    starts.push(centralDb.startConfirmationWait(wait('a', 1), at(1), tellSecond))
    void starts[1].finally(settled)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(settled).not.toHaveBeenCalled()
    return { first, starts, tellSecond }
  }

  test('two at once are one wait, told once', async () => {
    const { first, starts, tellSecond } = await twoAtOnce()
    first.open()
    expect(await Promise.all(starts)).toEqual([true, false])
    expect(tellSecond).not.toHaveBeenCalled()
    expect(await centralDb.getSessionConfirmation('a')).toEqual(wait('a'))
  })

  test('the second of two at once starts, and tells, when the first could not', async () => {
    const { first, starts, tellSecond } = await twoAtOnce()
    first.fail(new Error('no notice'))
    await expect(starts[0]).rejects.toThrow('no notice')
    expect(await starts[1]).toBe(true)
    expect(tellSecond).toHaveBeenCalledTimes(1)
    expect(await centralDb.getSessionConfirmation('a')).toEqual(wait('a', 1))
  })

  test('there is no wait when nobody could be told, and what was there stays', async () => {
    const fails = async () => {
      throw new Error('no notice')
    }
    await expect(centralDb.startConfirmationWait(wait('a'), at(0), fails)).rejects.toThrow('no notice')
    expect(await hashes()).toEqual([])
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await expect(centralDb.startConfirmationWait(wait('a', 30), at(30), fails)).rejects.toThrow('no notice')
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a'))
  })

  test('a renewed session has the wait with the same times, and the old one keeps it', async () => {
    await centralDb.startConfirmationWait(wait('a'), at(0), told)
    await centralDb.copySessionConfirmation('a', 'b', at(DAYS))
    await centralDb.copySessionConfirmation('b', 'c', at(5 * DAYS))
    for (const hash of ['a', 'b', 'c']) {
      expect(await centralDb.getSessionConfirmation(hash)).toEqual(wait(hash))
    }
  })
})

describe('endConfirmationWaits', () => {
  test("ends every wait of the account, also one that is over, and leaves sign-ins and others' waits", async () => {
    await centralDb.startConfirmationWait(wait('over', -4 * DAYS), at(-4 * DAYS), told)
    await centralDb.startConfirmationWait(wait('running'), at(0), told)
    await centralDb.startConfirmationWait(wait('bobs', 0, 'bob'), at(0), told)
    await centralDb.saveSessionConfirmation(row('signed-in'), at(0))
    await centralDb.saveSessionConfirmation(row('signed-in-too', 5), at(5))

    await centralDb.endConfirmationWaits('alice')
    expect(await hashes()).toEqual(['bobs', 'signed-in', 'signed-in-too'])
  })

  test('leaves no wait behind that a renewal was just copying', async () => {
    for (let round = 0; round < 40; round++) {
      const first = Array.from({ length: RENEWALS }, (_, session) => `${round}-${session}`)
      await Promise.all(first.map((hash) => centralDb.startConfirmationWait(wait(hash), at(0), told)))
      let ended = false
      const renewals = first.map(async (hash) => {
        let current = hash
        for (let nth = 0; !ended; nth++) {
          const next = `${hash}-${nth}`
          await centralDb.copySessionConfirmation(current, next, at(0))
          current = next
        }
      })
      await centralDb.endConfirmationWaits('alice')
      ended = true
      await Promise.all(renewals)
      expect(await hashes()).toEqual([])
    }
  })
})
