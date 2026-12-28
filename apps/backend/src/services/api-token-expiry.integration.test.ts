import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { listNotifications } from '../db/notifications.ts'
import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import {
  cleanTestDb,
  getTestConnectionUri,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../test/db-test-helper.ts'
import { clearApiTokenNotice, runApiTokenExpiry } from './api-token-expiry.ts'
import { createApiToken, listApiTokens, updateApiToken } from './api-tokens.ts'
import {
  ALTER_API_TOKENS_COLUMNS,
  type ApiTokensApi,
  CREATE_API_TOKENS_TABLE,
  createApiTokensApi,
} from './central-api-tokens.ts'
import { notifier } from './notifications.ts'

const CONTAINER_TIMEOUT = 120_000
const DAY_MS = 86_400_000

describe('API token expiry (integration)', () => {
  let pool: UserDb
  let centralDb: ApiTokensApi

  beforeAll(async () => {
    await startTestDb()
    // The central table beside the user's own: the job only needs both to be real.
    pool = createRolePool({ connectionString: getTestConnectionUri(), max: 2 })
    await pool.query(CREATE_API_TOKENS_TABLE)
    await pool.query(ALTER_API_TOKENS_COLUMNS)
    centralDb = createApiTokensApi(
      async () => pool,
      (fn) => withTransaction(pool, fn),
    )
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await pool?.end()
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    await pool.query('TRUNCATE TABLE api_tokens')
  })

  const setup = async (lifetimeDays: number) => {
    const user = getTestUser()
    const start = Date.now()
    const clock = { now: new Date(start) }
    const deps = { centralDb, isAdmin: async () => false, now: () => clock.now }
    const expires_at = new Date(start + lifetimeDays * DAY_MS).toISOString()
    const created = await createApiToken(deps, user, { expires_at, name: 'Phone' })
    if (!created.ok) throw new Error(created.reason)
    const { id } = created.api_token
    await centralDb.recordApiTokenUse(id, ['read'])

    return {
      goTo: (daysFromExpiry: number) => {
        clock.now = new Date(Date.parse(expires_at) + daysFromExpiry * DAY_MS)
      },
      expires_at,
      /** As `PATCH /auth/tokens/:id` does. */
      moveExpiry: async (to: string | null) => {
        const result = await updateApiToken(deps, user, id, { expires_at: to })
        if (!result.ok) throw new Error(result.reason)
        await clearApiTokenNotice(notifier)(user, id, result.changes.expires_at!.from)
      },
      notices: async () =>
        (await listNotifications(user, { limit: 10 })).map(({ read_at, title }) => ({
          read: read_at !== null,
          title,
        })),
      run: ({ beforeRaising }: { beforeRaising?: () => Promise<unknown> } = {}) =>
        runApiTokenExpiry({
          centralDb,
          clearNotice: clearApiTokenNotice(notifier),
          isDeletedUser: () => false,
          now: () => clock.now,
          raiseBestEffort: async (...args) => {
            await beforeRaising?.()
            await notifier.raiseBestEffort(...args)
          },
        }),
      tokens: () => listApiTokens(deps, user),
    }
  }

  test('two runs store one notification; after the expiry is moved away and back, one more', async () => {
    const { expires_at, goTo, moveExpiry, notices, run } = await setup(20)
    const title = 'Your API token "Phone" expires in 2 days'

    goTo(-3.5)
    await run()
    expect(await notices()).toEqual([])

    goTo(-2)
    await run()
    await run()
    expect(await notices()).toEqual([{ read: false, title }])

    await moveExpiry(null)
    await run()
    expect(await notices()).toEqual([{ read: true, title }])

    await moveExpiry(expires_at)
    await run()
    await run()
    expect(await notices()).toEqual([
      { read: false, title },
      { read: true, title },
    ])
  })

  test('a token renewed between the listing and the notice leaves no unread notice, and is told of its next expiry', async () => {
    const { expires_at, goTo, moveExpiry, notices, run } = await setup(20)
    const title = 'Your API token "Phone" expires in 2 days'

    goTo(-2)
    await run({ beforeRaising: () => moveExpiry(null) })
    expect(await notices()).toEqual([{ read: true, title }])

    await moveExpiry(expires_at)
    await run()
    expect(await notices()).toEqual([
      { read: false, title },
      { read: true, title },
    ])
  })

  test('an expired token stays for 30 days, and one renewed before that for good', async () => {
    const { goTo, moveExpiry, run, tokens } = await setup(20)

    goTo(30)
    await run()
    expect(await tokens()).toMatchObject([{ expired: true }])

    await moveExpiry(null)
    goTo(4000)
    await run()
    expect(await tokens()).toMatchObject([{ expired: false, expires_at: null }])
  })

  test('an expired token is gone after 30 days', async () => {
    const { goTo, run, tokens } = await setup(20)
    goTo(30.001)
    await run()
    expect(await tokens()).toEqual([])
  })
})
