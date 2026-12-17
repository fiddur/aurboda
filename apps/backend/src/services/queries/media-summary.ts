import {
  type MediaKind,
  type MediaKindCounts,
  type MediaKindFilter,
  mediaArtistKey,
  type MediaPlay,
  type MediaSummary,
  type MediaSummaryBucket,
  type MediaSummaryQuery,
  parseMediaKindsParam,
  searchFold,
} from '@aurboda/api-spec'

import { getMediaPlays } from '../../db/index.ts'
import { dayKey, dayStartInTz, shiftDayKey } from '../day-keys.ts'
import { loadArtistKinds } from '../media-artist-kinds.ts'
import { remembered, withEffectiveKinds } from '../media-plays.ts'
import { getUserTimezone } from '../settings.ts'

export interface MediaSummaryOptions {
  start: Date
  end: Date
  kinds: readonly MediaKindFilter[]
  artist?: string
  bucket?: MediaSummaryBucket
  limit: number
}

export interface MediaSummaryDeps {
  getArtistKinds: (user: string) => Promise<ReadonlyMap<string, MediaKind>>
  getMediaPlays: typeof getMediaPlays
  getTimezone: (user: string) => Promise<string>
}

const KIND_ORDER: readonly MediaKindFilter[] = ['music', 'spoken', 'video', 'unsorted']

export const mediaSummaryOptionsFromQuery = (query: MediaSummaryQuery): MediaSummaryOptions => ({
  artist: query.artist,
  bucket: query.bucket,
  end: new Date(query.end),
  kinds: parseMediaKindsParam(query.kinds) ?? KIND_ORDER,
  limit: query.limit,
  start: new Date(query.start),
})

/** Calendar lengths in the user's zone, so a window of 31 local days across a DST change is still 31 days. */
export const autoMediaBucket = (start: Date, end: Date, tz: string): MediaSummaryBucket => {
  const from = Temporal.Instant.fromEpochMilliseconds(start.getTime()).toZonedDateTimeISO(tz)
  const within = (duration: Temporal.DurationLike) => end.getTime() <= from.add(duration).epochMilliseconds
  if (within({ days: 31 })) return 'day'
  if (within({ days: 183 })) return 'week'
  if (within({ years: 5 })) return 'month'
  return 'year'
}

/** The bucket for the days from the first play's to the last play's, so a long window with few plays still gets bars. */
export const playedDaysBucket = (first: number, last: number, tz: string): MediaSummaryBucket =>
  autoMediaBucket(
    dayStartInTz(dayKey(new Date(first), tz), tz),
    dayStartInTz(shiftDayKey(dayKey(new Date(last), tz), 1), tz),
    tz,
  )

const bucketStartOf = (day: string, bucket: MediaSummaryBucket): string => {
  switch (bucket) {
    case 'day':
      return day
    case 'week': {
      const date = Temporal.PlainDate.from(day)
      return date.subtract({ days: date.dayOfWeek - 1 }).toString()
    }
    case 'month':
      return `${day.slice(0, 7)}-01`
    case 'year':
      return `${day.slice(0, 4)}-01-01`
  }
}

const BUCKET_STEP: Record<MediaSummaryBucket, Temporal.DurationLike> = {
  day: { days: 1 },
  month: { months: 1 },
  week: { weeks: 1 },
  year: { years: 1 },
}

const nextBucket = (start: string, bucket: MediaSummaryBucket): string =>
  Temporal.PlainDate.from(start).add(BUCKET_STEP[bucket]).toString()

const filledBuckets = (counts: Map<string, number>, bucket: MediaSummaryBucket) => {
  const keys = [...counts.keys()].sort()
  const first = keys[0]
  const last = keys.at(-1)
  if (first === undefined || last === undefined) return []
  const buckets = []
  for (let start = first; start <= last; start = nextBucket(start, bucket)) {
    buckets.push({ plays: counts.get(start) ?? 0, start })
  }
  return buckets
}

interface Seen {
  plays: number
  last: number
}

interface Group extends Seen {
  artistKey: string
  spellings: Map<string, Seen>
  titles: Set<string>
}

const see = (seen: Seen, at: number) => {
  seen.plays += 1
  seen.last = Math.max(seen.last, at)
}

const addToGroup = (
  groups: Map<string, Group>,
  key: string,
  artistKey: string,
  spelling: string,
  title: string,
  at: number,
) => {
  const group = groups.getOrInsertComputed(key, () => ({
    artistKey,
    last: Number.NEGATIVE_INFINITY,
    plays: 0,
    spellings: new Map(),
    titles: new Set(),
  }))
  see(group, at)
  see(
    group.spellings.getOrInsertComputed(spelling, () => ({ last: Number.NEGATIVE_INFINITY, plays: 0 })),
    at,
  )
  if (title !== '') group.titles.add(title)
}

/** The spelling with the most plays; ties go to the most recent, then the first by name. */
const shownSpelling = (spellings: Map<string, Seen>): string =>
  [...spellings].sort(
    ([a, x], [b, y]) => y.plays - x.plays || y.last - x.last || a.localeCompare(b),
  )[0]?.[0] ?? ''

const byRank =
  <T extends { plays: number; last_played: string }>(name: (row: T) => string, artist: (row: T) => string) =>
  (a: T, b: T) =>
    b.plays - a.plays ||
    b.last_played.localeCompare(a.last_played) ||
    name(a).localeCompare(name(b)) ||
    artist(a).localeCompare(artist(b))

const iso = (ms: number) => new Date(ms).toISOString()

const majorityKind = (counts: Map<MediaKindFilter, number> | undefined): MediaKind | null => {
  if (!counts) return null
  const [kind] = [...KIND_ORDER].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))
  return kind === undefined || kind === 'unsorted' ? null : kind
}

interface TimedPlay {
  at: number
  artist: string
  artistKey: string
  kind: MediaKindFilter
  play: MediaPlay
}

const timedPlay = (play: MediaPlay, artistKey: (artist: string) => string): TimedPlay => {
  const artist = play.artist.trim()
  return {
    artist,
    artistKey: artistKey(artist),
    at: Date.parse(play.started_at),
    kind: play.kind ?? 'unsorted',
    play,
  }
}

const countKinds = (plays: TimedPlay[]) => {
  const kindCounts: MediaKindCounts = { music: 0, spoken: 0, unsorted: 0, video: 0 }
  const byArtist = new Map<string, Map<MediaKindFilter, number>>()
  for (const { artistKey, kind } of plays) {
    kindCounts[kind] += 1
    if (artistKey === '') continue
    const counts = byArtist.getOrInsertComputed(artistKey, () => new Map())
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return { byArtist, kindCounts }
}

const groupPlays = (plays: TimedPlay[]) => {
  const artists = new Map<string, Group>()
  const albums = new Map<string, Group>()
  const tracks = new Map<string, Group>()
  const fold = remembered(searchFold)
  for (const { artist, artistKey, at, play } of plays) {
    const title = play.title.trim()
    const titleKey = fold(title)
    const album = play.album.trim()
    if (artistKey !== '') addToGroup(artists, artistKey, artistKey, artist, titleKey, at)
    if (album !== '') {
      addToGroup(albums, JSON.stringify([artistKey, fold(album)]), artistKey, album, titleKey, at)
    }
    if (title !== '') {
      addToGroup(tracks, JSON.stringify([artistKey, titleKey]), artistKey, title, titleKey, at)
    }
  }
  return { albums, artists, tracks }
}

const countBuckets = (plays: TimedPlay[], bucket: MediaSummaryBucket, tz: string) => {
  const days = new Set<string>()
  const counts = new Map<string, number>()
  for (const { at } of plays) {
    const day = dayKey(new Date(at), tz)
    days.add(day)
    const start = bucketStartOf(day, bucket)
    counts.set(start, (counts.get(start) ?? 0) + 1)
  }
  return { buckets: filledBuckets(counts, bucket), days: days.size }
}

const topLists = (
  { albums, artists, tracks }: ReturnType<typeof groupPlays>,
  kindsByArtist: Map<string, Map<MediaKindFilter, number>>,
  limit: number,
) => {
  const artistName = (key: string) => {
    const group = artists.get(key)
    return group ? shownSpelling(group.spellings) : ''
  }
  return {
    top_albums: [...albums.values()]
      .map((group) => ({
        album: shownSpelling(group.spellings),
        artist: artistName(group.artistKey),
        last_played: iso(group.last),
        plays: group.plays,
        tracks: group.titles.size,
      }))
      .sort(
        byRank(
          (row) => row.album,
          (row) => row.artist,
        ),
      )
      .slice(0, limit),
    top_artists: [...artists]
      .map(([key, group]) => ({
        artist: shownSpelling(group.spellings),
        kind: majorityKind(kindsByArtist.get(key)),
        last_played: iso(group.last),
        plays: group.plays,
        tracks: group.titles.size,
      }))
      .sort(
        byRank(
          (row) => row.artist,
          (row) => row.artist,
        ),
      )
      .slice(0, limit),
    top_tracks: [...tracks.values()]
      .map((group) => ({
        artist: artistName(group.artistKey),
        last_played: iso(group.last),
        plays: group.plays,
        title: shownSpelling(group.spellings),
      }))
      .sort(
        byRank(
          (row) => row.title,
          (row) => row.artist,
        ),
      )
      .slice(0, limit),
  }
}

/**
 * Summarizes plays (their kinds already effective) read for the window and the window of equal length
 * before it. A play belongs to the window its start is in.
 */
export const summarizeMediaPlays = (
  plays: MediaPlay[],
  options: MediaSummaryOptions,
  tz: string,
): MediaSummary => {
  const startMs = options.start.getTime()
  const endMs = options.end.getTime()
  const previousStartMs = Math.max(0, 2 * startMs - endMs)
  const artistFilter = options.artist === undefined ? undefined : mediaArtistKey(options.artist)
  const kinds = new Set(options.kinds)

  const artistKey = remembered(mediaArtistKey)
  const timed = plays
    .map((play) => timedPlay(play, artistKey))
    .filter(
      (p) =>
        !Number.isNaN(p.at) &&
        (artistFilter === undefined || (artistFilter !== '' && p.artistKey === artistFilter)),
    )
  const current = timed.filter((p) => p.at >= startMs && p.at < endMs)
  const previous = timed.filter((p) => p.at >= previousStartMs && p.at < startMs && kinds.has(p.kind))
  const counted = current.filter((p) => kinds.has(p.kind))
  const { byArtist, kindCounts } = countKinds(current)
  const groups = groupPlays(counted)
  const first = counted.reduce((min, p) => Math.min(min, p.at), Number.POSITIVE_INFINITY)
  const last = counted.reduce((max, p) => Math.max(max, p.at), Number.NEGATIVE_INFINITY)
  const bucket =
    options.bucket ??
    (counted.length > 0 ? playedDaysBucket(first, last, tz) : autoMediaBucket(options.start, options.end, tz))
  const { buckets, days } = countBuckets(counted, bucket, tz)

  return {
    albums: groups.albums.size,
    artists: groups.artists.size,
    bucket,
    buckets,
    days_with_plays: days,
    first_played: counted.length > 0 ? iso(first) : null,
    kind_counts: kindCounts,
    last_played: counted.length > 0 ? iso(last) : null,
    previous_total_plays: previous.length,
    ...topLists(groups, byArtist, options.limit),
    total_plays: counted.length,
    tracks: groups.tracks.size,
  }
}

/** One read covers the window and the window of equal length before it (from 1970 at the earliest). */
export const getMediaSummary = async (
  user: string,
  options: MediaSummaryOptions,
  deps: MediaSummaryDeps = {
    getArtistKinds: (u) => loadArtistKinds(u),
    getMediaPlays,
    getTimezone: getUserTimezone,
  },
): Promise<MediaSummary> => {
  const readStart = new Date(Math.max(0, 2 * options.start.getTime() - options.end.getTime()))
  const [plays, kinds, tz] = await Promise.all([
    deps.getMediaPlays(user, { end: options.end, start: readStart }),
    deps.getArtistKinds(user),
    deps.getTimezone(user),
  ])
  return summarizeMediaPlays(withEffectiveKinds(plays, kinds), options, tz)
}
