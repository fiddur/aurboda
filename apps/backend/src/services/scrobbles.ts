import { createHash } from 'node:crypto'

import type { Activity, RawRecord } from '../db/types.ts'

import { insertActivities, mergeRawRecords } from '../db/index.ts'

export type ScrobbleReceiver = 'listenbrainz' | 'audioscrobbler'

export interface Scrobble {
  timestamp: Date
  artist: string
  track: string
  album?: string
  mbid?: string
  albumMbid?: string
  artistMbid?: string
  /** The app that sent a pushed scrobble, when it says. */
  client?: string
  /** Absent for a scrobble pulled from Last.fm. */
  received_via?: ScrobbleReceiver
}

export interface ScrobbleStoreDeps {
  insertActivities: (user: string, activities: Activity[]) => Promise<unknown>
  /** Merges into a raw record already stored rather than replacing it, so no copy of a play loses another's fields. */
  mergeRawRecords: (user: string, records: RawRecord[]) => Promise<void>
}

/** Looked up per call, not at import: a test that mocks the db module without these must still load this one. */
export const defaultScrobbleStoreDeps: ScrobbleStoreDeps = {
  insertActivities: (user, activities) => insertActivities(user, activities),
  mergeRawRecords: (user, records) => mergeRawRecords(user, records),
}

/** `external_id` is `varchar(255)` on `activities` and `raw_records`. */
export const SCROBBLE_EXTERNAL_ID_MAX = 255
const HASH_HEX_LENGTH = 64

/**
 * Shared by the Last.fm pull and the receivers, so a play that arrives both ways is one row. An id too long for
 * the column keeps its start and ends in a hash of the whole; a shorter one is as it always was. The cut counts
 * UTF-16 units and can split a surrogate pair (stored as U+FFFD); it stays so, since a changed id would store
 * such a play again.
 */
export const scrobbleExternalId = (scrobble: Pick<Scrobble, 'artist' | 'timestamp' | 'track'>): string => {
  const id = `${scrobble.timestamp.getTime()}-${scrobble.track}-${scrobble.artist}`
  if (id.length <= SCROBBLE_EXTERNAL_ID_MAX) return id
  const hash = createHash('sha256').update(id).digest('hex')
  return `${id.slice(0, SCROBBLE_EXTERNAL_ID_MAX - HASH_HEX_LENGTH - 1)}-${hash}`
}

const toActivity = (scrobble: Scrobble): Activity => ({
  activity_type: 'music_scrobble',
  data: {
    artist: scrobble.artist,
    ...(scrobble.album ? { album: scrobble.album } : {}),
    track: scrobble.track,
  },
  external_id: scrobbleExternalId(scrobble),
  source: 'lastfm',
  start_time: scrobble.timestamp,
})

const toRawRecord = (scrobble: Scrobble): RawRecord => ({
  data: {
    album: scrobble.album,
    albumMbid: scrobble.albumMbid,
    artist: scrobble.artist,
    artistMbid: scrobble.artistMbid,
    mbid: scrobble.mbid,
    track: scrobble.track,
    ...(scrobble.received_via ? { received_via: scrobble.received_via } : {}),
    ...(scrobble.client ? { client: scrobble.client } : {}),
  },
  external_id: scrobbleExternalId(scrobble),
  record_type: 'scrobble',
  recorded_at: scrobble.timestamp,
  source: 'lastfm',
})

/**
 * Activities go first: a crash between the two writes must not leave raw records without their
 * activities, since the raw records are what tells a later sync the play is already stored.
 */
export const storeScrobbles = async (
  deps: ScrobbleStoreDeps,
  user: string,
  scrobbles: Scrobble[],
): Promise<{ stored: number }> => {
  if (scrobbles.length === 0) return { stored: 0 }
  await deps.insertActivities(user, scrobbles.map(toActivity))
  await deps.mergeRawRecords(user, scrobbles.map(toRawRecord))
  return { stored: scrobbles.length }
}
