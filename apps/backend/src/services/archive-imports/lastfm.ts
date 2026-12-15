import { archivePartBasePath, parseDelimited, stripBom } from '@aurboda/api-spec'

import type { Scrobble } from '../scrobbles.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { maxOf, minOf } from '../numeric-extremes.ts'
import { scrobbleExternalId } from '../scrobbles.ts'
import { attempt, settle, tallied, unchanged } from './outcomes.ts'

const SOURCE = 'lastfm'
const RECORD_TYPE = 'scrobble'

/** Scrobbles looked up and stored per call, so a history of 300,000 rows stays a few hundred queries. */
export const LASTFM_IMPORT_BATCH = 5000

const REQUIRED_COLUMNS = ['uts', 'artist', 'track'] as const

export interface LastfmScrobblesCsv {
  header: string[]
  /** Null when the header lacks a column a scrobble needs. */
  scrobbles: Scrobble[] | null
  /** Rows without a time, an artist or a track. */
  left_out: number
}

const isBlank = (cells: string[]): boolean => cells.every((cell) => cell.trim() === '')

const filled = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value

const UTS = /^\d+$/

/** The time of a `uts` cell, or null for one that is not whole seconds above zero that a date can hold. */
const utsTime = (uts: string): Date | null => {
  if (!UTS.test(uts)) return null
  const time = new Date(Number(uts) * 1000)
  return time.getTime() > 0 ? time : null
}

/**
 * The rows of the CSV that mainstream.ghan.nl and lastfm.ghan.nl export, as scrobbles: columns found by their
 * header name, the time from `uts` (Unix seconds; `utc_time` is the same time in words), empty fields left out.
 */
export const parseLastfmScrobblesCsv = (text: string): LastfmScrobblesCsv => {
  const [header = [], ...rows] = parseDelimited(stripBom(text), ',')
  const names = header.map((name) => name.trim().toLowerCase())
  const column = (name: string) => names.indexOf(name)
  if (REQUIRED_COLUMNS.some((name) => column(name) < 0)) return { header, left_out: 0, scrobbles: null }

  const at = (row: string[], name: string) => {
    const index = column(name)
    return index < 0 ? undefined : row[index]
  }
  const scrobbles: Scrobble[] = []
  let leftOut = 0
  for (const row of rows) {
    if (isBlank(row)) continue
    const artist = filled(at(row, 'artist'))
    const track = filled(at(row, 'track'))
    const timestamp = utsTime(at(row, 'uts')?.trim() ?? '')
    if (!timestamp || !artist || !track) {
      leftOut++
      continue
    }
    const album = filled(at(row, 'album'))
    const mbid = filled(at(row, 'track_mbid'))
    const albumMbid = filled(at(row, 'album_mbid'))
    const artistMbid = filled(at(row, 'artist_mbid'))
    scrobbles.push({
      artist,
      timestamp,
      track,
      ...(album ? { album } : {}),
      ...(mbid ? { mbid } : {}),
      ...(albumMbid ? { albumMbid } : {}),
      ...(artistMbid ? { artistMbid } : {}),
    })
  }
  return { header, left_out: leftOut, scrobbles }
}

const fileNameOf = (path: string): string => archivePartBasePath(path).split('/').at(-1) ?? path

export const isLovedTracksFile = (path: string): boolean => /^lovedtracks/i.test(fileNameOf(path))

/**
 * Only the scrobbles Aurboda has no raw record of are stored: a play pulled from Last.fm or pushed by an app keeps
 * what it arrived with (which app sent it), and a file imported again writes nothing.
 */
const storeFresh = async (
  ctx: ArchiveImportContext,
  scrobbles: Scrobble[],
): Promise<{ written: number; already: number; stored: Scrobble[] }> => {
  const unique = [...new Map(scrobbles.map((s) => [scrobbleExternalId(s), s])).values()]
  const stored: Scrobble[] = []
  for (let i = 0; i < unique.length; i += LASTFM_IMPORT_BATCH) {
    const batch = unique.slice(i, i + LASTFM_IMPORT_BATCH)
    const there = await ctx.deps.lastfm.findRawRecordExternalIds(
      ctx.user,
      SOURCE,
      RECORD_TYPE,
      batch.map(scrobbleExternalId),
    )
    const fresh = batch.filter((s) => !there.has(scrobbleExternalId(s)))
    if (fresh.length > 0) await ctx.deps.lastfm.storeScrobbles(ctx.user, fresh)
    stored.push(...fresh)
  }
  return { already: unique.length - stored.length, stored, written: stored.length }
}

const importFile = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  if (isLovedTracksFile(path)) {
    return { message: 'Loved tracks are not plays; export Scrobbles instead', outcome: 'skipped' }
  }
  const csv = parseLastfmScrobblesCsv(new TextDecoder().decode(bytes))
  if (!csv.scrobbles) {
    return {
      message: `Not a Last.fm scrobbles export: it needs the columns ${REQUIRED_COLUMNS.join(', ')}; the header is ${csv.header.join(',') || 'empty'}`,
      outcome: 'skipped',
    }
  }
  const note = csv.left_out > 0 ? `${csv.left_out} rows without a time, artist or track left out` : undefined
  if (csv.scrobbles.length === 0) {
    return { message: note ? `No scrobbles; ${note}` : 'No scrobbles', outcome: 'skipped' }
  }

  const { already, stored, written } = await storeFresh(ctx, csv.scrobbles)
  const times = stored.map((s) => s.timestamp.getTime())
  const start = minOf(times)
  const end = maxOf(times)
  if (start !== undefined && end !== undefined) {
    ctx.deps.onActivityMutated?.(ctx.user, '*', new Date(start), new Date(end))
  }
  return tallied([{ already, label: 'scrobbles', note, written }])
}

export const lastfmAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file or part sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, path, await attempt(() => importFile(ctx, path, bytes)))
  },

  ingestIndex: async () => ({ message: 'The Last.fm export has no index', outcome: 'skipped' }),

  /** Nothing is known of a file before its content arrives, so every one is needed. */
  neededItems: async (_ctx, paths) => paths,
}
