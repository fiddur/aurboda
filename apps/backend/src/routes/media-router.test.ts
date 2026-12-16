import type { MediaPlay, MediaSummary, TopMedia } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { MediaPlaysSelection } from '../services/media-plays.ts'

import { createMediaRouter, type MediaRouterDeps } from './media-router.ts'

const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
  req.user = 'tester'
  next()
}

const buildApp = (
  getPlays: (
    user: string,
    window: { start: Date; end: Date },
    selection: MediaPlaysSelection,
  ) => Promise<MediaPlay[]>,
  getPlay: (user: string, id: string) => Promise<MediaPlay | null> = vi.fn(),
  getTop: (
    user: string,
    window: { start: Date; end: Date },
    by: 'artist' | 'album' | 'track',
    limit: number,
  ) => Promise<TopMedia> = vi.fn(),
) => {
  const app = express()
  app.use(createMediaRouter(auth, getPlays, getPlay, getTop) as unknown as express.RequestHandler)
  return app
}

describe('GET /plays', () => {
  test('returns the plays in the window', async () => {
    const getPlays = vi.fn().mockResolvedValue([])
    const res = await supertest(buildApp(getPlays))
      .get('/plays')
      .query({ end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: [], success: true })
    expect(getPlays).toHaveBeenCalledWith(
      'tester',
      { end: new Date('2026-01-11T00:00:00Z'), start: new Date('2026-01-10T00:00:00Z') },
      { artist: undefined, limit: undefined, order: 'asc' },
    )
  })

  test('passes the artist, the order and the limit on', async () => {
    const getPlays = vi.fn().mockResolvedValue([])
    const res = await supertest(buildApp(getPlays)).get('/plays').query({
      artist: '100% Äkta',
      end: '2026-01-11T00:00:00Z',
      limit: '10',
      order: 'desc',
      start: '1970-01-01T00:00:00Z',
    })

    expect(res.status).toBe(200)
    expect(getPlays).toHaveBeenCalledWith(
      'tester',
      { end: new Date('2026-01-11T00:00:00Z'), start: new Date('1970-01-01T00:00:00Z') },
      { artist: '100% Äkta', limit: 10, order: 'desc' },
    )
  })

  test.each([{ limit: '0' }, { limit: '501' }, { order: 'newest' }])('rejects %j', async (bad) => {
    const getPlays = vi.fn()
    const res = await supertest(buildApp(getPlays))
      .get('/plays')
      .query({ end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z', ...bad })

    expect(res.status).toBe(400)
    expect(getPlays).not.toHaveBeenCalled()
  })

  test('rejects a missing window', async () => {
    const getPlays = vi.fn()
    const res = await supertest(buildApp(getPlays)).get('/plays').query({ start: '2026-01-10T00:00:00Z' })

    expect(res.status).toBe(400)
    expect(getPlays).not.toHaveBeenCalled()
  })
})

const samplePlay: MediaPlay = {
  album: '',
  artist: '',
  device: 'laptop',
  ended_at: '2026-01-10T10:32:00.000Z',
  id: 'play/1',
  kind: null,
  max_position_secs: 1790,
  played_ratio: 0.95,
  played_secs: 1710,
  player: 'firefox',
  seek_count: 0,
  source: 'mpris',
  started_at: '2026-01-10T10:02:00.000Z',
  title: 'Yin Yoga',
  track_secs: 1800,
  url: 'https://www.truenakedyoga.com/videos/yin-hips',
}

describe('GET /play', () => {
  test.each(['play/1', '1758718800000-Thunderstruck-AC/DC', 'with space & 100%'])(
    'returns the play for id %s',
    async (id) => {
      const getPlay = vi.fn().mockResolvedValue({ ...samplePlay, id })
      const res = await supertest(buildApp(vi.fn(), getPlay)).get('/play').query({ id })

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ data: { ...samplePlay, id }, success: true })
      expect(getPlay).toHaveBeenCalledWith('tester', id)
    },
  )

  test('rejects a missing id', async () => {
    const getPlay = vi.fn()
    const res = await supertest(buildApp(vi.fn(), getPlay)).get('/play')

    expect(res.status).toBe(400)
    expect(getPlay).not.toHaveBeenCalled()
  })

  test('404s when the play does not exist', async () => {
    const getPlay = vi.fn().mockResolvedValue(null)
    const res = await supertest(buildApp(vi.fn(), getPlay)).get('/play').query({ id: 'missing' })

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Media play not found', success: false })
  })
})

describe('GET /plays/top', () => {
  const window = { end: '2026-11-01T00:00:00Z', start: '2026-10-01T00:00:00Z' }

  test('ranks the plays in the window, ten by default', async () => {
    const top: TopMedia = { distinct: 1, items: [{ name: 'Bach', plays: 3 }], total_plays: 3 }
    const getTop = vi.fn().mockResolvedValue(top)
    const res = await supertest(buildApp(vi.fn(), vi.fn(), getTop))
      .get('/plays/top')
      .query({ ...window, by: 'artist' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: top, success: true })
    expect(getTop).toHaveBeenCalledWith(
      'tester',
      { end: new Date(window.end), start: new Date(window.start) },
      'artist',
      10,
      undefined,
    )
  })

  test('passes the play source on', async () => {
    const getTop = vi.fn().mockResolvedValue({ distinct: 0, items: [], total_plays: 0 })
    const res = await supertest(buildApp(vi.fn(), vi.fn(), getTop))
      .get('/plays/top')
      .query({ ...window, by: 'track', limit: 5, source: 'lastfm' })

    expect(res.status).toBe(200)
    expect(getTop).toHaveBeenCalledWith(
      'tester',
      { end: new Date(window.end), start: new Date(window.start) },
      'track',
      5,
      'lastfm',
    )
  })

  test('rejects an unknown grouping, a limit out of bounds and an unknown source', async () => {
    const getTop = vi.fn()
    const app = buildApp(vi.fn(), vi.fn(), getTop)

    expect(
      (
        await supertest(app)
          .get('/plays/top')
          .query({ ...window, by: 'genre' })
      ).status,
    ).toBe(400)
    expect(
      (
        await supertest(app)
          .get('/plays/top')
          .query({ ...window, by: 'track', limit: 0 })
      ).status,
    ).toBe(400)
    expect(
      (
        await supertest(app)
          .get('/plays/top')
          .query({ ...window, by: 'track', limit: 51 })
      ).status,
    ).toBe(400)
    expect(
      (
        await supertest(app)
          .get('/plays/top')
          .query({ ...window, by: 'track', source: 'spotify' })
      ).status,
    ).toBe(400)
    expect(getTop).not.toHaveBeenCalled()
  })
})

const summary: MediaSummary = {
  albums: 0,
  artists: 0,
  bucket: 'day',
  buckets: [],
  days_with_plays: 0,
  first_played: null,
  kind_counts: { music: 0, spoken: 0, unsorted: 0, video: 0 },
  last_played: null,
  previous_total_plays: 0,
  top_albums: [],
  top_artists: [],
  top_tracks: [],
  total_plays: 0,
  tracks: 0,
}

const buildDepsApp = (deps: Partial<MediaRouterDeps>) => {
  const app = express()
  app.use(express.json())
  app.use(
    createMediaRouter(auth, vi.fn(), vi.fn(), vi.fn(), {
      getSummary: vi.fn(),
      listArtistKinds: vi.fn(),
      setArtistKind: vi.fn(),
      ...deps,
    }) as unknown as express.RequestHandler,
  )
  return app
}

describe('GET /summary', () => {
  const window = { end: '2026-11-01T00:00:00Z', start: '2026-10-01T00:00:00Z' }

  test('summarizes the window with every kind and ten per list by default', async () => {
    const getSummary = vi.fn().mockResolvedValue(summary)
    const res = await supertest(buildDepsApp({ getSummary })).get('/summary').query(window)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: summary, success: true })
    expect(getSummary).toHaveBeenCalledWith('tester', {
      artist: undefined,
      bucket: undefined,
      end: new Date(window.end),
      kinds: ['music', 'spoken', 'video', 'unsorted'],
      limit: 10,
      start: new Date(window.start),
    })
  })

  test('passes kinds, artist, bucket and limit on', async () => {
    const getSummary = vi.fn().mockResolvedValue(summary)
    const res = await supertest(buildDepsApp({ getSummary }))
      .get('/summary')
      .query({ ...window, artist: 'AC/DC', bucket: 'week', kinds: 'music, unsorted', limit: 100 })

    expect(res.status).toBe(200)
    expect(getSummary).toHaveBeenCalledWith('tester', {
      artist: 'AC/DC',
      bucket: 'week',
      end: new Date(window.end),
      kinds: ['music', 'unsorted'],
      limit: 100,
      start: new Date(window.start),
    })
  })

  test.each([
    ['an unknown kind', { ...window, kinds: 'music,podcast' }],
    ['end before start', { end: window.start, start: window.end }],
    ['end equal to start', { end: window.start, start: window.start }],
    ['an unknown bucket', { ...window, bucket: 'hour' }],
    ['a limit out of bounds', { ...window, limit: 1001 }],
  ])('rejects %s', async (_name, query) => {
    const getSummary = vi.fn()
    const res = await supertest(buildDepsApp({ getSummary })).get('/summary').query(query)

    expect(res.status).toBe(400)
    expect(getSummary).not.toHaveBeenCalled()
  })
})

describe('/artist-kinds', () => {
  test('GET lists the kinds set', async () => {
    const kinds = [{ artist: 'Radiolab', kind: 'spoken', updated_at: '2026-10-01T00:00:00.000Z' }]
    const res = await supertest(buildDepsApp({ listArtistKinds: vi.fn().mockResolvedValue(kinds) })).get(
      '/artist-kinds',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: kinds, success: true })
  })

  test('PUT sets a kind', async () => {
    const setArtistKind = vi.fn().mockResolvedValue({ artist: 'Radiolab', kind: 'spoken' })
    const res = await supertest(buildDepsApp({ setArtistKind }))
      .put('/artist-kinds')
      .send({ artist: 'Radiolab', kind: 'spoken' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: { artist: 'Radiolab', kind: 'spoken' }, success: true })
    expect(setArtistKind).toHaveBeenCalledWith('tester', 'Radiolab', 'spoken')
  })

  test('PUT with kind null removes the setting', async () => {
    const setArtistKind = vi.fn().mockResolvedValue({ artist: 'AC/DC', kind: null })
    const res = await supertest(buildDepsApp({ setArtistKind }))
      .put('/artist-kinds')
      .send({ artist: 'AC/DC', kind: null })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: { artist: 'AC/DC', kind: null }, success: true })
    expect(setArtistKind).toHaveBeenCalledWith('tester', 'AC/DC', null)
  })

  test.each([
    ['a blank artist', { artist: '   ', kind: 'music' }],
    ['an artist of combining marks only', { artist: '́', kind: 'music' }],
    ['a missing kind', { artist: 'Radiolab' }],
    ['an unknown kind', { artist: 'Radiolab', kind: 'podcast' }],
    ['an artist too long', { artist: 'x'.repeat(501), kind: 'music' }],
  ])('PUT rejects %s', async (_name, body) => {
    const setArtistKind = vi.fn()
    const res = await supertest(buildDepsApp({ setArtistKind })).put('/artist-kinds').send(body)

    expect(res.status).toBe(400)
    expect(setArtistKind).not.toHaveBeenCalled()
  })
})
