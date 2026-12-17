import type { MediaKind, MediaKindFilter, MediaPlay } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import {
  autoMediaBucket,
  getMediaSummary,
  type MediaSummaryDeps,
  type MediaSummaryOptions,
  summarizeMediaPlays,
} from './media-summary.ts'

const ALL_KINDS: MediaKindFilter[] = ['music', 'spoken', 'video', 'unsorted']

let seq = 0
const play = (
  started_at: string,
  {
    album = '',
    artist = '',
    kind = 'music',
    title = '',
  }: Partial<Pick<MediaPlay, 'album' | 'artist' | 'title'>> & {
    kind?: MediaKind | null
  } = {},
): MediaPlay => ({
  album,
  artist,
  device: '',
  ended_at: null,
  id: `p${++seq}`,
  kind,
  max_position_secs: null,
  played_ratio: null,
  played_secs: null,
  player: '',
  seek_count: null,
  source: 'lastfm',
  started_at,
  title,
  track_secs: null,
  url: '',
})

const options = (overrides: Partial<MediaSummaryOptions> = {}): MediaSummaryOptions => ({
  end: new Date('2026-10-08T00:00:00Z'),
  kinds: ALL_KINDS,
  limit: 10,
  start: new Date('2026-10-01T00:00:00Z'),
  ...overrides,
})

const summarize = (plays: MediaPlay[], overrides: Partial<MediaSummaryOptions> = {}, tz = 'UTC') =>
  summarizeMediaPlays(plays, options(overrides), tz)

describe('summarizeMediaPlays', () => {
  const mixed = [
    play('2026-10-02T10:00:00Z', { artist: 'Bach', kind: 'music', title: 'Toccata' }),
    play('2026-10-02T11:00:00Z', { artist: 'Bach', kind: 'music', title: 'Fugue' }),
    play('2026-10-03T10:00:00Z', { artist: 'Radiolab', kind: 'spoken', title: 'Colors' }),
    play('2026-10-04T10:00:00Z', { kind: 'video', title: 'Yin Yoga' }),
    play('2026-10-05T10:00:00Z', { kind: null, title: 'Some clip' }),
  ]

  test('narrows the counts by kinds, but not kind_counts', () => {
    const summary = summarize(mixed, { kinds: ['music', 'unsorted'] })

    expect(summary.total_plays).toBe(3)
    expect(summary.kind_counts).toEqual({ music: 2, spoken: 1, unsorted: 1, video: 1 })
    expect(summary.tracks).toBe(3)
  })

  test('counts every kind by default', () => {
    expect(summarize(mixed).total_plays).toBe(5)
  })

  test('narrows everything, kind_counts included, by artist folded', () => {
    const summary = summarize(
      [...mixed, play('2026-10-06T10:00:00Z', { artist: 'BACH ', kind: 'spoken', title: 'Talk' })],
      { artist: 'bach', kinds: ['music'] },
    )

    expect(summary.total_plays).toBe(2)
    expect(summary.kind_counts).toEqual({ music: 2, spoken: 1, unsorted: 0, video: 0 })
  })

  test('an artist that folds to nothing matches nothing', () => {
    const summary = summarize(mixed, { artist: '\u0301' })

    expect(summary.total_plays).toBe(0)
    expect(summary.kind_counts).toEqual({ music: 0, spoken: 0, unsorted: 0, video: 0 })
    expect(summary.top_artists).toEqual([])
    expect(summary.previous_total_plays).toBe(0)
  })

  test('counts the window of equal length before start, by start time', () => {
    const summary = summarize(
      [
        play('2026-09-23T23:59:59Z'),
        play('2026-09-24T00:00:00Z', { kind: 'music' }),
        play('2026-09-30T23:00:00Z', { kind: 'video' }),
        play('2026-10-01T00:00:00Z'),
      ],
      { kinds: ['music'] },
    )

    expect(summary.previous_total_plays).toBe(1)
    expect(summary.total_plays).toBe(1)
  })

  test('a play counts in the window its start is in, not one it only overlaps', () => {
    const overlapping = { ...play('2026-09-30T23:30:00Z'), ended_at: '2026-10-01T00:30:00Z' }
    const summary = summarize([overlapping])

    expect(summary.total_plays).toBe(0)
    expect(summary.previous_total_plays).toBe(1)
    expect(summary.first_played).toBeNull()
  })

  test('counts distinct artists, albums and tracks, skipping blank names', () => {
    const summary = summarize([
      play('2026-10-02T10:00:00Z', { album: 'Organ Works', artist: 'Bach', title: 'Toccata' }),
      play('2026-10-02T11:00:00Z', { album: 'organ works', artist: 'bach', title: 'toccata' }),
      play('2026-10-02T12:00:00Z', { album: 'Organ Works', artist: 'Buxtehude', title: 'Toccata' }),
      play('2026-10-02T13:00:00Z', { album: ' ', artist: ' ', title: ' ' }),
    ])

    expect(summary).toMatchObject({ albums: 2, artists: 2, total_plays: 4, tracks: 2 })
  })

  test('first and last played are the earliest and latest counted starts', () => {
    const summary = summarize(mixed)

    expect(summary.first_played).toBe('2026-10-02T10:00:00.000Z')
    expect(summary.last_played).toBe('2026-10-05T10:00:00.000Z')
  })

  test('counts local dates in the time zone, across a local midnight', () => {
    const plays = [play('2026-10-02T21:30:00Z'), play('2026-10-02T22:30:00Z')]

    expect(summarize(plays, {}, 'UTC').days_with_plays).toBe(1)
    expect(summarize(plays, {}, 'Europe/Stockholm').days_with_plays).toBe(2)
  })

  test('day buckets run from the first play to the last, gaps as zero, in local dates', () => {
    const summary = summarize(
      [play('2026-10-02T10:00:00Z'), play('2026-10-02T22:30:00Z'), play('2026-10-05T10:00:00Z')],
      { bucket: 'day' },
      'Europe/Stockholm',
    )

    expect(summary.bucket).toBe('day')
    expect(summary.buckets).toEqual([
      { plays: 1, start: '2026-10-02' },
      { plays: 1, start: '2026-10-03' },
      { plays: 0, start: '2026-10-04' },
      { plays: 1, start: '2026-10-05' },
    ])
  })

  test('week buckets start on Mondays', () => {
    const summary = summarize(
      [play('2026-10-01T10:00:00Z'), play('2026-10-04T10:00:00Z'), play('2026-10-20T10:00:00Z')],
      { bucket: 'week', end: new Date('2026-11-01T00:00:00Z') },
    )

    expect(summary.buckets).toEqual([
      { plays: 2, start: '2026-09-28' },
      { plays: 0, start: '2026-10-05' },
      { plays: 0, start: '2026-10-12' },
      { plays: 1, start: '2026-10-19' },
    ])
  })

  test('month buckets', () => {
    const summary = summarize([play('2026-01-31T10:00:00Z'), play('2026-04-01T10:00:00Z')], {
      bucket: 'month',
      end: new Date('2027-01-01T00:00:00Z'),
      start: new Date('2026-01-01T00:00:00Z'),
    })

    expect(summary.buckets).toEqual([
      { plays: 1, start: '2026-01-01' },
      { plays: 0, start: '2026-02-01' },
      { plays: 0, start: '2026-03-01' },
      { plays: 1, start: '2026-04-01' },
    ])
  })

  test('year buckets', () => {
    const summary = summarize([play('2020-06-01T10:00:00Z'), play('2022-06-01T10:00:00Z')], {
      bucket: 'year',
      end: new Date('2027-01-01T00:00:00Z'),
      start: new Date('2010-01-01T00:00:00Z'),
    })

    expect(summary.buckets).toEqual([
      { plays: 1, start: '2020-01-01' },
      { plays: 0, start: '2021-01-01' },
      { plays: 1, start: '2022-01-01' },
    ])
  })

  test('no plays, no buckets', () => {
    expect(summarize([]).buckets).toEqual([])
  })

  test('without plays the bucket is chosen from the window', () => {
    expect(summarize([]).bucket).toBe('day')
    expect(
      summarize([], { end: new Date('2027-01-01T00:00:00Z'), start: new Date('2026-01-01T00:00:00Z') })
        .bucket,
    ).toBe('month')
  })

  test('the bucket is chosen from the days of the first and last play counted', () => {
    const allTime = { end: new Date('2026-12-18T00:00:00Z'), start: new Date('1970-01-01T00:00:00Z') }
    const withinMonth = [play('2026-03-01T10:00:00Z'), play('2026-03-31T23:00:00Z')]
    const withinYear = [play('2026-01-05T10:00:00Z'), play('2026-11-20T10:00:00Z')]
    const acrossYears = [play('2019-01-05T10:00:00Z'), play('2026-11-20T10:00:00Z')]

    expect(summarize(withinMonth, allTime).bucket).toBe('day')
    expect(summarize([play('2026-03-01T10:00:00Z'), play('2026-05-01T10:00:00Z')], allTime).bucket).toBe(
      'week',
    )
    expect(summarize(withinYear, allTime).bucket).toBe('month')
    expect(summarize(withinYear, allTime).buckets).toHaveLength(11)
    expect(summarize(acrossYears, allTime).bucket).toBe('year')
  })

  test('only plays counted choose the bucket, and an explicit bucket wins', () => {
    const allTime = { end: new Date('2026-12-18T00:00:00Z'), start: new Date('1970-01-01T00:00:00Z') }
    const plays = [
      play('2026-03-01T10:00:00Z', { kind: 'music' }),
      play('2026-03-05T10:00:00Z', { kind: 'music' }),
      play('2020-03-05T10:00:00Z', { kind: 'spoken' }),
    ]

    expect(summarize(plays, { ...allTime, kinds: ['music'] }).bucket).toBe('day')
    expect(summarize(plays, { ...allTime, bucket: 'year', kinds: ['music'] }).bucket).toBe('year')
  })

  test('the days of the plays are counted in the time zone', () => {
    const allTime = { end: new Date('2026-12-18T00:00:00Z'), start: new Date('1970-01-01T00:00:00Z') }
    const plays = [play('2026-03-01T00:30:00Z'), play('2026-03-31T22:30:00Z')]

    expect(summarize(plays, allTime, 'UTC').bucket).toBe('day')
    expect(summarize(plays, allTime, 'Europe/Stockholm').bucket).toBe('week')
  })

  test('groups Bjork and Björk, shown under the spelling with most plays', () => {
    const summary = summarize([
      play('2026-10-02T10:00:00Z', { album: 'Debut', artist: 'Björk', title: 'Human Behaviour' }),
      play('2026-10-02T11:00:00Z', { album: 'Debut', artist: 'Björk', title: 'Venus as a Boy' }),
      play('2026-10-02T12:00:00Z', { album: 'debut', artist: 'Bjork', title: 'human behaviour' }),
    ])

    expect(summary.top_artists).toEqual([
      { artist: 'Björk', kind: 'music', last_played: '2026-10-02T12:00:00.000Z', plays: 3, tracks: 2 },
    ])
    expect(summary.top_albums).toEqual([
      { album: 'Debut', artist: 'Björk', last_played: '2026-10-02T12:00:00.000Z', plays: 3, tracks: 2 },
    ])
    expect(summary.top_tracks).toEqual([
      { artist: 'Björk', last_played: '2026-10-02T12:00:00.000Z', plays: 2, title: 'human behaviour' },
      { artist: 'Björk', last_played: '2026-10-02T11:00:00.000Z', plays: 1, title: 'Venus as a Boy' },
    ])
  })

  test('a tie between spellings goes to the most recent', () => {
    const summary = summarize([
      play('2026-10-02T10:00:00Z', { artist: 'Björk' }),
      play('2026-10-02T11:00:00Z', { artist: 'Bjork' }),
    ])

    expect(summary.top_artists.map((a) => a.artist)).toEqual(['Bjork'])
  })

  test('orders by plays, then last played, then name', () => {
    const summary = summarize([
      play('2026-10-02T10:00:00Z', { artist: 'C' }),
      play('2026-10-02T10:00:00Z', { artist: 'B' }),
      play('2026-10-03T10:00:00Z', { artist: 'A' }),
      play('2026-10-04T10:00:00Z', { artist: 'D' }),
      play('2026-10-04T11:00:00Z', { artist: 'D' }),
    ])

    expect(summary.top_artists.map((a) => a.artist)).toEqual(['D', 'A', 'B', 'C'])
  })

  test('blank names stay out of their lists; a blank artist is allowed on album and track rows', () => {
    const summary = summarize([
      play('2026-10-02T10:00:00Z', { album: 'Mixtape', artist: '', title: 'Jingle' }),
      play('2026-10-02T11:00:00Z', { album: '', artist: 'Satie', title: '' }),
    ])

    expect(summary.top_artists.map((a) => a.artist)).toEqual(['Satie'])
    expect(summary.top_albums).toEqual([
      { album: 'Mixtape', artist: '', last_played: '2026-10-02T10:00:00.000Z', plays: 1, tracks: 1 },
    ])
    expect(summary.top_tracks).toEqual([
      { artist: '', last_played: '2026-10-02T10:00:00.000Z', plays: 1, title: 'Jingle' },
    ])
  })

  test('limit cuts each list after ordering', () => {
    const plays = ['A', 'B', 'B', 'C', 'C', 'C'].map((artist, i) =>
      play(`2026-10-02T1${i}:00:00Z`, { album: artist, artist, title: artist }),
    )
    const summary = summarize(plays, { limit: 2 })

    expect(summary.top_artists.map((a) => a.artist)).toEqual(['C', 'B'])
    expect(summary.top_albums).toHaveLength(2)
    expect(summary.top_tracks).toHaveLength(2)
    expect(summary.artists).toBe(3)
  })

  test("an artist's kind is the kind of most of their plays in the window", () => {
    const summary = summarize(
      [
        play('2026-10-02T10:00:00Z', { artist: 'Satie', kind: null }),
        play('2026-10-02T11:00:00Z', { artist: 'Satie', kind: null }),
        play('2026-10-02T12:00:00Z', { artist: 'Satie', kind: 'music' }),
      ],
      { kinds: ['music'] },
    )

    expect(summary.top_artists).toMatchObject([{ artist: 'Satie', kind: null, plays: 1 }])
  })
})

describe('autoMediaBucket', () => {
  const start = new Date('2026-01-01T00:00:00Z')
  const after = (days: number) => new Date(start.getTime() + days * 86_400_000)

  test.each([
    [31, 'day'],
    [32, 'week'],
    [183, 'week'],
    [184, 'month'],
  ])('%i days is %s', (days, bucket) => {
    expect(autoMediaBucket(start, after(days), 'UTC')).toBe(bucket)
  })

  test('up to five calendar years is month, beyond is year', () => {
    expect(autoMediaBucket(start, new Date('2031-01-01T00:00:00Z'), 'UTC')).toBe('month')
    expect(autoMediaBucket(start, new Date('2031-01-02T00:00:00Z'), 'UTC')).toBe('year')
  })

  test('31 local days across a DST change are still days', () => {
    const local = new Date('2026-10-10T00:00:00+02:00')
    expect(autoMediaBucket(local, new Date('2026-11-10T00:00:00+01:00'), 'Europe/Stockholm')).toBe('day')
  })
})

describe('getMediaSummary', () => {
  const deps = (plays: MediaPlay[], kinds = new Map<string, MediaKind>()): MediaSummaryDeps => ({
    getArtistKinds: vi.fn().mockResolvedValue(kinds),
    getMediaPlays: vi.fn().mockResolvedValue(plays),
    getTimezone: vi.fn().mockResolvedValue('UTC'),
  })

  test('reads the window and the one before it in one read', async () => {
    const d = deps([])
    await getMediaSummary('u', options(), d)

    expect(d.getMediaPlays).toHaveBeenCalledTimes(1)
    expect(d.getMediaPlays).toHaveBeenCalledWith('u', {
      end: new Date('2026-10-08T00:00:00Z'),
      start: new Date('2026-09-24T00:00:00Z'),
    })
  })

  test('reads from 1970 when the window before would start earlier', async () => {
    const d = deps([])
    await getMediaSummary('u', options({ start: new Date('1990-01-01T00:00:00Z') }), d)

    expect(d.getMediaPlays).toHaveBeenCalledWith('u', {
      end: new Date('2026-10-08T00:00:00Z'),
      start: new Date(0),
    })
  })

  test("applies the user's artist kinds to the plays", async () => {
    const plays = [{ ...play('2026-10-02T10:00:00Z', { artist: 'Radiolab', kind: 'music' }) }]
    const summary = await getMediaSummary(
      'u',
      options({ kinds: ['spoken'] }),
      deps(plays, new Map([['radiolab', 'spoken']])),
    )

    expect(summary.total_plays).toBe(1)
    expect(summary.top_artists[0]?.kind).toBe('spoken')
  })
})
