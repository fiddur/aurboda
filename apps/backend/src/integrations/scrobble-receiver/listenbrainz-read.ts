import type { ListenBrainzListensQuery, ListenBrainzStoredListen } from '@aurboda/api-spec'

export const DEFAULT_LISTENS_COUNT = 25
export const MAX_LISTENS_COUNT = 1000

export interface ListensPage {
  count: number
  maxTs?: Date
  minTs?: Date
}

export type ListensQuery = { ok: true; page: ListensPage } | { ok: false; error: string }

export interface StoredScrobbleRow {
  recorded_at: Date
  received_at: Date
  data: Record<string, unknown>
}

const nonNegativeInteger = (value: unknown): number | null | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) return null
  return Number(value)
}

export const parseListensQuery = (query: ListenBrainzListensQuery): ListensQuery => {
  const count = nonNegativeInteger(query.count)
  if (count === null) return { error: 'count should be a non-negative integer.', ok: false }
  const maxTs = nonNegativeInteger(query.max_ts)
  if (maxTs === null) return { error: 'max_ts should be a non-negative integer.', ok: false }
  const minTs = nonNegativeInteger(query.min_ts)
  if (minTs === null) return { error: 'min_ts should be a non-negative integer.', ok: false }
  return {
    ok: true,
    page: {
      count: Math.min(Math.max(count ?? DEFAULT_LISTENS_COUNT, 1), MAX_LISTENS_COUNT),
      ...(maxTs === undefined ? {} : { maxTs: new Date(maxTs * 1000) }),
      ...(minTs === undefined ? {} : { minTs: new Date(minTs * 1000) }),
    },
  }
}

export const unixSeconds = (date: Date): number => Math.floor(date.getTime() / 1000)

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

export const scrobbleRowToListen = (row: StoredScrobbleRow, userName: string): ListenBrainzStoredListen => {
  const { data } = row
  const album = nonEmpty(data.album)
  const recording = nonEmpty(data.mbid)
  const release = nonEmpty(data.albumMbid)
  const artist = nonEmpty(data.artistMbid)
  const client = nonEmpty(data.client)
  return {
    inserted_at: unixSeconds(row.received_at),
    listened_at: unixSeconds(row.recorded_at),
    track_metadata: {
      additional_info: {
        ...(recording ? { recording_mbid: recording } : {}),
        ...(release ? { release_mbid: release } : {}),
        ...(artist ? { artist_mbids: [artist] } : {}),
        ...(client ? { submission_client: client } : {}),
      },
      artist_name: typeof data.artist === 'string' ? data.artist : '',
      track_name: typeof data.track === 'string' ? data.track : '',
      ...(album ? { release_name: album } : {}),
    },
    user_name: userName,
  }
}
