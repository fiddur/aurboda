import {
  LISTENBRAINZ_MAX_IMPORT_LISTENS,
  type ListenBrainzListen,
  type ListenBrainzSubmitListensBody,
  listenBrainzSubmitListensBodySchema,
} from '@aurboda/api-spec'

import type { Scrobble } from '../../services/scrobbles.ts'

import { isTooFarAhead } from './receive.ts'

/** `Token <token>` as ListenBrainz clients send it; `Bearer <token>` too. */
export const listenBrainzToken = (authorization: string | undefined): string | undefined => {
  const match = /^(?:token|bearer)\s+(\S+)\s*$/i.exec(authorization ?? '')
  return match?.[1]
}

export type ListenBrainzSubmission =
  | { ok: true; body: ListenBrainzSubmitListensBody }
  | { ok: false; error: string }

const issueText = (issue: { path: PropertyKey[]; message: string }): string =>
  issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ${issue.message}` : issue.message

export const checkListenBrainzSubmission = (body: unknown): ListenBrainzSubmission => {
  const parsed = listenBrainzSubmitListensBodySchema.safeParse(body)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    return { error: issue ? issueText(issue) : 'Invalid JSON document.', ok: false }
  }
  const { listen_type: type, payload } = parsed.data
  if (type !== 'import' && payload.length !== 1) {
    return { error: `JSON document should contain exactly one listen for listen_type ${type}.`, ok: false }
  }
  if (payload.length > LISTENBRAINZ_MAX_IMPORT_LISTENS) {
    return { error: `Too many listens: at most ${LISTENBRAINZ_MAX_IMPORT_LISTENS} in one import.`, ok: false }
  }
  if (type !== 'playing_now' && payload.some((listen) => listen.listened_at === undefined)) {
    return { error: `JSON document must contain listened_at for listen_type ${type}.`, ok: false }
  }
  return { body: parsed.data, ok: true }
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const toScrobble = (listen: ListenBrainzListen & { listened_at: number }): Scrobble => {
  const { additional_info: info, artist_name, release_name, track_name } = listen.track_metadata
  const client = nonEmpty(info?.submission_client) ?? nonEmpty(info?.media_player)
  const album = nonEmpty(release_name)
  const mbid = nonEmpty(info?.recording_mbid)
  const albumMbid = nonEmpty(info?.release_mbid)
  const artistMbid = nonEmpty(info?.artist_mbids?.[0])
  return {
    artist: artist_name,
    timestamp: new Date(listen.listened_at * 1000),
    track: track_name,
    ...(album ? { album } : {}),
    ...(albumMbid ? { albumMbid } : {}),
    ...(artistMbid ? { artistMbid } : {}),
    ...(client ? { client } : {}),
    ...(mbid ? { mbid } : {}),
    received_via: 'listenbrainz',
  }
}

/** The listens to store: none for `playing_now`, and none more than a day in the future. */
export const listensToScrobbles = (body: ListenBrainzSubmitListensBody, now: Date): Scrobble[] =>
  body.listen_type === 'playing_now'
    ? []
    : body.payload
        .filter(
          (listen): listen is ListenBrainzListen & { listened_at: number } =>
            listen.listened_at !== undefined,
        )
        .map(toScrobble)
        .filter((scrobble) => !isTooFarAhead(scrobble.timestamp, now))
