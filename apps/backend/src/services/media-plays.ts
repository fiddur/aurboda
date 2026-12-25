import {
  type Condition,
  type MediaCondition,
  type MediaKind,
  type MediaPlay,
  type MediaPlayInput,
  mediaArtistKey,
  type OutputMediaField,
} from '@aurboda/api-spec'

import { userRegex, type UserRegexRunner } from './user-regex.ts'

const LASTFM_DUPLICATE_WINDOW_MS = 5 * 60 * 1000
const POINT_PLAY_MS = 60 * 1000

export interface PlayRange {
  start: Date
  end: Date
}

export const playedRatio = (playedSecs: number | null, trackSecs: number | null): number | null =>
  playedSecs != null && trackSecs != null && trackSecs > 0 ? playedSecs / trackSecs : null

/** The kind of a play whose artist has none set: Last.fm plays and MPRIS plays with an artist and an album are music. */
export const deriveMediaKind = (play: Pick<MediaPlay, 'album' | 'artist' | 'source'>): MediaKind | null =>
  play.source === 'lastfm' || (play.artist.trim() !== '' && play.album.trim() !== '') ? 'music' : null

/** The kind set for the play's artist (keyed by `mediaArtistKey`), else the derived one. */
export const effectiveMediaKind = (
  play: Pick<MediaPlay, 'album' | 'artist' | 'source'>,
  kindsByArtistKey: ReadonlyMap<string, MediaKind>,
  artistKey: (artist: string) => string = mediaArtistKey,
): MediaKind | null => {
  const key = artistKey(play.artist)
  return (key !== '' ? kindsByArtistKey.get(key) : undefined) ?? deriveMediaKind(play)
}

/** `fn` answering a string it has seen from memory: folding a name costs more than looking it up. */
export const remembered = (fn: (text: string) => string): ((text: string) => string) => {
  const seen = new Map<string, string>()
  return (text) => seen.getOrInsertComputed(text, fn)
}

export const withEffectiveKinds = (
  plays: MediaPlay[],
  kindsByArtistKey: ReadonlyMap<string, MediaKind>,
): MediaPlay[] => {
  const artistKey = remembered(mediaArtistKey)
  return plays.map((play) => ({ ...play, kind: effectiveMediaKind(play, kindsByArtistKey, artistKey) }))
}

export interface MediaPlaysSelection {
  artist?: string
  limit?: number
  order?: 'asc' | 'desc'
}

/**
 * `plays` (sorted by started_at) narrowed to one artist, matched by `mediaArtistKey` (a name that folds to
 * nothing matches nothing), in the order asked for and cut to `limit`.
 */
export const selectMediaPlays = (
  plays: MediaPlay[],
  { artist, limit, order = 'asc' }: MediaPlaysSelection = {},
): MediaPlay[] => {
  let selected = plays
  if (artist !== undefined) {
    const key = mediaArtistKey(artist)
    const artistKey = remembered(mediaArtistKey)
    selected = key === '' ? [] : selected.filter((play) => artistKey(play.artist) === key)
  }
  if (order === 'desc') selected = selected.toReversed()
  return limit === undefined ? selected : selected.slice(0, limit)
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown): number | null => (typeof value === 'number' ? value : null)

export const mprisRecordToPlay = (externalId: string, data: Record<string, unknown>): MediaPlay => {
  const played_secs = num(data.played_secs)
  const track_secs = num(data.track_secs)
  const album = str(data.album)
  const artist = str(data.artist)
  return {
    album,
    artist,
    device: str(data.device),
    ended_at: typeof data.ended_at === 'string' ? data.ended_at : null,
    id: externalId,
    kind: deriveMediaKind({ album, artist, source: 'mpris' }),
    max_position_secs: num(data.max_position_secs),
    played_ratio: playedRatio(played_secs, track_secs),
    played_secs,
    player: str(data.player),
    seek_count: num(data.seek_count),
    source: 'mpris',
    started_at: str(data.started_at),
    title: str(data.title),
    track_secs,
    url: str(data.url),
  }
}

export const scrobbleRecordToPlay = (
  externalId: string,
  recordedAt: Date,
  data: Record<string, unknown>,
): MediaPlay => ({
  album: str(data.album),
  artist: str(data.artist),
  device: '',
  ended_at: null,
  id: externalId,
  kind: deriveMediaKind({ album: '', artist: '', source: 'lastfm' }),
  max_position_secs: null,
  played_ratio: null,
  played_secs: null,
  player: '',
  seek_count: null,
  source: 'lastfm',
  started_at: recordedAt.toISOString(),
  title: str(data.track),
  track_secs: null,
  url: '',
})

export const playInputToRecordData = (
  play: MediaPlayInput,
  deviceName: string | undefined,
): Record<string, unknown> => ({
  album: play.album,
  artist: play.artist,
  device: play.device,
  device_name: deviceName ?? '',
  ended_at: play.ended_at,
  max_position_secs: play.max_position_secs,
  played_secs: play.played_secs,
  player: play.player,
  seek_count: play.seek_count,
  started_at: play.started_at,
  title: play.title,
  track_secs: play.track_secs,
  url: play.url,
})

const norm = (s: string) => s.trim().toLowerCase()

const trackKey = (play: MediaPlay): string => JSON.stringify([norm(play.title), norm(play.artist)])

const byStartedAt = (a: MediaPlay, b: MediaPlay) =>
  Date.parse(a.started_at) - Date.parse(b.started_at) || a.id.localeCompare(b.id)

/** MPRIS plays win over Last.fm scrobbles of the same track within five minutes. */
export const dedupeAgainstLastfm = (mpris: MediaPlay[], lastfm: MediaPlay[]): MediaPlay[] => {
  const startsByTrack = new Map<string, number[]>()
  for (const m of mpris) {
    if (norm(m.artist) === '') continue
    const key = trackKey(m)
    startsByTrack.getOrInsert(key, []).push(Date.parse(m.started_at))
  }
  const kept = lastfm.filter((s) => {
    const scrobbledAt = Date.parse(s.started_at)
    const starts = startsByTrack.get(trackKey(s)) ?? []
    return !starts.some((start) => Math.abs(scrobbledAt - start) <= LASTFM_DUPLICATE_WINDOW_MS)
  })
  return [...mpris, ...kept].sort(byStartedAt)
}

export const playRange = (play: MediaPlay): PlayRange => {
  const start = new Date(play.started_at)
  const end = play.ended_at ? new Date(play.ended_at) : new Date(start.getTime() + POINT_PLAY_MS)
  return { end, start }
}

/** MPRIS plays overlapping the window and scrobbles starting in it, an MPRIS play hiding its duplicate scrobble. */
export const playsInWindow = (mpris: MediaPlay[], lastfm: MediaPlay[], window: PlayRange): MediaPlay[] =>
  dedupeAgainstLastfm(mpris, lastfm).filter((play) => {
    const range = playRange(play)
    if (play.source === 'lastfm') return range.start >= window.start && range.start < window.end
    return range.start < window.end && range.end > window.start
  })

const FIRST_NEWEST_SPAN_MS = 30 * 24 * 60 * 60 * 1000

/**
 * What `selectMediaPlays(await read(window), { artist, limit, order: 'desc' })` gives, read backwards from
 * the window's end in spans that double, until `limit` of the plays read start inside the spans: every
 * play not yet read starts before them. A read of a span answers as a read of the whole window does for
 * the plays starting in it, since a duplicate scrobble lies within minutes of the play that hides it.
 */
export const newestMediaPlays = async (
  read: (window: PlayRange) => Promise<MediaPlay[]>,
  window: PlayRange,
  { artist, limit }: { artist?: string; limit: number },
): Promise<MediaPlay[]> => {
  if (artist !== undefined && mediaArtistKey(artist) === '') return []
  const seen = new Map<string, MediaPlay>()
  let from = window.end.getTime()
  let span = FIRST_NEWEST_SPAN_MS
  while (from > window.start.getTime()) {
    const to = from
    from = Math.max(window.start.getTime(), to - span)
    span *= 2
    for (const play of selectMediaPlays(await read({ end: new Date(to), start: new Date(from) }), {
      artist,
    })) {
      seen.set(JSON.stringify([play.source, play.id]), play)
    }
    const startedInside = [...seen.values()].filter((play) => Date.parse(play.started_at) >= from).length
    if (startedInside >= limit) break
  }
  return selectMediaPlays([...seen.values()].sort(byStartedAt), { limit, order: 'desc' })
}

const hostMatches = (url: string, hosts: string[]): boolean => {
  let hostname: string
  try {
    hostname = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  if (!hostname) return false
  return hosts.some((h) => {
    const host = norm(h)
    return host !== '' && (hostname === host || hostname.endsWith(`.${host}`))
  })
}

const textMatches = (value: string, pattern: string, mode: 'exact' | 'contains'): boolean =>
  mode === 'exact' ? norm(value) === norm(pattern) : norm(value).includes(norm(pattern))

const mediaMatchers: Array<(play: MediaPlay, c: MediaCondition) => boolean> = [
  (play, c) => !c.url_host?.length || hostMatches(play.url, c.url_host),
  (play, c) => !c.title || textMatches(play.title, c.title, c.match_mode ?? 'contains'),
  (play, c) =>
    !c.artist?.length || c.artist.some((a) => textMatches(play.artist, a, c.match_mode ?? 'contains')),
  (play, c) => !c.player?.length || c.player.some((p) => norm(p) === norm(play.player)),
  (play, c) =>
    c.min_played_secs == null || (play.played_secs != null && play.played_secs >= c.min_played_secs),
  (play, c) =>
    c.min_played_ratio == null || play.played_ratio == null || play.played_ratio >= c.min_played_ratio,
]

export const matchesMediaCondition = (play: MediaPlay, condition: MediaCondition): boolean =>
  mediaMatchers.every((matches) => matches(play, condition))

export const mediaConditionsOf = (conditions: Condition[]): MediaCondition[] =>
  conditions.filter((c): c is MediaCondition => c.kind === 'media')

const collapseWhitespace = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim()

/** Each title with every match of the pattern removed and its whitespace collapsed; throws when the pattern fails. */
export const stripTitles = async (
  user: string,
  titles: readonly string[],
  stripPattern: string | undefined,
  runner: UserRegexRunner = userRegex,
): Promise<Map<string, string>> => {
  const distinct = [...new Set(titles)]
  if (!stripPattern) return new Map(distinct.map((title) => [title, collapseWhitespace(title)]))
  const { failed, strings } = await runner.stripMatches(
    user,
    { flags: 'giu', source: stripPattern },
    distinct,
  )
  if (failed) {
    throw new Error(
      failed === 'timeout' ? 'strip_pattern took too long on the play titles' : 'Invalid strip_pattern',
    )
  }
  return new Map(distinct.map((title, i) => [title, collapseWhitespace(strings[i])]))
}

const overlapMs = (a: PlayRange, b: PlayRange): number =>
  Math.max(0, Math.min(a.end.getTime(), b.end.getTime()) - Math.max(a.start.getTime(), b.start.getTime()))

/**
 * Among plays overlapping any window, the one with the most played seconds (plays without
 * played_secs count their overlap with the windows); ties go to the earliest start.
 */
export const pickLongestPlay = (plays: MediaPlay[], windows: PlayRange[]): MediaPlay | null => {
  let best: { play: MediaPlay; score: number } | null = null
  for (const play of plays) {
    const range = playRange(play)
    const overlap = windows.reduce((sum, w) => sum + overlapMs(range, w), 0)
    if (overlap <= 0) continue
    const score = play.played_secs ?? overlap / 1000
    if (
      !best ||
      score > best.score ||
      (score === best.score && Date.parse(play.started_at) < Date.parse(best.play.started_at))
    ) {
      best = { play, score }
    }
  }
  return best?.play ?? null
}

export const validateOutputMediaField = (rule: {
  mode?: string
  conditions: Condition[]
  output_media_field?: OutputMediaField | null
}): string | null => {
  const field = rule.output_media_field
  if (!field) return null
  if (rule.mode !== 'enrich') return 'output_media_field requires mode "enrich"'
  if (mediaConditionsOf(rule.conditions).length === 0) {
    return 'output_media_field requires at least one "media" condition'
  }
  if (field.strip_pattern !== undefined) {
    try {
      new RegExp(field.strip_pattern, 'giu')
    } catch (error) {
      return `Invalid strip_pattern: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  return null
}

type RuleShape = Parameters<typeof validateOutputMediaField>[0] & {
  output_category?: string | null
  output_title_field?: string | null
}

/** Mode-specific checks the schema cannot express, for the REST API and MCP alike. */
export const validateRuleShape = (rule: RuleShape): string | null => {
  if (rule.mode === 'retype' && rule.conditions.filter((c) => c.kind === 'activity').length !== 1) {
    return 'mode "retype" requires exactly one "activity" condition, which selects the activities to retype'
  }
  if (rule.output_title_field && rule.mode !== 'enrich') return 'output_title_field requires mode "enrich"'
  if (rule.output_category && rule.mode !== 'enrich') return 'output_category requires mode "enrich"'
  return validateOutputMediaField(rule)
}

/** The parts of a rule validateRuleShape checks, as they will be after a partial update. */
export const mergeRuleUpdate = (existing: RuleShape, updates: Partial<RuleShape>): RuleShape => ({
  conditions: updates.conditions ?? existing.conditions,
  mode: updates.mode ?? existing.mode,
  output_category: updates.output_category === undefined ? existing.output_category : updates.output_category,
  output_media_field:
    updates.output_media_field === undefined ? existing.output_media_field : updates.output_media_field,
  output_title_field:
    updates.output_title_field === undefined ? existing.output_title_field : updates.output_title_field,
})
