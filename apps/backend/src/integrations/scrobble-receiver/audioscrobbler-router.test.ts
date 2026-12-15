import express from 'express'
import request from 'supertest'
import { describe, expect, test } from 'vitest'

import { createAudioscrobblerRouter } from './audioscrobbler-router.ts'
import { fakeReceiverDeps, NOW, READ_ONLY, TOKEN } from './test-fixtures.ts'

const appWith = (deps: ReturnType<typeof fakeReceiverDeps>['deps']) =>
  express().use('/audioscrobbler', createAudioscrobblerRouter(deps))

const AT = String(Math.floor(NOW.getTime() / 1000) - 3600)

const post = (app: express.Express, form: Record<string, string>, path = '/audioscrobbler/2.0/') =>
  request(app).post(path).type('form').send(form)

describe('auth.getMobileSession', () => {
  const form = {
    api_key: 'app-key',
    api_sig: 'sig',
    method: 'auth.getMobileSession',
    password: TOKEN,
    username: 'Whoever',
  }

  test('answers a session keyed by the token, in XML by default', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), form)

    expect(res.status).toBe(200)
    expect(res.type).toBe('text/xml')
    expect(res.text).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="ok"><session><name>alice</name><key>${TOKEN}</key><subscriber>0</subscriber></session></lfm>`,
    )
  })

  test('answers JSON for format=json, the method name in any case', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), { ...form, format: 'json', method: 'AUTH.GETMOBILESESSION' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ session: { key: TOKEN, name: 'alice', subscriber: 0 } })
  })

  test('refuses a password that is not an API token', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), { ...form, format: 'json', password: 'hunter2' })

    expect(res.status).toBe(403)
    expect(res.body).toEqual({
      error: 4,
      message: 'Authentication Failed - You do not have permissions to access the service',
    })
  })

  test('works over GET with query parameters, at /2.0 without the slash', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await request(appWith(deps))
      .get('/audioscrobbler/2.0')
      .query({ ...form, format: 'json' })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ session: { name: 'alice' } })
  })
})

describe('track.scrobble', () => {
  const batch = {
    'album[0]': 'Album',
    'artist[0]': 'Artist',
    'artist[1]': 'Artist',
    format: 'json',
    method: 'track.scrobble',
    sk: TOKEN,
    'timestamp[0]': AT,
    'track[0]': 'One',
    'track[1]': 'Two',
  }

  test('stores the scrobbles it can and counts the ignored one', async () => {
    const { deps, notified, stored } = fakeReceiverDeps()
    const res = await post(appWith(deps), batch)

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ scrobbles: { '@attr': { accepted: 1, ignored: 1 } } })
    expect(stored).toEqual([
      {
        scrobbles: [
          {
            album: 'Album',
            artist: 'Artist',
            received_via: 'audioscrobbler',
            timestamp: new Date(Number(AT) * 1000),
            track: 'One',
          },
        ],
        user: 'alice',
      },
    ])
    expect(notified).toHaveLength(1)
  })

  test('answers XML by default', async () => {
    const { deps } = fakeReceiverDeps()
    const { format: _json, ...xmlBatch } = batch
    const res = await post(appWith(deps), xmlBatch)

    expect(res.type).toBe('text/xml')
    expect(res.text).toContain('<lfm status="ok"><scrobbles accepted="1" ignored="1">')
  })

  test('refuses a bad session key', async () => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await post(appWith(deps), { ...batch, sk: 'aur_pat_unknown' })

    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 9, message: 'Invalid session key - Please re-authenticate' })
    expect(stored).toEqual([])
  })

  test('refuses a call with no scrobbles', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), { format: 'json', method: 'track.scrobble', sk: TOKEN })

    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error: 6 })
  })

  test('refuses to store for a read-only account', async () => {
    const { deps, stored } = fakeReceiverDeps({ readOnlyRefusal: READ_ONLY })
    const res = await post(appWith(deps), batch)

    expect(res.status).toBe(402)
    expect(res.body).toEqual({ error: 16, message: 'Your plan has expired' })
    expect(stored).toEqual([])
  })

  test('answers a storage failure in the protocol shape', async () => {
    const { deps } = fakeReceiverDeps({
      storeScrobbles: async () => {
        throw new Error('connection refused')
      },
    })
    const res = await post(appWith(deps), batch)

    expect(res.status).toBe(500)
    expect(res.body).toMatchObject({ error: 16 })
  })
})

describe('track.updateNowPlaying', () => {
  test('echoes the track and stores nothing', async () => {
    const { deps, stored } = fakeReceiverDeps()
    const res = await post(appWith(deps), {
      artist: 'Artist',
      format: 'json',
      method: 'track.updateNowPlaying',
      sk: TOKEN,
      track: 'Track',
    })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      nowplaying: { artist: { '#text': 'Artist' }, track: { '#text': 'Track' } },
    })
    expect(stored).toEqual([])
  })
})

describe('other calls', () => {
  test('refuses an unknown method', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), { format: 'json', method: 'user.getRecentTracks', sk: TOKEN })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      error: 3,
      message: 'Invalid Method - No method with that name in this package',
    })
  })

  test('answers an oversized body in the protocol shape', async () => {
    const { deps } = fakeReceiverDeps()
    const res = await post(appWith(deps), { method: 'track.scrobble', padding: 'x'.repeat(2 * 1024 * 1024) })

    expect(res.status).toBe(413)
    expect(res.text).toContain('<lfm status="failed"><error code="6">')
  })
})
