import type { ActivityTrackState, ArchiveImportItemRecord } from '../../db/index.ts'
import type {
  StravaDetailedActivity,
  StravaStream,
  StravaStreamsResponse,
} from '../../integrations/strava/types.ts'
import type { ActivitySample, ParsedActivityFile } from '../activity-files/parse.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { processStravaActivity, writeStravaStreams } from '../../integrations/strava/process.ts'
import { parseActivityFileBytes } from '../activity-files/parse.ts'
import { errorMessage, existingOutcome, settle, unchanged } from './outcomes.ts'
import {
  parseStravaActivitiesCsv,
  type StravaArchiveRow,
  stravaItemKey,
  stravaRowKey,
  stravaSportType,
} from './strava-csv.ts'

const SOURCE = 'strava'

const externalIdOf = (row: StravaArchiveRow): string => `strava-activity-${row.activity_id}`

const isRow = (data: unknown): data is StravaArchiveRow =>
  typeof data === 'object' && data !== null && typeof (data as StravaArchiveRow).activity_id === 'string'

const rowOf = (item: ArchiveImportItemRecord): StravaArchiveRow | null =>
  isRow(item.data) ? item.data : null

const mean = (values: number[]): number | undefined =>
  values.length > 0 ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : undefined

type LatLng = [number, number]

const positionOf = (sample: ActivitySample | undefined): LatLng | null =>
  sample?.lat !== undefined && sample.lon !== undefined ? [sample.lat, sample.lon] : null

const startOf = (row: StravaArchiveRow, file: ParsedActivityFile | null): Date | undefined =>
  file?.start_time ?? (row.start_time ? new Date(row.start_time) : undefined)

const durations = (row: StravaArchiveRow, file: ParsedActivityFile | null) => {
  const fileSeconds = file ? (file.end_time.getTime() - file.start_time.getTime()) / 1000 : undefined
  const elapsed = Math.round(row.elapsed_time ?? fileSeconds ?? 0)
  return { elapsed_time: elapsed, moving_time: Math.round(row.moving_time ?? elapsed) }
}

const heartRate = (row: StravaArchiveRow, samples: ActivitySample[]) => {
  const values = samples.flatMap((s) => (s.heart_rate && s.heart_rate > 0 ? [s.heart_rate] : []))
  const average = row.average_heart_rate ?? mean(values)
  return {
    average_heartrate: average,
    has_heartrate: average !== undefined,
    max_heartrate: row.max_heart_rate ?? (values.length > 0 ? Math.max(...values) : undefined),
  }
}

const totals = (row: StravaArchiveRow, file: ParsedActivityFile | null) => ({
  average_speed: row.average_speed ?? 0,
  calories: row.calories ?? file?.calories ?? 0,
  distance: row.distance ?? file?.distance_meters ?? 0,
  max_speed: row.max_speed ?? 0,
  total_elevation_gain: row.elevation_gain ?? 0,
})

const endpoints = (samples: ActivitySample[]) => {
  const positioned = samples.filter((s) => positionOf(s) !== null)
  return { end_latlng: positionOf(positioned.at(-1)), start_latlng: positionOf(positioned[0]) }
}

/**
 * The activity as the API would describe it, from the archive row and its file (null for one without). The
 * row wins where both know a value; a row without a readable date takes the file's start, and without
 * either there is no activity (null).
 */
export const stravaActivityFromArchive = (
  row: StravaArchiveRow,
  file: ParsedActivityFile | null,
): StravaDetailedActivity | null => {
  const start = startOf(row, file)
  if (!start) return null
  const samples = file?.samples ?? []
  const sport = stravaSportType(row.type ?? file?.sport ?? 'Workout')
  const startDate = start.toISOString()

  const activity = {
    ...durations(row, file),
    ...heartRate(row, samples),
    ...totals(row, file),
    ...endpoints(samples),
    archive_import: true,
    average_cadence: row.average_cadence,
    average_watts: row.average_watts,
    commute: row.commute ?? false,
    id: row.activity_id,
    manual: !file && !row.file,
    name: row.name || file?.name || row.type || sport,
    private: false,
    sport_type: sport,
    start_date: startDate,
    start_date_local: startDate,
    suffer_score: row.relative_effort,
    timezone: '',
    trainer: false,
    type: sport,
    utc_offset: 0,
  }
  return activity as unknown as StravaDetailedActivity
}

const stream = (type: string, data: StravaStream['data']): StravaStream => ({
  data,
  original_size: data.length,
  resolution: 'high',
  series_type: 'time',
  type,
})

const STREAM_FIELDS: [string, keyof ActivitySample][] = [
  ['altitude', 'altitude'],
  ['heartrate', 'heart_rate'],
  ['cadence', 'cadence'],
  ['watts', 'power'],
  ['velocity_smooth', 'speed'],
  ['temp', 'temperature'],
]

/**
 * The file's samples as API streams, aligned with `time` (whole seconds after `start`); a sample without a
 * value holds null. A stream only when some sample has its value; null when none has a value or a position.
 */
export const stravaStreamsFromSamples = (
  start: Date,
  samples: ActivitySample[],
): StravaStreamsResponse | null => {
  const streams: StravaStreamsResponse = {
    time: stream(
      'time',
      samples.map((s) => Math.round((s.time.getTime() - start.getTime()) / 1000)),
    ),
  }
  if (samples.some((s) => positionOf(s) !== null)) {
    streams.latlng = stream('latlng', samples.map(positionOf) as unknown as LatLng[])
  }
  for (const [key, field] of STREAM_FIELDS) {
    if (!samples.some((s) => s[field] !== undefined)) continue
    streams[key] = stream(key, samples.map((s) => s[field] ?? null) as unknown as number[])
  }
  return Object.keys(streams).length > 1 ? streams : null
}

const existing = async (ctx: ArchiveImportContext, rows: StravaArchiveRow[]) =>
  ctx.deps.db.findActivityTrackStates(ctx.user, SOURCE, rows.map(externalIdOf))

const liveness = (state: ActivityTrackState | undefined) =>
  state === undefined ? undefined : state.deleted ? 'deleted' : 'live'

/** A live activity whose route is only the simplified outline (e.g. from the track backfill), which its file can replace. */
const hasCoarseRoute = (state: ActivityTrackState | undefined): state is ActivityTrackState =>
  state !== undefined && !state.deleted && state.track === 'approximate'

/** A coarse route its file has not been found to lack a route for. */
const routeReplaceable = (state: ActivityTrackState | undefined): state is ActivityTrackState =>
  hasCoarseRoute(state) && !state.route_checked

/**
 * A live activity stored without its file's samples, e.g. imported from activities.csv alone because its file
 * did not arrive; its file adds them.
 */
const lacksSamples = (state: ActivityTrackState | undefined): state is ActivityTrackState =>
  state !== undefined && !state.deleted && state.track !== 'full' && !state.detail

const improvable = (state: ActivityTrackState | undefined): state is ActivityTrackState =>
  routeReplaceable(state) || lacksSamples(state)

/** How a row is settled without its file; null while the file is needed. */
const settledWithoutFile = (state: ActivityTrackState | undefined): FileOutcome | null =>
  improvable(state) ? null : existingOutcome(liveness(state))

/** Writes the streams onto the stored activity, with times counted from its stored start; says whether a track was. */
const writeOnto = async (
  ctx: ArchiveImportContext,
  state: ActivityTrackState,
  streams: StravaStreamsResponse,
): Promise<boolean> => {
  const span = { end: state.end_time ?? state.start_time, start: state.start_time }
  const { track } = await writeStravaStreams(
    ctx.user,
    { activityId: state.activity_id, ...span },
    streams,
    ctx.deps.strava,
  )
  ctx.deps.onActivityMutated?.(ctx.user, '*', span.start, span.end)
  return track
}

const ROUTE_UPDATED = 'Route updated to full resolution from the archive'

const updated = (state: ActivityTrackState, message: string): FileOutcome => ({
  activity_id: state.activity_id,
  message,
  outcome: 'updated',
})

const noActivity = (path: string): FileOutcome => ({ message: `No activity in ${path}`, outcome: 'skipped' })

/** Replaces the coarse route of an activity that has its samples; one whose file makes no route stays as it is. */
const replaceRoute = async (
  ctx: ArchiveImportContext,
  state: ActivityTrackState,
  streams: StravaStreamsResponse | null,
): Promise<FileOutcome> =>
  streams?.latlng && (await writeOnto(ctx, state, streams))
    ? updated(state, ROUTE_UPDATED)
    : { message: 'The file has no route either', outcome: 'duplicate' }

/** Adds the samples to an activity that lacked them, replacing its coarse route where the file makes one. */
const addSamples = async (
  ctx: ArchiveImportContext,
  state: ActivityTrackState,
  streams: StravaStreamsResponse | null,
): Promise<FileOutcome> => {
  if (!streams) return { message: 'The file has no samples either', outcome: 'duplicate' }
  const track = await writeOnto(ctx, state, streams)
  return updated(
    state,
    hasCoarseRoute(state) && track ? ROUTE_UPDATED : 'Samples added from its file in the archive',
  )
}

interface ArchiveFile {
  path: string
  read: () => Promise<ParsedActivityFile | null>
}

/**
 * Writes the file's samples onto the stored activity: all of them where it has none, else only to replace its
 * coarse route. The row itself stays as it is; one that lacked its samples is marked as read, and one whose
 * coarse route the file could not replace is marked `route_checked`, so the file is not asked for again.
 */
const upgrade = async (
  ctx: ArchiveImportContext,
  state: ActivityTrackState,
  file: ArchiveFile,
): Promise<FileOutcome> => {
  try {
    const parsed = await file.read()
    const streams = parsed ? stravaStreamsFromSamples(state.start_time, parsed.samples) : null
    const outcome = !parsed
      ? noActivity(file.path)
      : lacksSamples(state)
        ? await addSamples(ctx, state, streams)
        : await replaceRoute(ctx, state, streams)
    if (lacksSamples(state)) await ctx.deps.db.markActivityDetailSynced(ctx.user, state.activity_id)
    if (parsed && hasCoarseRoute(state) && outcome.message !== ROUTE_UPDATED) {
      await ctx.deps.db.mergeActivityData(ctx.user, state.activity_id, { route_checked: true })
    }
    return outcome
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

const store = async (
  ctx: ArchiveImportContext,
  row: StravaArchiveRow,
  file: ParsedActivityFile | null,
): Promise<FileOutcome> => {
  const activity = stravaActivityFromArchive(row, file)
  if (!activity) {
    return { message: `Unrecognised Activity Date: "${row.activity_date ?? ''}"`, outcome: 'failed' }
  }
  const streams = file ? stravaStreamsFromSamples(new Date(activity.start_date), file.samples) : null
  const result = await processStravaActivity(ctx.user, activity, streams, ctx.deps.strava)
  if (!result) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  if (file) await ctx.deps.db.markActivityDetailSynced(ctx.user, result.activity_id)
  ctx.deps.onActivityMutated?.(ctx.user, '*', result.start_time, result.end_time)
  return { activity_id: result.activity_id, outcome: 'imported' }
}

/**
 * Imports one row (with its file, if any) unless it is in Aurboda already; one there without its samples, or
 * with a coarse route, gets them from the file instead.
 */
const importRow = async (
  ctx: ArchiveImportContext,
  row: StravaArchiveRow,
  file: ArchiveFile | null,
): Promise<FileOutcome> => {
  const state = (await existing(ctx, [row])).get(externalIdOf(row))
  if (file && improvable(state)) return upgrade(ctx, state, file)
  const known = existingOutcome(liveness(state))
  if (known) return known
  try {
    const parsed = file ? await file.read() : null
    if (file && !parsed) return noActivity(file.path)
    return await store(ctx, row, parsed)
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

const FILE_NOT_SENT = 'Imported from activities.csv without its file; choose the archive again to add it'

export const stravaAdapter: ArchiveImportAdapter = {
  /** A row no file settled is imported from activities.csv alone, whether it names a file or not. */
  complete: async (ctx, limit) => {
    const indexed = await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id, limit)
    const pending = indexed.flatMap((item) => {
      const row = rowOf(item)
      return row ? [{ key: item.key, row }] : []
    })
    const states = await existing(
      ctx,
      pending.map(({ row }) => row),
    )
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [
      ...indexed.flatMap((item) =>
        rowOf(item)
          ? []
          : [{ key: item.key, message: 'Not a row of activities.csv', outcome: 'skipped' as const }],
      ),
      ...pending.flatMap(({ key, row }) => {
        const known = existingOutcome(liveness(states.get(externalIdOf(row))))
        return known ? [{ key, ...known }] : []
      }),
    ])
    for (const { key, row } of pending) {
      if (states.has(externalIdOf(row))) continue
      const outcome = await importRow(ctx, row, null)
      await settle(
        ctx,
        key,
        row.file && outcome.outcome === 'imported' ? { ...outcome, message: FILE_NOT_SENT } : outcome,
      )
    }
  },

  importItem: async (ctx, path, bytes) => {
    const key = stravaItemKey(path)
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, key)
    const row = item ? rowOf(item) : null
    if (!item || !row) {
      return settle(ctx, key, { message: 'Not listed in activities.csv', outcome: 'skipped' })
    }
    if (item.outcome !== 'indexed') return unchanged(item)
    return settle(
      ctx,
      key,
      await importRow(ctx, row, { path, read: () => parseActivityFileBytes(bytes, path) }),
    )
  },

  ingestIndex: async (ctx, _path, bytes) => {
    let parsed
    try {
      parsed = parseStravaActivitiesCsv(new TextDecoder().decode(bytes))
    } catch (error) {
      return { message: errorMessage(error), outcome: 'failed' }
    }
    await ctx.deps.db.upsertIndexItems(
      ctx.user,
      ctx.run.id,
      parsed.rows.map((row) => ({ data: row, key: stravaRowKey(row) })),
    )
    if (parsed.warnings.length > 0) {
      await ctx.deps.db.updateRun(ctx.user, ctx.run.id, {
        warnings: [...new Set([...ctx.run.warnings, ...parsed.warnings])],
      })
    }
    return { message: `${parsed.rows.length} activities listed`, outcome: 'indexed' }
  },

  neededItems: async (ctx, paths) => {
    const pathByKey = new Map(paths.map((path) => [stravaItemKey(path), path]))
    const items = await ctx.deps.db.getItems(ctx.user, ctx.run.id, [...pathByKey.keys()])
    const indexed = items.flatMap((item) => {
      const row = item.outcome === 'indexed' ? rowOf(item) : null
      return row ? [{ key: item.key, row }] : []
    })
    const states = await existing(
      ctx,
      indexed.map(({ row }) => row),
    )
    const settled = indexed.flatMap(({ key, row }) => {
      const known = settledWithoutFile(states.get(externalIdOf(row)))
      return known ? [{ key, ...known }] : []
    })
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, settled)
    const settledKeys = new Set(settled.map(({ key }) => key))
    const neededKeys = new Set(indexed.flatMap(({ key }) => (settledKeys.has(key) ? [] : [key])))
    return [...pathByKey].flatMap(([key, path]) => (neededKeys.has(key) ? [path] : []))
  },
}
