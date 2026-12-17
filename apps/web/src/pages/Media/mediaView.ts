import type { MediaKind, MediaKindFilter, MediaSummaryBucket } from '@aurboda/api-spec'

import { mediaArtistKey } from '@aurboda/api-spec'
import { format, parse } from 'date-fns'

export const MEDIA_KIND_LABELS: Record<MediaKindFilter, string> = {
  music: 'Music',
  spoken: 'Spoken word',
  unsorted: 'Not sorted',
  video: 'Video',
}

export const MEDIA_KIND_ORDER: MediaKindFilter[] = ['music', 'spoken', 'video', 'unsorted']

export const KINDS_INTRO =
  'A scrobble counts as music until you say otherwise. Set the kind once per artist and every play follows, old and new.'

export const DEFAULT_MEDIA_KINDS: MediaKindFilter[] = ['music']

/** The `kinds` URL parameter: absent is the default, empty is none picked; unknown kinds are dropped. */
export const kindsFromQuery = (raw: string | undefined): MediaKindFilter[] => {
  if (raw === undefined) return DEFAULT_MEDIA_KINDS
  const named = new Set(raw.split(',').map((part) => part.trim()))
  return MEDIA_KIND_ORDER.filter((kind) => named.has(kind))
}

/** The `kinds` URL parameter for a choice, undefined for the default. */
export const kindsQuery = (kinds: MediaKindFilter[]): string | undefined => {
  const ordered = MEDIA_KIND_ORDER.filter((kind) => kinds.includes(kind))
  const isDefault =
    ordered.length === DEFAULT_MEDIA_KINDS.length &&
    ordered.every((kind) => DEFAULT_MEDIA_KINDS.includes(kind))
  return isDefault ? undefined : ordered.join(',')
}

export const toggleKind = (kinds: MediaKindFilter[], kind: MediaKindFilter): MediaKindFilter[] =>
  kinds.includes(kind)
    ? kinds.filter((k) => k !== kind)
    : MEDIA_KIND_ORDER.filter((k) => k === kind || kinds.includes(k))

/** `path` with the query changed: a key set to undefined is removed, the rest of the query is kept. */
export const hrefWithQuery = (
  path: string,
  query: Record<string, string | undefined>,
  changes: Record<string, string | undefined>,
): string => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries({ ...query, ...changes })) {
    if (value !== undefined) params.set(key, value)
  }
  const search = params.toString()
  return search ? `${path}?${search}` : path
}

export const mediaArtistHref = (artist: string): string => `/media/artist/${encodeURIComponent(artist)}`

/** The query keys a link between the media pages keeps: the period, and `embed` for the Android app's web view. */
const CARRIED_MEDIA_KEYS = ['period', 'from', 'to', 'embed'] as const

export const mediaLink = (path: string, query: Record<string, string | undefined>): string => {
  const params = new URLSearchParams()
  for (const key of CARRIED_MEDIA_KEYS) {
    const value = query[key]
    if (value !== undefined) params.set(key, value)
  }
  const search = params.toString()
  return search ? `${path}?${search}` : path
}

/** Changes with the period and kinds shown, so a list that was expanded for one view starts short in the next. */
export const mediaViewKey = (query: Record<string, string | undefined>): string =>
  [query.period, query.from, query.to, query.kinds].map((value) => value ?? '').join('|')

export const MEDIA_FIRST_ROWS = 10
export const MEDIA_FETCH_LIMITS = [100, 500, 1000] as const

export const nextShown = (shown: number): number => {
  if (shown < 50) return 50
  if (shown < 100) return 100
  return shown + 100
}

export const nextFetchLimit = (limit: number): number | null =>
  MEDIA_FETCH_LIMITS.find((next) => next > limit) ?? null

export interface FetchLimitState {
  key: string
  limit: number
}

/** The fetch limit for `viewKey`: the one raised in it while it stays on screen, else the shortest. */
export const fetchLimitFor = (state: FetchLimitState | null, viewKey: string): FetchLimitState =>
  state?.key === viewKey ? state : { key: viewKey, limit: MEDIA_FETCH_LIMITS[0] }

/** The limit before `limit`, the one a list on screen was fetched with while a longer one loads. */
export const previousFetchLimit = (limit: number): number =>
  MEDIA_FETCH_LIMITS.findLast((previous) => previous < limit) ?? limit

/**
 * The line under a top list and whether Show more can go on. `total` is the summary's distinct
 * count; `fetchLimit` is the limit the list was fetched with, so a list as long as it and shorter than
 * `total` was cut by the server.
 */
export const listFooter = ({
  shown,
  loaded,
  total,
  fetchLimit,
}: {
  shown: number
  loaded: number
  total: number
  fetchLimit: number
}): { text: string | null; more: boolean } => {
  const visible = Math.min(shown, loaded)
  const all = Math.max(total, loaded)
  const more =
    visible < loaded || (loaded >= fetchLimit && total > loaded && nextFetchLimit(fetchLimit) !== null)
  if (visible >= all) return { more, text: null }
  const text = more
    ? `Showing ${visible.toLocaleString()} of ${all.toLocaleString()}`
    : `Showing the top ${visible.toLocaleString()} of ${all.toLocaleString()}`
  return { more, text }
}

/** The kind the user set for the artist, matched like the backend does; null when none. */
export const kindSetFor = (
  settings: readonly { artist: string; kind: MediaKind | null }[] | undefined,
  artist: string,
): MediaKind | null => {
  const key = mediaArtistKey(artist)
  if (key === '') return null
  return settings?.find((setting) => mediaArtistKey(setting.artist) === key)?.kind ?? null
}

/** The settings whose artist is not among `artists`, matched like the backend does. */
export const settingsNotIn = <T extends { artist: string }>(
  settings: readonly T[],
  artists: string[],
): T[] => {
  const keys = new Set(artists.map(mediaArtistKey))
  return settings.filter((setting) => !keys.has(mediaArtistKey(setting.artist)))
}

/** The label of the Automatic choice: what the plays count as now, when known. */
export const automaticLabel = (effective: MediaKind | null | undefined): string =>
  effective === undefined ? 'Automatic' : `Automatic (${MEDIA_KIND_LABELS[effective ?? 'unsorted']})`

/** Whole-percent change against the previous total, null when there is nothing to compare with. */
export const percentChange = (total: number, previous: number): number | null =>
  previous > 0 ? Math.round(((total - previous) / previous) * 100) : null

export const formatChange = (percent: number): string => `${percent > 0 ? '+' : ''}${percent}%`

/** A bar's length in percent of the largest value, at least a sliver for any plays. */
export const barPercent = (value: number, max: number): number => {
  if (max <= 0 || value <= 0) return 0
  return Math.max(1, Math.round((value / max) * 1000) / 10)
}

/** Which of `count` bars get an axis label: the first, the last and evenly spaced ones between. */
export const axisLabelIndexes = (count: number, maxLabels = 4): number[] => {
  if (count <= 0) return []
  if (count <= maxLabels) return Array.from({ length: count }, (_, i) => i)
  const step = (count - 1) / (maxLabels - 1)
  return [...new Set(Array.from({ length: maxLabels }, (_, i) => Math.round(i * step)))]
}

export const BUCKET_HEADINGS: Record<MediaSummaryBucket, string> = {
  day: 'Plays per day',
  month: 'Plays per month',
  week: 'Plays per week',
  year: 'Plays per year',
}

const bucketDate = (start: string): Date => parse(start, 'yyyy-MM-dd', new Date(0))

/** The bucket in words, for a bar's tooltip. */
export const bucketLabel = (start: string, bucket: MediaSummaryBucket): string => {
  const date = bucketDate(start)
  switch (bucket) {
    case 'day':
      return format(date, 'd MMM yyyy')
    case 'week':
      return `Week of ${format(date, 'd MMM yyyy')}`
    case 'month':
      return format(date, 'MMMM yyyy')
    case 'year':
      return format(date, 'yyyy')
  }
}

/** The bucket in a few characters, for the x axis. */
export const bucketAxisLabel = (start: string, bucket: MediaSummaryBucket): string => {
  const date = bucketDate(start)
  switch (bucket) {
    case 'day':
    case 'week':
      return format(date, 'd MMM')
    case 'month':
      return format(date, 'MMM yy')
    case 'year':
      return format(date, 'yyyy')
  }
}

export const playsText = (plays: number): string =>
  `${plays.toLocaleString()} ${plays === 1 ? 'play' : 'plays'}`

export const unsortedPlaysText = (plays: number): string =>
  `${plays.toLocaleString()} ${plays === 1 ? 'play has' : 'plays have'} no artist and album to sort by, so ${plays === 1 ? 'it stays' : 'they stay'} Not sorted.`
