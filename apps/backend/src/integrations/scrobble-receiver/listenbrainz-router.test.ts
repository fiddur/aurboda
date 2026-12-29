import express from 'express'
import request from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { API_TOKEN_EXPIRED_MESSAGE, apiTokenScopeMessage } from '../../services/api-tokens.ts'
import { createListenBrainzRouter } from './listenbrainz-router.ts'
import {
  EXPIRED_TOKEN,
  fakeReceiverDeps,
  NOW,
  OTHER_SOURCE_TOKEN,
  READ_ONLY,
  SCROBBLER_TOKEN,
  TOKEN,
} from './test-fixtures.ts'

const REFUSED = [
  ['an expired token', EXPIRED_TOKEN, 401, API_TOKEN_EXPIRED_MESSAGE],
  [
    'a token for another source',
    OTHER_SOURCE_TOKEN,
    403,
    apiTokenScopeMessage(['source:owntracks'], 'source:scrobbles'),
  ],
] as const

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

  test.each(REFUSED)('refuses %s, saying so', async (_name, token, code, error) => {
    const { deps, stored, tokenUses } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] }, `Token ${token}`)

    expect(res.status).toBe(code)
    expect(res.body).toEqual({ code, error })
    expect(stored).toEqual([])
    expect(tokenUses).toEqual([])
  })

  test.each([TOKEN, SCROBBLER_TOKEN])('takes %s, recorded as used for scrobbles', async (token) => {
    const { deps, stored, tokenUses } = fakeReceiverDeps()
    const res = await submit(appWith(deps), { listen_type: 'single', payload: [listen()] }, `Token ${token}`)

    expect(res.status).toBe(200)
    expect(stored).toHaveLength(1)
    expect(tokenUses.map(({ needs }) => needs)).toEqual([['source:scrobbles']])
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

  test('a token made for scrobbles is valid', async () => {
    const res = await request(appWith(fakeReceiverDeps().deps))
      .get('/listenbrainz/1/validate-token')
      .set('Authorization', `Token ${SCROBBLER_TOKEN}`)
    expect(res.body).toEqual({ code: 200, message: 'Token valid.', user_name: 'alice', valid: true })
  })

  test.each(REFUSED)(
    '%s is answered 200, not valid, with the reason',
    async (_name, token, _code, message) => {
      for (const res of [
        await request(appWith(fakeReceiverDeps().deps))
          .get('/listenbrainz/1/validate-token')
          .set('Authorization', `Token ${token}`),
        await request(appWith(fakeReceiverDeps().deps))
          .get('/listenbrainz/1/validate-token')
          .query({ token }),
      ]) {
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ code: 200, message, valid: false })
      }
    },
  )

  test('a failing lookup is answered as an invalid token', async () => {
    const { deps } = fakeReceiverDeps({
      authorizeApiToken: async () => {
        throw new Error('connection refused')
      },
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(appWith(deps)).get('/listenbrainz/1/validate-token').query({ token: TOKEN })
    logged.mockRestore()
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ code: 200, message: 'Token invalid.', valid: false })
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

describe('GET /listenbrainz/1/user/:user_name/…', () => {
  const read = (app: express.Express, path: string, authorization: string | null = `Token ${TOKEN}`) => {
    const req = request(app).get(`/listenbrainz/1/user/${path}`)
    return authorization === null ? req : req.set('Authorization', authorization)
  }

  const PATHS = ['alice/listens', 'alice/playing-now', 'alice/listen-count']

  test.each(PATHS)('%s needs the Authorization header', async (path) => {
    const res = await read(appWith(fakeReceiverDeps().deps), path, null)
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ code: 401, error: 'You need to provide an Authorization header.' })
  })

  test.each(PATHS)('%s refuses an unknown token', async (path) => {
    const res = await read(appWith(fakeReceiverDeps().deps), path, 'Token aur_pat_unknown')
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ code: 401, error: 'Invalid authorization token.' })
  })

  test.each(PATHS)('%s refuses an expired token and one for another source', async (path) => {
    for (const [, token, code, error] of REFUSED) {
      const res = await read(appWith(fakeReceiverDeps().deps), path, `Token ${token}`)
      expect(res.status).toBe(code)
      expect(res.body).toEqual({ code, error })
    }
  })

  test.each(PATHS)('%s answers a token made for scrobbles', async (path) => {
    const res = await read(appWith(fakeReceiverDeps().deps), path, `Token ${SCROBBLER_TOKEN}`)
    expect(res.status).toBe(200)
  })

  test.each(['bob/listens', 'Alice/playing-now', 'bob/listen-count'])(
    "%s is another user's, answered as not found",
    async (path) => {
      const res = await read(appWith(fakeReceiverDeps().deps), path)
      expect(res.status).toBe(404)
      expect(res.body).toEqual({ code: 404, error: `Cannot find user: ${path.split('/')[0]}` })
    },
  )

  test('listens: the page with the span of all listens', async () => {
    const pages: unknown[] = []
    const { deps } = fakeReceiverDeps({
      listScrobbles: async (_user, page) => {
        pages.push(page)
        return [
          {
            data: { album: 'Album', artist: 'Artist', client: 'Pano Scrobbler', track: 'Track' },
            received_at: new Date((AT + 5) * 1000),
            recorded_at: new Date(AT * 1000),
          },
        ]
      },
      scrobbleSpan: async () => ({
        count: 40,
        latest: new Date(AT * 1000),
        oldest: new Date((AT - 86400) * 1000),
      }),
    })
    const res = await read(appWith(deps), `alice/listens?count=10&max_ts=${AT + 1}`)

    expect(res.status).toBe(200)
    expect(pages).toEqual([{ count: 10, maxTs: new Date((AT + 1) * 1000) }])
    expect(res.body).toEqual({
      payload: {
        count: 1,
        latest_listen_ts: AT,
        listens: [
          {
            inserted_at: AT + 5,
            listened_at: AT,
            track_metadata: {
              additional_info: { submission_client: 'Pano Scrobbler' },
              artist_name: 'Artist',
              release_name: 'Album',
              track_name: 'Track',
            },
            user_name: 'alice',
          },
        ],
        oldest_listen_ts: AT - 86400,
        user_id: 'alice',
      },
    })
  })

  test('listens: min_ts is passed on, and no listens at all answer zeros', async () => {
    const pages: unknown[] = []
    const { deps } = fakeReceiverDeps({
      listScrobbles: async (_user, page) => {
        pages.push(page)
        return []
      },
    })
    const res = await read(appWith(deps), `alice/listens?min_ts=${AT}`)

    expect(pages).toEqual([{ count: 25, minTs: new Date(AT * 1000) }])
    expect(res.body).toEqual({
      payload: { count: 0, latest_listen_ts: 0, listens: [], oldest_listen_ts: 0, user_id: 'alice' },
    })
  })

  test('listens: a bad count is a 400', async () => {
    const res = await read(appWith(fakeReceiverDeps().deps), 'alice/listens?count=lots')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ code: 400, error: 'count should be a non-negative integer.' })
  })

  test('listens: a storage error is a 500 without its message', async () => {
    const { deps } = fakeReceiverDeps({
      scrobbleSpan: async () => {
        throw new Error('connection refused')
      },
    })
    const res = await read(appWith(deps), 'alice/listens')

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ code: 500, error: 'The listens could not be read.' })
  })

  test('playing-now: nothing is playing', async () => {
    const res = await read(appWith(fakeReceiverDeps().deps), 'alice/playing-now')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ payload: { count: 0, listens: [], playing_now: true, user_id: 'alice' } })
  })

  test('listen-count: the number of stored scrobbles', async () => {
    const { deps } = fakeReceiverDeps({
      scrobbleSpan: async () => ({ count: 1234, latest: new Date(), oldest: new Date() }),
    })
    const res = await read(appWith(deps), 'alice/listen-count')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ payload: { count: 1234 } })
  })
})
