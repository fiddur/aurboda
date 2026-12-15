import { describe, expect, test } from 'vitest'

import {
  AUDIOSCROBBLER_ERRORS,
  errorReply,
  escapeXml,
  mergeParams,
  nowPlayingReply,
  parseScrobbleParams,
  responseFormat,
  scrobblesReply,
  sessionReply,
} from './audioscrobbler.ts'

const NOW = new Date('2026-12-15T12:00:00Z')
const AT = String(Math.floor(new Date('2026-12-15T10:00:00Z').getTime() / 1000))

describe('escapeXml', () => {
  test('escapes the five XML specials', () => {
    expect(escapeXml(`Simon & Garfunkel <"live"> 'n'`)).toBe(
      'Simon &amp; Garfunkel &lt;&quot;live&quot;&gt; &apos;n&apos;',
    )
  })
})

describe('mergeParams', () => {
  test('merges the query and the body, the body winning, and keeps strings only', () => {
    expect(mergeParams({ format: 'json', method: 'a', n: ['x', 'y'] }, { method: 'b', o: { p: 1 } })).toEqual(
      {
        format: 'json',
        method: 'b',
        n: 'x',
      },
    )
  })

  test('takes a missing body', () => {
    expect(mergeParams({ method: 'a' }, undefined)).toEqual({ method: 'a' })
  })
})

describe('responseFormat', () => {
  test('is JSON only when asked for', () => {
    expect(responseFormat({ format: 'JSON' })).toBe('json')
    expect(responseFormat({ format: 'xml' })).toBe('xml')
    expect(responseFormat({})).toBe('xml')
  })
})

describe('parseScrobbleParams', () => {
  test('reads indexed scrobbles in index order', () => {
    const parsed = parseScrobbleParams(
      {
        'album[1]': 'Album',
        'artist[0]': 'First',
        'artist[1]': 'Second',
        'mbid[1]': 'recording-2',
        'timestamp[0]': AT,
        'timestamp[1]': AT,
        'track[0]': 'One',
        'track[1]': 'Two',
      },
      NOW,
    )
    expect(parsed.ok && parsed.entries.map((e) => e.scrobble)).toEqual([
      {
        artist: 'First',
        received_via: 'audioscrobbler',
        timestamp: new Date(Number(AT) * 1000),
        track: 'One',
      },
      {
        album: 'Album',
        artist: 'Second',
        mbid: 'recording-2',
        received_via: 'audioscrobbler',
        timestamp: new Date(Number(AT) * 1000),
        track: 'Two',
      },
    ])
  })

  test('reads one un-indexed scrobble', () => {
    const parsed = parseScrobbleParams({ artist: 'A', timestamp: AT, track: 'T' }, NOW)
    expect(parsed.ok && parsed.entries.map((e) => e.scrobble?.track)).toEqual(['T'])
  })

  test('ignores an entry without artist, track or a valid timestamp, or too far ahead', () => {
    const tooLate = String(Math.floor(NOW.getTime() / 1000) + 25 * 3600)
    const parsed = parseScrobbleParams(
      {
        'artist[0]': '',
        'artist[1]': 'A',
        'artist[2]': 'A',
        'artist[3]': 'A',
        'timestamp[0]': AT,
        'timestamp[1]': AT,
        'timestamp[2]': 'yesterday',
        'timestamp[3]': tooLate,
        'track[0]': 'T',
        'track[1]': ' ',
        'track[2]': 'T',
        'track[3]': 'T',
      },
      NOW,
    )
    expect(parsed.ok && parsed.entries.map((e) => [e.ignored.code, e.scrobble])).toEqual([
      [1, undefined],
      [2, undefined],
      [3, undefined],
      [4, undefined],
    ])
  })

  test('refuses no scrobbles at all, and more than 50', () => {
    expect(parseScrobbleParams({ method: 'track.scrobble' }, NOW)).toEqual({ ok: false })
    const tooMany = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [
        [`artist[${i}]`, 'A'],
        [`track[${i}]`, 'T'],
        [`timestamp[${i}]`, AT],
      ]).flat(),
    )
    expect(parseScrobbleParams(tooMany, NOW)).toEqual({ ok: false })
  })
})

describe('replies', () => {
  test('a session in XML and JSON', () => {
    const reply = sessionReply('alice', 'aur_pat_x')
    expect(reply.json).toEqual({ session: { key: 'aur_pat_x', name: 'alice', subscriber: 0 } })
    expect(reply.xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="ok"><session><name>alice</name><key>aur_pat_x</key><subscriber>0</subscriber></session></lfm>',
    )
  })

  test('an error in XML and JSON', () => {
    const reply = errorReply(403, AUDIOSCROBBLER_ERRORS.badSession)
    expect(reply.status).toBe(403)
    expect(reply.json).toEqual({ error: 9, message: 'Invalid session key - Please re-authenticate' })
    expect(reply.xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="failed"><error code="9">Invalid session key - Please re-authenticate</error></lfm>',
    )
  })

  test('one scrobble is an object in JSON, and echoes what was sent, escaped', () => {
    const parsed = parseScrobbleParams({ album: 'A & B', artist: 'X', timestamp: AT, track: 'T' }, NOW)
    if (!parsed.ok) throw new Error('not parsed')
    const reply = scrobblesReply(parsed.entries)
    expect(reply.json).toEqual({
      scrobbles: {
        '@attr': { accepted: 1, ignored: 0 },
        scrobble: {
          album: { '#text': 'A & B', corrected: '0' },
          albumArtist: { '#text': '', corrected: '0' },
          artist: { '#text': 'X', corrected: '0' },
          ignoredMessage: { '#text': '', code: '0' },
          timestamp: AT,
          track: { '#text': 'T', corrected: '0' },
        },
      },
    })
    expect(reply.xml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="ok"><scrobbles accepted="1" ignored="0"><scrobble><track corrected="0">T</track><artist corrected="0">X</artist><album corrected="0">A &amp; B</album><albumArtist corrected="0"></albumArtist><timestamp>${AT}</timestamp><ignoredMessage code="0"></ignoredMessage></scrobble></scrobbles></lfm>`,
    )
  })

  test('several scrobbles are an array, counting the ignored ones', () => {
    const parsed = parseScrobbleParams(
      { 'artist[0]': 'X', 'artist[1]': 'X', 'timestamp[0]': AT, 'track[0]': 'T', 'track[1]': 'T' },
      NOW,
    )
    if (!parsed.ok) throw new Error('not parsed')
    const reply = scrobblesReply(parsed.entries)
    expect(reply.json).toMatchObject({ scrobbles: { '@attr': { accepted: 1, ignored: 1 } } })
    expect(Array.isArray((reply.json as { scrobbles: { scrobble: unknown } }).scrobbles.scrobble)).toBe(true)
    expect(reply.xml).toContain('<scrobbles accepted="1" ignored="1">')
    expect(reply.xml).toContain('<ignoredMessage code="3">Timestamp was missing or invalid</ignoredMessage>')
  })

  test('now playing echoes the track', () => {
    const reply = nowPlayingReply({ artist: 'X', track: 'T' })
    expect(reply.json).toMatchObject({ nowplaying: { artist: { '#text': 'X' }, track: { '#text': 'T' } } })
    expect(reply.xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<lfm status="ok"><nowplaying><track corrected="0">T</track><artist corrected="0">X</artist><album corrected="0"></album><albumArtist corrected="0"></albumArtist><ignoredMessage code="0"></ignoredMessage></nowplaying></lfm>',
    )
  })
})
