import { createHash } from 'node:crypto'

import type { Activity, Location, TimeSeriesPoint } from '../../db/types.ts'
import type { ActivitySample, ParsedActivityFile } from '../activity-files/parse.ts'
import type { BuiltTrack, TrackPoint } from '../tracks.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { activityTrackSources, gpsPrecedenceSpan } from '../../integrations/gps-precedence.ts'
import { gunzipCapped, isGzip, parseActivityFileBytes } from '../activity-files/parse.ts'
import { sportActivity } from '../fit-parser.ts'
import { buildTrack } from '../tracks.ts'
import { attempt, definedOnly, errorMessage, existingOutcome, settle, unchanged } from './outcomes.ts'

/** What `POST /activities/upload-fit` stores its activities as, so both ways in write the same rows. */
const SOURCE = 'aurboda'
const LOCATION_INTERVAL_MS = 60_000

const fileNameOf = (path: string): string => path.split('/').at(-1) ?? path

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** A file is keyed on its content, inflated: the same activity sent twice, under any name or gzipped, is one item. */
const contentKey = (hash: string): string => `sha256:${hash}`
const externalIdOf = (hash: string): string => `activity-file-${hash}`

type SeriesField = 'heart_rate' | 'cadence' | 'power' | 'speed' | 'altitude'

const SERIES: { field: SeriesField; metric: string; unit: string; label: string; zeroIsNoData?: boolean }[] =
  [
    {
      field: 'heart_rate',
      label: 'heart rate samples',
      metric: 'heart_rate',
      unit: 'bpm',
      zeroIsNoData: true,
    },
    { field: 'cadence', label: 'cadence samples', metric: 'cadence', unit: 'rpm', zeroIsNoData: true },
    { field: 'power', label: 'power samples', metric: 'power', unit: 'W' },
    { field: 'speed', label: 'speed samples', metric: 'speed', unit: 'm/s' },
    { field: 'altitude', label: 'elevation samples', metric: 'elevation', unit: 'm' },
  ]

/** The file's samples as time series, one per metric; zero heart rate and cadence are no reading. */
export const activityFileSeries = (
  samples: ActivitySample[],
): { label: string; points: TimeSeriesPoint[] }[] =>
  SERIES.map(({ field, label, metric, unit, zeroIsNoData }) => ({
    label,
    points: samples.flatMap((sample) => {
      const value = sample[field]
      if (value === undefined || !Number.isFinite(value) || (zeroIsNoData && value === 0)) return []
      return [{ metric, source: SOURCE, time: sample.time, unit, value }]
    }),
  }))

const trackPoints = (samples: ActivitySample[]): TrackPoint[] =>
  samples.flatMap((s) =>
    s.lat !== undefined && s.lon !== undefined
      ? [{ alt: s.altitude ?? null, lat: s.lat, lon: s.lon, time: s.time }]
      : [],
  )

/** The file's positions as locations, one a minute. */
export const activityFileLocations = (samples: ActivitySample[]): Location[] => {
  const locations: Location[] = []
  let last = -Infinity
  for (const point of trackPoints(samples)) {
    const time = point.time.getTime()
    if (time - last < LOCATION_INTERVAL_MS) continue
    locations.push({
      altitude: point.alt ?? undefined,
      lat: point.lat,
      lon: point.lon,
      source: SOURCE,
      time: point.time,
    })
    last = time
  }
  return locations
}

const durationSeconds = (file: ParsedActivityFile): number =>
  Math.round((file.end_time.getTime() - file.start_time.getTime()) / 1000)

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && value > 0 ? value : undefined

/** The activity a file holds, typed by its sport as `POST /activities/upload-fit` types it. */
export const activityOfFile = (
  file: ParsedActivityFile,
  hash: string,
): Activity & { external_id: string; end_time: Date } => {
  const { activity_type, title } = sportActivity(file.sport, file.sub_sport, durationSeconds(file))
  return {
    activity_type,
    data: definedOnly({
      calories: positive(file.calories),
      distance: positive(file.distance_meters),
      source_detail: `${file.format}_import`,
    }),
    end_time: file.end_time,
    external_id: externalIdOf(hash),
    source: SOURCE,
    start_time: file.start_time,
    title: file.name || title,
  }
}

/** The file's locations, superseding passive tracking in its span; answers how many were new. */
const writeLocations = async (ctx: ArchiveImportContext, file: ParsedActivityFile): Promise<number> => {
  const locations = activityFileLocations(file.samples)
  if (locations.length === 0) return 0
  const deps = ctx.deps.activityFiles
  const span = gpsPrecedenceSpan(locations, { end: file.end_time, start: file.start_time })
  if (span) await deps.softDeleteSupersededLocations(ctx.user, activityTrackSources, span.start, span.end)
  return deps.insertLocations(ctx.user, locations)
}

const writeTrack = async (
  ctx: ArchiveImportContext,
  activityId: string,
  track: BuiltTrack,
): Promise<void> => {
  const deps = ctx.deps.activityFiles
  await deps.upsertActivityTrack(ctx.user, {
    activity_id: activityId,
    ewkt: track.ewkt,
    full_resolution: true,
    source: SOURCE,
  })
  deps.onTrackWritten?.(ctx.user, activityId)
}

/** The time series and locations, written before the row so a file that fails on the way is imported again whole. */
const writeSamples = async (ctx: ArchiveImportContext, file: ParsedActivityFile): Promise<string[]> => {
  const written: string[] = []
  for (const { label, points } of activityFileSeries(file.samples)) {
    if (points.length === 0) continue
    const counts = await ctx.deps.activityFiles.insertTimeSeriesSkippingEqual(ctx.user, points)
    if (counts.written > 0) written.push(`${counts.written} ${label}`)
  }
  const locations = await writeLocations(ctx, file)
  if (locations > 0) written.push(`${locations} locations`)
  return written
}

/**
 * The same session is in Aurboda from another source: left as it is, except that one without a track gets the
 * file's, its times counted from the stored start.
 */
const addRouteTo = async (
  ctx: ArchiveImportContext,
  equivalent: { id: string; source: string; start_time: Date },
  file: ParsedActivityFile,
): Promise<FileOutcome> => {
  const already = `Already in Aurboda from ${equivalent.source}`
  const duplicate: FileOutcome = { activity_id: equivalent.id, message: already, outcome: 'duplicate' }
  const track = buildTrack(trackPoints(file.samples), equivalent.start_time)
  if (!track || (await ctx.deps.activityFiles.activityHasTrack(ctx.user, equivalent.id))) return duplicate
  await writeLocations(ctx, file)
  await writeTrack(ctx, equivalent.id, track)
  ctx.deps.onActivityMutated?.(ctx.user, '*', file.start_time, file.end_time)
  return { activity_id: equivalent.id, message: `${already}; route added from the file`, outcome: 'updated' }
}

const importFile = async (
  ctx: ArchiveImportContext,
  path: string,
  content: Uint8Array,
  hash: string,
): Promise<FileOutcome> => {
  const file = await parseActivityFileBytes(content, fileNameOf(path))
  if (!file) return { message: 'No activity in the file', outcome: 'skipped' }
  const activity = activityOfFile(file, hash)
  const states = await ctx.deps.db.findActivityStates(ctx.user, SOURCE, [activity.external_id])
  const known = existingOutcome(states.get(activity.external_id))
  if (known) return known
  const deps = ctx.deps.activityFiles
  const equivalent = await deps.findEquivalentActivity(ctx.user, activity)
  if (equivalent) return addRouteTo(ctx, equivalent, file)

  const written = await writeSamples(ctx, file)
  const id = await deps.insertActivity(ctx.user, activity)
  if (!id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  const track = buildTrack(trackPoints(file.samples), file.start_time)
  if (track) await writeTrack(ctx, id, track)
  ctx.deps.onActivityMutated?.(ctx.user, '*', activity.start_time, activity.end_time)
  const what = written.length > 0 ? `; ${written.join(', ')}` : ''
  return { activity_id: id, message: `${activity.title} imported${what}`, outcome: 'imported' }
}

/** The key carries no name, so the message says which file it was. */
const naming = (path: string, outcome: FileOutcome): FileOutcome => ({
  ...outcome,
  message: outcome.message ? `${path}: ${outcome.message}` : path,
})

export const activityFilesAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file whose content was sent before in the run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    let content: Uint8Array
    try {
      content = isGzip(bytes) ? await gunzipCapped(bytes) : bytes
    } catch (error) {
      const key = contentKey(sha256(bytes))
      return settle(ctx, key, naming(path, { message: errorMessage(error), outcome: 'failed' }))
    }
    const hash = sha256(content)
    const key = contentKey(hash)
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, key)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, key, naming(path, await attempt(() => importFile(ctx, path, content, hash))))
  },

  ingestIndex: async () => ({ message: 'Activity files have no index', outcome: 'skipped' }),

  /** Nothing is known of a file before its content arrives, so every one is needed. */
  neededItems: async (_ctx, paths) => paths,
}
