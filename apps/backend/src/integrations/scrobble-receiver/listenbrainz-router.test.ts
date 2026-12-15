import express from 'express'
import request from 'supertest'
import { describe, expect, test } from 'vitest'

import { createListenBrainzRouter } from './listenbrainz-router.ts'
import { fakeReceiverDeps, NOW, READ_ONLY, TOKEN } from './test-fixtures.ts'

const appWith = (deps: ReturnType<typeof fakeReceiverDeps>['deps']) =>
  express().use('/listenbrainz', createListenBrainzRouter(deps))

const AT = Math.floor(NOW.getTime() / 1000) - 3600

const listen = (listened_at: number | null = AT, track = 'Track') => ({
  ...(listened_at === null ? {} : { listened_at }),
  track_metadata: {
    additional_info: { submission_client: 'Web Scrobbler' },
    artist_name: 'Artist',
    release_name: 'Album',
    track_name: track,
  },
})

const submit = (app: express.Express, body: unknown, authorization: string | null = `Token ${TOKEN}`) => {
  const req = request(app).post('/listenbrainz/1/submit-listens')
  return (authorization === null ? req : req.set('Authorization', authorization)).send(body as object)
}

describe('POST /listenbrainz/1/submit-listens', () => {
  test('stores a single listen and runs the rules over it', async () => {
    const { deps, notified, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
    expect(stored).toEqual([
      {
        scrobbles: [
          {
            album: 'Album',
            artist: 'Artist',
            client: 'Web Scrobbler',
            received_via: 'listenbrainz',
            timestamp: new Date(AT * 1000),
            track: 'Track',
          },
        ],
        user: 'alice',
      },
    ])
    expect(notified).toEqual([{ end: new Date(AT * 1000), start: new Date(AT * 1000), user: 'alice' }])
  })

  test('stores an import, notifying over its whole span', async () => {
    const { deps, notified, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), {
      listen_type: 'import',
      payload: [listen(AT - 600, 'One'), listen(AT, 'Two')],
    })

    expect(res.status).toBe(200)
    expect(stored[0]?.scrobbles.map((s) => s.track)).toEqual(['One', 'Two'])
    expect(notified).toEqual([
      { end: new Date(AT * 1000), start: new Date((AT - 600) * 1000), user: 'alice' },
    ])
  })

  test('accepts the Bearer scheme as well', async () => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] }, `Bearer ${TOKEN}`)
    expect(res.status).toBe(200)
    expect(stored).toHaveLength(1)
  })

  test('accepts playing_now and stores nothing', async () => {
    const { deps, notified, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'playing_now', payload: [listen(null)] })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
    expect(stored).toEqual([])
    expect(notified).toEqual([])
  })

  test('refuses a request without an Authorization header', async () => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] }, null)

    expect(res.status).toBe(401)
    expect(res.body).toEqual({ code: 401, error: 'You need to provide an Authorization header.' })
    expect(stored).toEqual([])
  })

  test.each([`Token aur_pat_unknown`, 'Token not-an-api-token'])('refuses %s', async (authorization) => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] }, authorization)

    expect(res.status).toBe(401)
    expect(res.body).toEqual({ code: 401, error: 'Invalid authorization token.' })
    expect(stored).toEqual([])
  })

  test('refuses two listens for single', async () => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen(), listen()] })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      code: 400,
      error: 'JSON document should contain exactly one listen for listen_type single.',
    })
    expect(stored).toEqual([])
  })

  test('answers a body that is not JSON in the protocol shape', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await request(appWith(deps))
      .post('/listenbrainz/1/submit-listens')
      .set('Authorization', `Token ${TOKEN}`)
      .set('Content-Type', 'application/json')
      .send('{"listen_type":')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ code: 400, error: 'Cannot parse JSON document.' })
  })

  test('answers an oversized body in the protocol shape', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await request(appWith(deps))
      .post('/listenbrainz/1/submit-listens')
      .set('Authorization', `Token ${TOKEN}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ listen_type: 'import', padding: 'x'.repeat(3 * 1024 * 1024), payload: [] }))

    expect(res.status).toBe(413)
    expect(res.body).toMatchObject({ code: 413 })
  })

  test('refuses to store for a read-only account', async () => {
    const { deps, stored } = fakeReceiverDeps({ readOnlyRefusal: READ_ONLY })
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] })

    expect(res.status).toBe(402)
    expect(res.body).toEqual({ code: 402, error: 'Your plan has expired' })
    expect(stored).toEqual([])
  })

  test('answers a storage failure in the protocol shape', async () => {
    const { deps } = fakeReceiverDeps({
      storeScrobbles: async () => {
        throw new Error('connection refused')
      },
    })
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] })

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ code: 500, error: 'The listens could not be stored.' })
  })
})

describe('GET /listenbrainz/1/validate-token', () => {
  test('a valid token in the header names its owner', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await request(appWith(deps))
      .get('/listenbrainz/1/validate-token')
      .set('Authorization', `Token ${TOKEN}`)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ code: 200, message: 'Token valid.', user_name: 'alice', valid: true })
  })

  test('a valid token in the query', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await request(appWith(deps)).get('/listenbrainz/1/validate-token').query({ token: TOKEN })

    expect(res.body).toMatchObject({ user_name: 'alice', valid: true })
  })

  test('an invalid or missing token is answered 200, not valid', async () => {
    const { deps } = fakeReceiverDeps()
    const invalid = await request(appWith(deps))
      .get('/listenbrainz/1/validate-token')
      .set('Authorization', 'Token aur_pat_unknown')
    const missing = await request(appWith(deps)).get('/listenbrainz/1/validate-token')

    for (const res of [invalid, missing]) {
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ code: 200, message: 'Token invalid.', valid: false })
    }
  })
})
