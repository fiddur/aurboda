import express, { urlencoded } from 'express'
import request from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { createWithingsWebhookRouter } from './webhook-router.ts'

const TOKEN = 'alice-token'
const URL_WITH_TOKEN = `/webhooks/withings?token=${TOKEN}`

const setup = (
  username: string | null = 'alice',
  debounceMs = 20,
  { maxWaitMs = 60_000, minSyncIntervalMs = 0 } = {},
) => {
  const deps = {
    auditError: vi.fn(async () => {}),
    auditInfo: vi.fn(async () => {}),
    debounceMs,
    maxWaitMs,
    minSyncIntervalMs,
    getUsernameByWithingsUserId: vi.fn(async () => username),
    isValidToken: vi.fn(async (user: string, token: string | undefined) => token === `${user}-token`),
    logInfo: vi.fn(),
    shouldSync: vi.fn(async () => true),
    syncWithingsForUser: vi.fn(async () => {}),
    verifyWithingsGrant: vi.fn(async () => {}),
  }
  const app = express()
  const router = createWithingsWebhookRouter(deps)
  app.use('/webhooks/withings', urlencoded({ extended: false }), router)
  return { app, deps, router }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60))

describe('withings webhook router', () => {
  test.each(['head', 'get'] as const)('answers %s with 200 and an empty body', async (method) => {
    const { app } = setup()
    const response = await request(app)[method]('/webhooks/withings')
    expect(response.status).toBe(200)
    expect(response.text ?? '').toBe('')
  })

  test('schedules one sync for a mapped user, joining the notified ranges', async () => {
    const { app, deps } = setup('alice', 1000)
    const first = await request(app)
      .post(URL_WITH_TOKEN)
      .type('form')
      .send({ appli: '1', enddate: '1766100000', startdate: '1766000000', userid: '1234567' })
    await request(app)
      .post(URL_WITH_TOKEN)
      .type('form')
      .send({ appli: '4', enddate: '1766200000', startdate: '1766050000', userid: '1234567' })
    expect(first.status).toBe(200)
    expect(first.body).toEqual({ status: 'ok' })
    await vi.waitFor(() => expect(deps.syncWithingsForUser).toHaveBeenCalled(), { timeout: 3000 })

    expect(deps.getUsernameByWithingsUserId).toHaveBeenCalledWith('1234567')
    expect(deps.syncWithingsForUser).toHaveBeenCalledTimes(1)
    expect(deps.syncWithingsForUser).toHaveBeenCalledWith('alice', {
      end: new Date(1766200000 * 1000),
      start: new Date(1766000000 * 1000),
    })
    expect(deps.auditInfo).toHaveBeenCalledTimes(1)
    expect(deps.auditInfo).toHaveBeenCalledWith('alice', 'sync', 'Withings notification: syncing')
  })

  const notify = (app: express.Express) =>
    request(app).post(URL_WITH_TOKEN).type('form').send({ appli: '1', userid: '1234567' })
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test('a steady stream of notifications syncs once the longest wait is up', async () => {
    const { app, deps } = setup('alice', 80, { maxWaitMs: 150 })
    for (let i = 0; i < 8; i++) {
      await notify(app)
      await wait(40)
    }
    expect(deps.syncWithingsForUser).toHaveBeenCalled()
  })

  test('a notification soon after a notified sync waits until the interval is up', async () => {
    const { app, deps } = setup('alice', 10, { minSyncIntervalMs: 300 })
    await notify(app)
    await vi.waitFor(() => expect(deps.syncWithingsForUser).toHaveBeenCalledTimes(1))
    await notify(app)
    await wait(100)
    expect(deps.syncWithingsForUser).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(deps.syncWithingsForUser).toHaveBeenCalledTimes(2), { timeout: 1000 })
  })

  test('writes no audit row for a notification that starts no sync', async () => {
    const { app, deps } = setup()
    await request(app)
      .post(URL_WITH_TOKEN)
      .type('form')
      .send({ action: 'update', appli: '46', userid: '1234567' })
    await settle()
    expect(deps.auditInfo).not.toHaveBeenCalled()
  })

  test('neither syncs nor writes an audit row for a user who may not sync, such as a read-only one', async () => {
    const { app, deps } = setup()
    deps.shouldSync.mockResolvedValue(false)
    expect((await notify(app)).status).toBe(200)
    await vi.waitFor(() => expect(deps.shouldSync).toHaveBeenCalledWith('alice'))
    await settle()
    expect(deps.auditInfo).not.toHaveBeenCalled()
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('answers 200 and syncs nothing for an unknown user', async () => {
    const { app, deps } = setup(null)
    const response = await request(app).post(URL_WITH_TOKEN).type('form').send({ appli: '1', userid: '9' })
    expect(response.status).toBe(200)
    await settle()
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
    expect(deps.logInfo).toHaveBeenCalledWith(expect.stringContaining('unknown user'))
  })

  test('answers 200 to an unreadable body without looking anything up', async () => {
    const { app, deps } = setup()
    const response = await request(app).post(URL_WITH_TOKEN).type('form').send({ hello: 'world' })
    expect(response.status).toBe(200)
    await settle()
    expect(deps.getUsernameByWithingsUserId).not.toHaveBeenCalled()
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('an unlink notice only checks the grant', async () => {
    const { app, deps } = setup()
    await request(app)
      .post(URL_WITH_TOKEN)
      .type('form')
      .send({ action: 'unlink', appli: '46', userid: '1234567' })
    await vi.waitFor(() => expect(deps.verifyWithingsGrant).toHaveBeenCalledWith('alice'), { timeout: 3000 })
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('a profile update neither syncs nor checks the grant', async () => {
    const { app, deps } = setup()
    await request(app)
      .post(URL_WITH_TOKEN)
      .type('form')
      .send({ action: 'update', appli: '46', userid: '1234567' })
    await settle()
    expect(deps.verifyWithingsGrant).not.toHaveBeenCalled()
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('clearPendingWebhookSyncs drops scheduled syncs', async () => {
    const { app, deps, router } = setup('alice', 100)
    await request(app).post(URL_WITH_TOKEN).type('form').send({ appli: '1', userid: '1234567' })
    await vi.waitFor(() => expect(deps.getUsernameByWithingsUserId).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 5))
    router.clearPendingWebhookSyncs()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
  })

  describe('without the token of the user', () => {
    const refused = [
      ['no token', '/webhooks/withings'],
      ['an empty token', '/webhooks/withings?token='],
      ['a wrong token', '/webhooks/withings?token=wrong-token'],
      ['a token of the wrong length', `${URL_WITH_TOKEN}x`],
      ['a repeated token whose first value is wrong', `/webhooks/withings?token=wrong&token=${TOKEN}`],
      ['a token under an array key', `/webhooks/withings?token[]=${TOKEN}`],
    ] as const

    test.each(refused)('%s is answered 200 and starts nothing', async (_name, url) => {
      const { app, deps } = setup('alice', 5)
      const sync = await request(app).post(url).type('form').send({ appli: '1', userid: '1234567' })
      const unlink = await request(app)
        .post(url)
        .type('form')
        .send({ action: 'unlink', appli: '46', userid: '1234567' })
      expect([sync.status, unlink.status]).toEqual([200, 200])
      expect(sync.body).toEqual({ status: 'ok' })
      await settle()
      expect(deps.syncWithingsForUser).not.toHaveBeenCalled()
      expect(deps.verifyWithingsGrant).not.toHaveBeenCalled()
      expect(deps.auditInfo).not.toHaveBeenCalled()
      expect(deps.logInfo.mock.calls).toEqual([
        ['Withings notification with a wrong or missing token ignored'],
        ['Withings notification with a wrong or missing token ignored'],
      ])
    })

    test('a repeated token counts by its first value', async () => {
      const { app, deps } = setup('alice', 5)
      await request(app)
        .post(`${URL_WITH_TOKEN}&token=wrong`)
        .type('form')
        .send({ appli: '1', userid: '1234567' })
      await vi.waitFor(() => expect(deps.syncWithingsForUser).toHaveBeenCalled())
    })

    test('two users on one Withings account: only the one mapped last is synced', async () => {
      const { app, deps } = setup('bob', 5)
      await request(app).post(URL_WITH_TOKEN).type('form').send({ appli: '1', userid: '1234567' })
      await settle()
      expect(deps.syncWithingsForUser).not.toHaveBeenCalled()

      await request(app)
        .post('/webhooks/withings?token=bob-token')
        .type('form')
        .send({ appli: '1', userid: '1234567' })
      await vi.waitFor(() => expect(deps.syncWithingsForUser).toHaveBeenCalledTimes(1))
      expect(deps.syncWithingsForUser).toHaveBeenCalledWith('bob', undefined)
    })
  })
})
