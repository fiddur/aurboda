import {
  AUDIOSCROBBLER_MAX_BATCH,
  type AudioscrobblerError,
  type AudioscrobblerNowPlayingResponse,
  type AudioscrobblerScrobbleResult,
  type AudioscrobblerScrobblesResponse,
  type AudioscrobblerSessionResponse,
} from '@aurboda/api-spec'

import type { Scrobble } from '../../services/scrobbles.ts'

import { isTooFarAhead } from './receive.ts'

export type AudioscrobblerParams = Record<string, string>

export type AudioscrobblerJson =
  | AudioscrobblerError
  | AudioscrobblerNowPlayingResponse
  | AudioscrobblerScrobblesResponse
  | AudioscrobblerSessionResponse

export interface AudioscrobblerReply {
  status: number
  json: AudioscrobblerJson
  xml: string
}

export const AUDIOSCROBBLER_ERRORS = {
  authFailed: {
    code: 4,
    message: 'Authentication Failed - You do not have permissions to access the service',
  },
  badSession: { code: 9, message: 'Invalid session key - Please re-authenticate' },
  invalidMethod: { code: 3, message: 'Invalid Method - No method with that name in this package' },
  invalidParameters: {
    code: 6,
    message: 'Invalid parameters - Your request is missing a required parameter',
  },
  temporary: { code: 16, message: 'There was a temporary error processing your request. Please try again' },
} as const

const firstString = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.find((v): v is string => typeof v === 'string')
  return undefined
}

/** The query's and the form body's string parameters, the body's winning. */
export const mergeParams = (query: unknown, body: unknown): AudioscrobblerParams => {
  const params: AudioscrobblerParams = {}
  for (const source of [query, body]) {
    if (source === null || typeof source !== 'object') continue
    for (const [key, value] of Object.entries(source)) {
      const text = firstString(value)
      if (text !== undefined) params[key] = text
    }
  }
  return params
}

export const responseFormat = (params: AudioscrobblerParams): 'json' | 'xml' =>
  params.format?.toLowerCase() === 'json' ? 'json' : 'xml'

export const escapeXml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'

const lfm = (inner: string, status: 'ok' | 'failed' = 'ok') =>
  `${XML_HEAD}<lfm status="${status}">${inner}</lfm>`

export const errorReply = (
  status: number,
  error: { code: number; message: string },
  message: string = error.message,
): AudioscrobblerReply => ({
  json: { error: error.code, message },
  status,
  xml: lfm(`<error code="${error.code}">${escapeXml(message)}</error>`, 'failed'),
})

export const sessionReply = (name: string, key: string): AudioscrobblerReply => ({
  json: { session: { key, name, subscriber: 0 } },
  status: 200,
  xml: lfm(
    `<session><name>${escapeXml(name)}</name><key>${escapeXml(key)}</key><subscriber>0</subscriber></session>`,
  ),
})

interface EchoFields {
  track: string
  artist: string
  album: string
  albumArtist: string
}

interface Ignored {
  code: number
  message: string
}

const NOT_IGNORED: Ignored = { code: 0, message: '' }

export interface ScrobbleEntry {
  echo: EchoFields
  timestamp: string
  /** Absent when the entry is ignored. */
  scrobble?: Scrobble
  ignored: Ignored
}

const correctedJson = (text: string) => ({ '#text': text, corrected: '0' })
const correctedXml = (name: string, text: string) => `<${name} corrected="0">${escapeXml(text)}</${name}>`
const ignoredXml = ({ code, message }: Ignored) =>
  `<ignoredMessage code="${code}">${escapeXml(message)}</ignoredMessage>`
const echoXml = (echo: EchoFields) =>
  correctedXml('track', echo.track) +
  correctedXml('artist', echo.artist) +
  correctedXml('album', echo.album) +
  correctedXml('albumArtist', echo.albumArtist)

const scrobbleResultJson = (entry: ScrobbleEntry): AudioscrobblerScrobbleResult => ({
  album: correctedJson(entry.echo.album),
  albumArtist: correctedJson(entry.echo.albumArtist),
  artist: correctedJson(entry.echo.artist),
  ignoredMessage: { '#text': entry.ignored.message, code: String(entry.ignored.code) },
  timestamp: entry.timestamp,
  track: correctedJson(entry.echo.track),
})

export const scrobblesReply = (entries: ScrobbleEntry[]): AudioscrobblerReply => {
  const accepted = entries.filter((e) => e.scrobble).length
  const ignored = entries.length - accepted
  const results = entries.map(scrobbleResultJson)
  return {
    json: {
      scrobbles: {
        '@attr': { accepted, ignored },
        scrobble: results.length === 1 && results[0] ? results[0] : results,
      },
    },
    status: 200,
    xml: lfm(
      `<scrobbles accepted="${accepted}" ignored="${ignored}">${entries
        .map(
          (e) =>
            `<scrobble>${echoXml(e.echo)}<timestamp>${escapeXml(e.timestamp)}</timestamp>${ignoredXml(e.ignored)}</scrobble>`,
        )
        .join('')}</scrobbles>`,
    ),
  }
}

const echoOf = (params: AudioscrobblerParams, suffix: string): EchoFields => ({
  album: params[`album${suffix}`] ?? '',
  albumArtist: params[`albumArtist${suffix}`] ?? '',
  artist: params[`artist${suffix}`] ?? '',
  track: params[`track${suffix}`] ?? '',
})

export const nowPlayingReply = (params: AudioscrobblerParams): AudioscrobblerReply => {
  const echo = echoOf(params, '')
  return {
    json: {
      nowplaying: {
        album: correctedJson(echo.album),
        albumArtist: correctedJson(echo.albumArtist),
        artist: correctedJson(echo.artist),
        ignoredMessage: { '#text': '', code: '0' },
        track: correctedJson(echo.track),
      },
    },
    status: 200,
    xml: lfm(`<nowplaying>${echoXml(echo)}${ignoredXml(NOT_IGNORED)}</nowplaying>`),
  }
}

const INDEXED_PARAM =
  /^(?:album|albumArtist|artist|chosenByUser|context|duration|mbid|streamId|timestamp|track|trackNumber)\[(\d+)\]$/

const UNIX_SECONDS = /^\d{1,12}$/

const entryOf = (params: AudioscrobblerParams, suffix: string, now: Date): ScrobbleEntry => {
  const echo = echoOf(params, suffix)
  const timestamp = params[`timestamp${suffix}`]?.trim() ?? ''
  const base = { echo, timestamp }
  const artist = echo.artist.trim()
  const track = echo.track.trim()
  if (!artist) return { ...base, ignored: { code: 1, message: 'Artist was ignored' } }
  if (!track) return { ...base, ignored: { code: 2, message: 'Track was ignored' } }
  if (!UNIX_SECONDS.test(timestamp)) {
    return { ...base, ignored: { code: 3, message: 'Timestamp was missing or invalid' } }
  }
  const time = new Date(Number(timestamp) * 1000)
  if (isTooFarAhead(time, now)) return { ...base, ignored: { code: 4, message: 'Timestamp was too new' } }
  const album = echo.album.trim()
  const mbid = params[`mbid${suffix}`]?.trim()
  return {
    ...base,
    ignored: NOT_IGNORED,
    scrobble: {
      artist,
      timestamp: time,
      track,
      ...(album ? { album } : {}),
      ...(mbid ? { mbid } : {}),
      received_via: 'audioscrobbler',
    },
  }
}

export type ParsedScrobbles = { ok: true; entries: ScrobbleEntry[] } | { ok: false }

/** `artist[i]`, `track[i]`, `timestamp[i]`… for i = 0…49, or one un-indexed `artist`, `track`, `timestamp`. */
export const parseScrobbleParams = (params: AudioscrobblerParams, now: Date): ParsedScrobbles => {
  const indices = [
    ...new Set(
      Object.keys(params)
        .map((key) => INDEXED_PARAM.exec(key)?.[1])
        .filter((index): index is string => index !== undefined)
        .map(Number),
    ),
  ].sort((a, b) => a - b)
  if (indices.length > AUDIOSCROBBLER_MAX_BATCH) return { ok: false }
  if (indices.length > 0) return { entries: indices.map((i) => entryOf(params, `[${i}]`, now)), ok: true }
  if (params.artist === undefined && params.track === undefined && params.timestamp === undefined) {
    return { ok: false }
  }
  return { entries: [entryOf(params, '', now)], ok: true }
}
