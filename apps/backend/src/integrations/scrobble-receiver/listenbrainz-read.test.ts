import { describe, expect, test } from 'vitest'

import { parseListensQuery, scrobbleRowToListen } from './listenbrainz-read.ts'

describe('parseListensQuery', () => {
  test('defaults to the newest 25', () => {
    expect(parseListensQuery({})).toEqual({ ok: true, page: { count: 25 } })
  })

  test('holds count to 1…1000', () => {
    expect(parseListensQuery({ count: '0' })).toEqual({ ok: true, page: { count: 1 } })
    expect(parseListensQuery({ count: '50' })).toEqual({ ok: true, page: { count: 50 } })
    expect(parseListensQuery({ count: '5000' })).toEqual({ ok: true, page: { count: 1000 } })
  })

  test('reads the bounds as Unix seconds', () => {
    expect(parseListensQuery({ max_ts: '1765000000', min_ts: '1764000000' })).toEqual({
      ok: true,
      page: { count: 25, maxTs: new Date(1765000000_000), minTs: new Date(1764000000_000) },
    })
  })

  test.each([
    [{ count: 'many' }, 'count'],
    [{ count: '-1' }, 'count'],
    [{ count: '2.5' }, 'count'],
    [{ max_ts: '' }, 'max_ts'],
    [{ max_ts: '1e9' }, 'max_ts'],
    [{ max_ts: '9999999999999' }, 'max_ts'],
    [{ min_ts: '-5' }, 'min_ts'],
    [{ count: ['1', '2'] as unknown as string }, 'count'],
  ])('refuses %o', (query, name) => {
    expect(parseListensQuery(query)).toEqual({
      error: `${name} should be a non-negative integer.`,
      ok: false,
    })
  })
})

describe('scrobbleRowToListen', () => {
  const row = (data: Record<string, unknown>) => ({
    data,
    received_at: new Date('2026-12-15T12:00:00.999Z'),
    recorded_at: new Date('2026-12-15T11:00:00.700Z'),
  })

  test('maps a stored scrobble to a ListenBrainz listen, in whole seconds', () => {
    expect(
      scrobbleRowToListen(
        row({
          album: 'Album',
          albumMbid: 'release-id',
          artist: 'Artist',
          artistMbid: 'artist-id',
          client: 'Pano Scrobbler',
          mbid: 'recording-id',
          received_via: 'listenbrainz',
          track: 'Track',
        }),
        'alice',
      ),
    ).toEqual({
      inserted_at: Math.floor(Date.parse('2026-12-15T12:00:00Z') / 1000),
      listened_at: Math.floor(Date.parse('2026-12-15T11:00:00Z') / 1000),
      track_metadata: {
        additional_info: {
          artist_mbids: ['artist-id'],
          recording_mbid: 'recording-id',
          release_mbid: 'release-id',
          submission_client: 'Pano Scrobbler',
        },
        artist_name: 'Artist',
        release_name: 'Album',
        track_name: 'Track',
      },
      user_name: 'alice',
    })
  })

  test('leaves out an empty album and empty or missing ids, keeping additional_info', () => {
    const listen = scrobbleRowToListen(
      row({ album: '', albumMbid: '', artist: 'Artist', mbid: null, track: 'Track' }),
      'alice',
    )
    expect(listen.track_metadata).toEqual({ additional_info: {}, artist_name: 'Artist', track_name: 'Track' })
  })
})
