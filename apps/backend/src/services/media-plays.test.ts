import type { MediaCondition, MediaKind, MediaPlay } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { UserRegexRunner } from './user-regex.ts'

import { inProcessUserRegex } from '../test/in-process-user-regex.ts'
import {
  dedupeAgainstLastfm,
  deriveMediaKind,
  effectiveMediaKind,
  matchesMediaCondition,
  mergeRuleUpdate,
  mprisRecordToPlay,
  newestMediaPlays,
  pickLongestPlay,
  playedRatio,
  playRange,
  playsInWindow,
  scrobbleRecordToPlay,
  selectMediaPlays,
  stripTitles,
  validateOutputMediaField,
  validateRuleShape,
} from './media-plays.ts'

const mpris = (overrides: Partial<MediaPlay> = {}): MediaPlay => ({
  album: '',
  artist: 'Portishead',
  device: 'laptop',
  ended_at: '2026-01-10T10:04:00.000Z',
  id: 'm1',
  kind: null,
  max_position_secs: 240,
  played_ratio: 1,
  played_secs: 240,
  player: 'firefox',
  seek_count: 0,
  source: 'mpris',
  started_at: '2026-01-10T10:00:00.000Z',
  title: 'Roads',
  track_secs: 240,
  url: 'https://www.youtube.com/watch?v=abc',
  ...overrides,
})

const scrobble = (overrides: Partial<MediaPlay> = {}): MediaPlay =>
  ({
    ...scrobbleRecordToPlay('s1', new Date('2026-01-10T10:02:00.000Z'), {
      album: 'Dummy',
      artist: 'Portishead',
      track: 'Roads',
    }),
    ...overrides,
  }) as MediaPlay

const cond = (overrides: Partial<MediaCondition> = {}): MediaCondition => ({
  kind: 'media',
  match_mode: 'contains',
  ...overrides,
})

const yogaTitle = 'Yin Yoga for Healthy Hips with Meagan — True Naked Yoga'

describe('playedRatio', () => {
  test('divides played by track seconds', () => {
    expect(playedRatio(900, 1800)).toBe(0.5)
  })

  test('is null when either is unknown or track is zero', () => {
    expect(playedRatio(900, null)).toBeNull()
    expect(playedRatio(null, 1800)).toBeNull()
    expect(playedRatio(900, 0)).toBeNull()
  })
})

describe('deriveMediaKind', () => {
  test('Last.fm plays are music, with or without names', () => {
    expect(deriveMediaKind({ album: '', artist: '', source: 'lastfm' })).toBe('music')
  })

  test('MPRIS plays are music with an artist and an album, else unknown', () => {
    expect(deriveMediaKind({ album: 'Debut', artist: 'Björk', source: 'mpris' })).toBe('music')
    expect(deriveMediaKind({ album: ' ', artist: 'Björk', source: 'mpris' })).toBeNull()
    expect(deriveMediaKind({ album: 'Debut', artist: '', source: 'mpris' })).toBeNull()
  })
})

describe('effectiveMediaKind', () => {
  const kinds = new Map<string, MediaKind>([['bjork', 'video']])

  test("the artist's kind beats the derived one, matched by folded name", () => {
    expect(effectiveMediaKind({ album: 'Debut', artist: ' Björk ', source: 'lastfm' }, kinds)).toBe('video')
    expect(effectiveMediaKind({ album: '', artist: 'BJORK', source: 'mpris' }, kinds)).toBe('video')
  })

  test('without a kind set, a scrobble is music', () => {
    expect(effectiveMediaKind({ album: '', artist: 'Satie', source: 'lastfm' }, kinds)).toBe('music')
  })

  test('without a kind set, an MPRIS play with artist and album is music, without album unknown', () => {
    expect(effectiveMediaKind({ album: 'Piano', artist: 'Satie', source: 'mpris' }, kinds)).toBe('music')
    expect(effectiveMediaKind({ album: '', artist: 'Satie', source: 'mpris' }, kinds)).toBeNull()
  })

  test('a blank artist never takes a kind set for the empty key', () => {
    const blank = new Map<string, MediaKind>([['', 'spoken']])
    expect(effectiveMediaKind({ album: '', artist: '  ', source: 'mpris' }, blank)).toBeNull()
  })
})

describe('record mapping', () => {
  test('mpris record keeps nullable track_secs and computes ratio', () => {
    const play = mprisRecordToPlay('p1', {
      album: '',
      artist: '',
      device: 'laptop',
      ended_at: '2026-01-10T10:30:00.000Z',
      max_position_secs: 1700,
      played_secs: 1700,
      player: 'mpv',
      seek_count: 1,
      started_at: '2026-01-10T10:00:00.000Z',
      title: 'Talk',
      track_secs: null,
      url: '',
    })
    expect(play).toMatchObject({
      id: 'p1',
      kind: null,
      played_ratio: null,
      source: 'mpris',
      track_secs: null,
    })
  })

  test('scrobble maps track to title with null play stats', () => {
    expect(scrobble()).toMatchObject({
      ended_at: null,
      kind: 'music',
      played_secs: null,
      source: 'lastfm',
      started_at: '2026-01-10T10:02:00.000Z',
      title: 'Roads',
      url: '',
    })
  })
})

describe('dedupeAgainstLastfm', () => {
  test('drops a scrobble of the same track within five minutes', () => {
    expect(dedupeAgainstLastfm([mpris()], [scrobble()]).map((p) => p.id)).toEqual(['m1'])
  })

  test('keeps a scrobble more than five minutes away', () => {
    const late = scrobble({ started_at: '2026-01-10T10:05:01.000Z' })
    expect(dedupeAgainstLastfm([mpris()], [late]).map((p) => p.id)).toEqual(['m1', 's1'])
  })

  test('an mpris play without artist never matches', () => {
    expect(dedupeAgainstLastfm([mpris({ artist: '' })], [scrobble()])).toHaveLength(2)
  })

  test('comparison ignores case and surrounding whitespace', () => {
    const play = mpris({ artist: '  portishead ', title: 'ROADS ' })
    expect(dedupeAgainstLastfm([play], [scrobble()]).map((p) => p.id)).toEqual(['m1'])
  })

  test('result does not depend on which arrived first', () => {
    const other = scrobble({ id: 's2', started_at: '2026-01-10T09:00:00.000Z', title: 'Glory Box' })
    const a = dedupeAgainstLastfm([mpris()], [scrobble(), other])
    const b = dedupeAgainstLastfm([mpris()], [other, scrobble()])
    expect(a).toEqual(b)
    expect(a.map((p) => p.id)).toEqual(['s2', 'm1'])
  })
})

describe('selectMediaPlays', () => {
  const plays = [
    mpris({ artist: 'Bjork', id: 'a', started_at: '2026-01-10T10:00:00.000Z' }),
    mpris({ artist: 'The Paper Lanterns', id: 'b', started_at: '2026-01-10T11:00:00.000Z' }),
    mpris({ artist: ' björk ', id: 'c', started_at: '2026-01-10T12:00:00.000Z' }),
    mpris({ artist: '', id: 'd', started_at: '2026-01-10T13:00:00.000Z' }),
  ]
  const ids = (selected: MediaPlay[]) => selected.map((play) => play.id)

  test('absent options change nothing', () => {
    expect(selectMediaPlays(plays)).toEqual(plays)
    expect(selectMediaPlays(plays, {})).toEqual(plays)
  })

  test('matches the artist case- and accent-insensitively', () => {
    expect(ids(selectMediaPlays(plays, { artist: 'Björk' }))).toEqual(['a', 'c'])
    expect(ids(selectMediaPlays(plays, { artist: 'BJORK' }))).toEqual(['a', 'c'])
  })

  test.each(['', '   ', '\u0301'])('an artist %j blank once folded matches nothing', (artist) => {
    expect(selectMediaPlays(plays, { artist })).toEqual([])
  })

  test('desc with a limit gives the newest plays, newest first', () => {
    expect(ids(selectMediaPlays(plays, { limit: 2, order: 'desc' }))).toEqual(['d', 'c'])
    expect(ids(selectMediaPlays(plays, { artist: 'bjork', limit: 1, order: 'desc' }))).toEqual(['c'])
  })

  test('asc with a limit gives the oldest plays', () => {
    expect(ids(selectMediaPlays(plays, { limit: 3 }))).toEqual(['a', 'b', 'c'])
  })

  test('does not reorder the input', () => {
    selectMediaPlays(plays, { order: 'desc' })
    expect(ids(plays)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('playsInWindow', () => {
  const window = { end: new Date('2026-01-11T00:00:00.000Z'), start: new Date('2026-01-10T00:00:00.000Z') }

  test('keeps MPRIS plays overlapping the window and scrobbles starting in it', () => {
    const before = mpris({
      ended_at: '2026-01-10T00:02:00.000Z',
      id: 'm0',
      started_at: '2026-01-09T23:58:00.000Z',
    })
    const early = scrobble({ id: 's0', started_at: '2026-01-09T23:59:00.000Z', title: 'Glory Box' })
    expect(playsInWindow([before, mpris()], [early, scrobble()], window).map((p) => p.id)).toEqual([
      'm0',
      'm1',
    ])
  })
})

describe('newestMediaPlays', () => {
  const DAY_MS = 24 * 60 * 60 * 1000
  const window = { end: new Date('2026-12-18T00:00:00.000Z'), start: new Date('1970-01-01T00:00:00.000Z') }
  const at = (daysAgo: number, minutes = 0) =>
    new Date(window.end.getTime() - daysAgo * DAY_MS + minutes * 60_000).toISOString()
  const ended = (started: string) => new Date(Date.parse(started) + 4 * 60_000).toISOString()

  const history = (() => {
    const all = { lastfm: [] as MediaPlay[], mpris: [] as MediaPlay[] }
    for (const daysAgo of [1, 3, 20, 45, 200, 900, 5000]) {
      const started = at(daysAgo)
      all.mpris.push(mpris({ ended_at: ended(started), id: `m${daysAgo}`, started_at: started }))
      all.lastfm.push(scrobble({ id: `s${daysAgo}`, started_at: at(daysAgo, 2) }))
      all.lastfm.push(
        scrobble({ artist: 'Björk', id: `b${daysAgo}`, started_at: at(daysAgo, 30), title: 'Joga' }),
      )
    }
    all.lastfm.push(
      scrobble({ artist: 'bjork', id: 'b-only', started_at: at(6000), title: 'Human Behaviour' }),
    )
    return all
  })()

  const reader = () => {
    const spans: { start: string; end: string }[] = []
    const read = async (span: { start: Date; end: Date }) => {
      spans.push({ end: span.end.toISOString(), start: span.start.toISOString() })
      return playsInWindow(history.mpris, history.lastfm, span)
    }
    return { read, spans }
  }

  const wholeRead = (selection: { artist?: string; limit: number }) =>
    selectMediaPlays(playsInWindow(history.mpris, history.lastfm, window), { ...selection, order: 'desc' })

  const ids = (plays: MediaPlay[]) => plays.map((p) => p.id)

  test.each([
    { limit: 1 },
    { limit: 3 },
    { limit: 10 },
    { limit: 100 },
    { artist: 'Portishead', limit: 2 },
    { artist: 'portishead', limit: 6 },
    { artist: 'BJORK', limit: 4 },
    { artist: 'Björk', limit: 8 },
    { artist: 'Björk', limit: 50 },
    { artist: 'Nobody', limit: 5 },
  ])('gives what a read of the whole window gives, for %o', async (selection) => {
    const { read } = reader()
    expect(ids(await newestMediaPlays(read, window, selection))).toEqual(ids(wholeRead(selection)))
  })

  test('an MPRIS play hides its duplicate scrobble, whichever span reads it', async () => {
    const { read } = reader()
    const newest = ids(await newestMediaPlays(read, window, { artist: 'Portishead', limit: 7 }))
    expect(newest).toEqual(['m1', 'm3', 'm20', 'm45', 'm200', 'm900', 'm5000'])
  })

  test('reads only the last span when it holds enough plays', async () => {
    const { read, spans } = reader()
    expect(ids(await newestMediaPlays(read, window, { artist: 'Björk', limit: 2 }))).toEqual(['b1', 'b3'])
    expect(spans).toEqual([{ end: window.end.toISOString(), start: at(30) }])
  })

  test('reads spans doubling back to the start of the window when there are too few plays', async () => {
    const { read, spans } = reader()
    await newestMediaPlays(read, window, { artist: 'Nobody', limit: 1 })
    expect(spans[1]).toEqual({ end: at(30), start: at(90) })
    expect(spans.at(-1)?.start).toBe(window.start.toISOString())
    expect(spans.length).toBeLessThan(12)
  })

  test('an MPRIS play overlapping two spans counts once', async () => {
    const started = at(30, -10)
    const across = mpris({ ended_at: at(30, 10), id: 'across', started_at: started })
    const read = async (span: { start: Date; end: Date }) => playsInWindow([across], [], span)
    expect(ids(await newestMediaPlays(read, window, { limit: 5 }))).toEqual(['across'])
  })

  test.each(['', '\u0301'])('an artist %j blank once folded reads nothing', async (artist) => {
    const { read, spans } = reader()
    expect(await newestMediaPlays(read, window, { artist, limit: 10 })).toEqual([])
    expect(spans).toEqual([])
  })
})

describe('playRange', () => {
  test('uses ended_at, or one minute for plays without one', () => {
    expect(playRange(mpris()).end.toISOString()).toBe('2026-01-10T10:04:00.000Z')
    expect(playRange(scrobble()).end.toISOString()).toBe('2026-01-10T10:03:00.000Z')
  })
})

describe('matchesMediaCondition', () => {
  const yoga = mpris({
    artist: '',
    played_ratio: 0.95,
    played_secs: 1710,
    title: yogaTitle,
    track_secs: 1800,
    url: 'https://www.truenakedyoga.com/videos/yin-hips',
  })

  test('url_host matches the host and its subdomains', () => {
    expect(matchesMediaCondition(yoga, cond({ url_host: ['truenakedyoga.com'] }))).toBe(true)
    expect(matchesMediaCondition(yoga, cond({ url_host: ['WWW.TrueNakedYoga.com'] }))).toBe(true)
  })

  test('url_host does not match a host that merely ends with the name', () => {
    const lookalike = { ...yoga, url: 'https://nottruenakedyoga.com/x' }
    expect(matchesMediaCondition(lookalike, cond({ url_host: ['truenakedyoga.com'] }))).toBe(false)
  })

  test('url_host never matches an empty or unparsable url', () => {
    expect(matchesMediaCondition({ ...yoga, url: '' }, cond({ url_host: ['truenakedyoga.com'] }))).toBe(false)
    expect(matchesMediaCondition({ ...yoga, url: 'not a url' }, cond({ url_host: ['x.com'] }))).toBe(false)
  })

  test('title contains vs exact', () => {
    expect(matchesMediaCondition(yoga, cond({ title: 'yin yoga' }))).toBe(true)
    expect(matchesMediaCondition(yoga, cond({ match_mode: 'exact', title: 'yin yoga' }))).toBe(false)
    expect(matchesMediaCondition(yoga, cond({ match_mode: 'exact', title: yogaTitle.toUpperCase() }))).toBe(
      true,
    )
  })

  test('artist matches any of the given names', () => {
    expect(matchesMediaCondition(mpris(), cond({ artist: ['Massive Attack', 'portis'] }))).toBe(true)
    expect(matchesMediaCondition(mpris(), cond({ artist: ['Massive Attack'] }))).toBe(false)
  })

  test('player matches exactly, case-insensitive', () => {
    expect(matchesMediaCondition(mpris(), cond({ player: ['Firefox'] }))).toBe(true)
    expect(matchesMediaCondition(mpris(), cond({ player: ['fire'] }))).toBe(false)
  })

  test('min_played_secs fails plays without played_secs', () => {
    expect(matchesMediaCondition(yoga, cond({ min_played_secs: 600 }))).toBe(true)
    expect(matchesMediaCondition(scrobble(), cond({ min_played_secs: 1 }))).toBe(false)
  })

  test('min_played_ratio is skipped when the track length is unknown', () => {
    const noLength = { ...yoga, played_ratio: null, track_secs: null }
    expect(matchesMediaCondition(noLength, cond({ min_played_ratio: 0.8 }))).toBe(true)
    expect(matchesMediaCondition(scrobble(), cond({ min_played_ratio: 0.8 }))).toBe(true)
  })

  test('a skim fails both thresholds', () => {
    const skim = { ...yoga, played_ratio: playedRatio(40, 1800), played_secs: 40 }
    expect(matchesMediaCondition(skim, cond({ min_played_ratio: 0.8 }))).toBe(false)
    expect(matchesMediaCondition(skim, cond({ min_played_secs: 600 }))).toBe(false)
  })

  test('all matchers must hold', () => {
    expect(matchesMediaCondition(yoga, cond({ player: ['mpv'], url_host: ['truenakedyoga.com'] }))).toBe(
      false,
    )
  })
})

describe('stripTitles', () => {
  const strip = async (title: string, pattern?: string) =>
    (await stripTitles('user', [title], pattern, inProcessUserRegex)).get(title)

  test('removes the site suffix from the issue example', async () => {
    expect(await strip(yogaTitle, '\\s*—\\s*True Naked Yoga$')).toBe('Yin Yoga for Healthy Hips with Meagan')
  })

  test('removes every match and collapses whitespace', async () => {
    expect(await strip('  a [HD]  b [hd] ', '\\[hd\\]')).toBe('a b')
  })

  test('trims without a pattern', async () => {
    expect(await strip('  Roads ')).toBe('Roads')
  })

  test('answers every title, given twice or not', async () => {
    expect(await stripTitles('user', ['a!', 'b!', 'a!'], '!', inProcessUserRegex)).toEqual(
      new Map([
        ['a!', 'a'],
        ['b!', 'b'],
      ]),
    )
  })

  test('throws when the pattern takes too long', async () => {
    const slow: UserRegexRunner = {
      ...inProcessUserRegex,
      stripMatches: async (_user, _pattern, strings) => ({ failed: 'timeout', strings: [...strings] }),
    }
    await expect(stripTitles('user', ['a'], 'a', slow)).rejects.toThrow('strip_pattern took too long')
  })
})

describe('pickLongestPlay', () => {
  const window = [{ end: new Date('2026-01-10T11:00:00Z'), start: new Date('2026-01-10T10:00:00Z') }]

  test('picks the play with most played seconds', () => {
    const short = mpris({ id: 'short', played_secs: 100 })
    const long = mpris({
      ended_at: '2026-01-10T10:25:00.000Z',
      id: 'long',
      played_secs: 900,
      started_at: '2026-01-10T10:10:00.000Z',
    })
    expect(pickLongestPlay([short, long], window)?.id).toBe('long')
  })

  test('ties go to the earliest start', () => {
    const a = mpris({ id: 'a', started_at: '2026-01-10T10:01:00.000Z' })
    const b = mpris({ id: 'b', started_at: '2026-01-10T10:00:30.000Z' })
    expect(pickLongestPlay([a, b], window)?.id).toBe('b')
  })

  test('ignores plays outside the windows', () => {
    const outside = mpris({ ended_at: '2026-01-10T09:30:00.000Z', started_at: '2026-01-10T09:00:00.000Z' })
    expect(pickLongestPlay([outside], window)).toBeNull()
  })

  test('plays without played_secs score their overlap', () => {
    expect(pickLongestPlay([scrobble()], window)?.id).toBe('s1')
  })
})

describe('validateOutputMediaField', () => {
  const media = cond({ url_host: ['truenakedyoga.com'] })
  const field = { field: 'session_name', strip_pattern: '\\s*—.*$' }

  test('accepts enrich rules with a media condition', () => {
    expect(
      validateOutputMediaField({ conditions: [media], mode: 'enrich', output_media_field: field }),
    ).toBeNull()
  })

  test('accepts rules without output_media_field', () => {
    expect(validateOutputMediaField({ conditions: [media], mode: 'create' })).toBeNull()
  })

  test('rejects create mode', () => {
    expect(validateOutputMediaField({ conditions: [media], output_media_field: field })).toMatch(/enrich/)
  })

  test('rejects rules without a media condition', () => {
    expect(
      validateOutputMediaField({
        conditions: [{ activity_type: 'yoga', kind: 'activity' }],
        mode: 'enrich',
        output_media_field: field,
      }),
    ).toMatch(/media/)
  })

  test('rejects a strip_pattern that does not compile', () => {
    expect(
      validateOutputMediaField({
        conditions: [media],
        mode: 'enrich',
        output_media_field: { field: 'session_name', strip_pattern: '(' },
      }),
    ).toMatch(/strip_pattern/)
  })

  test('mergeRuleUpdate applies partial updates, null clearing the field', () => {
    const existing = { conditions: [media], mode: 'enrich', output_media_field: field }
    expect(mergeRuleUpdate(existing, { mode: 'create' })).toEqual({ ...existing, mode: 'create' })
    expect(mergeRuleUpdate(existing, { output_media_field: null }).output_media_field).toBeNull()
  })

  test('mergeRuleUpdate keeps or clears output_title_field', () => {
    const existing = { conditions: [media], mode: 'enrich', output_title_field: 'session_name' }
    expect(mergeRuleUpdate(existing, { mode: 'create' }).output_title_field).toBe('session_name')
    expect(mergeRuleUpdate(existing, { output_title_field: null }).output_title_field).toBeNull()
  })
})

describe('validateRuleShape', () => {
  const activity = { activity_type: 'other_workout', kind: 'activity' as const, title: 'sex' }

  test('accepts a retype rule with one activity condition', () => {
    expect(
      validateRuleShape({
        conditions: [activity, { kind: 'location', location_name: 'Home' }],
        mode: 'retype',
      }),
    ).toBeNull()
  })

  test('rejects a retype rule without an activity condition', () => {
    expect(
      validateRuleShape({ conditions: [{ kind: 'location', location_name: 'Home' }], mode: 'retype' }),
    ).toMatch(/exactly one "activity" condition/)
  })

  test('rejects a retype rule with two activity conditions', () => {
    expect(validateRuleShape({ conditions: [activity, activity], mode: 'retype' })).toMatch(/exactly one/)
  })

  test('accepts output_title_field in enrich mode without a media condition', () => {
    expect(
      validateRuleShape({ conditions: [activity], mode: 'enrich', output_title_field: 'session_name' }),
    ).toBeNull()
  })

  test.each([
    ['create', undefined],
    ['retype', 'retype'],
  ])('rejects output_title_field in %s mode', (_label, mode) => {
    expect(validateRuleShape({ conditions: [activity], mode, output_title_field: 'session_name' })).toMatch(
      /output_title_field requires mode "enrich"/,
    )
  })

  test('still checks output_media_field', () => {
    expect(
      validateRuleShape({ conditions: [activity], mode: 'retype', output_media_field: { field: 'x' } }),
    ).toMatch(/enrich/)
  })
})
