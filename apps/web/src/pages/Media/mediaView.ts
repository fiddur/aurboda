import type { MediaKindFilter, MediaSummaryBucket } from '@aurboda/api-spec'

import { format, parse } from 'date-fns'

export const MEDIA_KIND_LABELS: Record<MediaKindFilter, string> = {
  music: 'Music',
  spoken: 'Spoken word',
  unsorted: 'Not sorted',
  video: 'Video',
}

export const MEDIA_KIND_ORDER: MediaKindFilter[] = ['music', 'spoken', 'video', 'unsorted']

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
