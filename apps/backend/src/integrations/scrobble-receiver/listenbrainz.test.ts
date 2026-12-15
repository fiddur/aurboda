import { describe, expect, test } from 'vitest'

import { checkListenBrainzSubmission, listenBrainzToken, listensToScrobbles } from './listenbrainz.ts'

const NOW = new Date('2026-12-15T12:00:00Z')
const AT = Math.floor(new Date('2026-12-15T10:00:00Z').getTime() / 1000)

const listen = (overrides: Record<string, unknown> = {}, listened_at: number | null = AT) => ({
  ...(listened_at === null ? {} : { listened_at }),
  track_metadata: { artist_name: 'Artist', track_name: 'Track', ...overrides },
})

describe('listenBrainzToken', () => {
  test.each([
    ['Token aur_pat_abc', 'aur_pat_abc'],
    ['token aur_pat_abc', 'aur_pat_abc'],
    ['Bearer aur_pat_abc', 'aur_pat_abc'],
    ['Basic abc', undefined],
    ['Token', undefined],
    [undefined, undefined],
  ])('%s is %s', (header, token) => {
    expect(listenBrainzToken(header)).toBe(token)
  })
})

describe('checkListenBrainzSubmission', () => {
  test('accepts one single listen', () => {
    expect(checkListenBrainzSubmission({ listen_type: 'single', payload: [listen()] }).ok).toBe(true)
  })

  test('refuses two listens for single', () => {
    expect(checkListenBrainzSubmission({ listen_type: 'single', payload: [listen(), listen()] })).toEqual({
      error: 'JSON document should contain exactly one listen for listen_type single.',
      ok: false,
    })
  })

  test('refuses a single listen without listened_at', () => {
    const result = checkListenBrainzSubmission({ listen_type: 'single', payload: [listen({}, null)] })
    expect(result).toEqual({
      error: 'JSON document must contain listened_at for listen_type single.',
      ok: false,
    })
  })

  test('accepts playing_now without listened_at', () => {
    expect(checkListenBrainzSubmission({ listen_type: 'playing_now', payload: [listen({}, null)] }).ok).toBe(
      true,
    )
  })

  test('accepts up to 1000 listens in an import, not more', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => listen({}, AT - i))
    expect(checkListenBrainzSubmission({ listen_type: 'import', payload: many(1000) }).ok).toBe(true)
    expect(checkListenBrainzSubmission({ listen_type: 'import', payload: many(1001) }).ok).toBe(false)
  })

  test('names the field a malformed listen gets wrong', () => {
    const result = checkListenBrainzSubmission({
      listen_type: 'single',
      payload: [{ listened_at: AT, track_metadata: { artist_name: 'Artist' } }],
    })
    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toMatch(/^payload\.0\.track_metadata\.track_name: /)
  })

  test('refuses an unknown listen_type', () => {
    expect(checkListenBrainzSubmission({ listen_type: 'later', payload: [listen()] }).ok).toBe(false)
  })

  test('accepts additional_info keys it does not know', () => {
    const result = checkListenBrainzSubmission({
      listen_type: 'single',
      payload: [listen({ additional_info: { duration_ms: 1000, origin_url: 'https://example.org' } })],
    })
    expect(result.ok).toBe(true)
  })
})

describe('listensToScrobbles', () => {
  test('maps a listen with its metadata', () => {
    const scrobbles = listensToScrobbles(
      {
        listen_type: 'single',
        payload: [
          listen({
            additional_info: {
              artist_mbids: ['artist-1', 'artist-2'],
              media_player: 'Firefox',
              recording_mbid: 'recording-1',
              release_mbid: 'release-1',
              submission_client: 'Web Scrobbler',
            },
            release_name: 'Album',
          }),
        ],
      },
      NOW,
    )
    expect(scrobbles).toEqual([
      {
        album: 'Album',
        albumMbid: 'release-1',
        artist: 'Artist',
        artistMbid: 'artist-1',
        client: 'Web Scrobbler',
        mbid: 'recording-1',
        received_via: 'listenbrainz',
        timestamp: new Date(AT * 1000),
        track: 'Track',
      },
    ])
  })

  test('falls back to the media player for the client, and leaves out what is missing', () => {
    const [scrobble] = listensToScrobbles(
      { listen_type: 'single', payload: [listen({ additional_info: { media_player: 'Navidrome' } })] },
      NOW,
    )
    expect(scrobble).toEqual({
      artist: 'Artist',
      client: 'Navidrome',
      received_via: 'listenbrainz',
      timestamp: new Date(AT * 1000),
      track: 'Track',
    })
  })

  test('stores nothing for playing_now', () => {
    expect(listensToScrobbles({ listen_type: 'playing_now', payload: [listen({}, null)] }, NOW)).toEqual([])
  })

  test('skips a listen more than a day in the future', () => {
    const tooLate = Math.floor(NOW.getTime() / 1000) + 25 * 3600
    const scrobbles = listensToScrobbles(
      { listen_type: 'import', payload: [listen(), listen({}, tooLate)] },
      NOW,
    )
    expect(scrobbles.map((s) => s.timestamp)).toEqual([new Date(AT * 1000)])
  })

  test('skips a listen whose time is past what a date can hold', () => {
    const scrobbles = listensToScrobbles(
      { listen_type: 'import', payload: [listen(), listen({}, 9e12)] },
      NOW,
    )
    expect(scrobbles.map((s) => s.timestamp)).toEqual([new Date(AT * 1000)])
  })
})
