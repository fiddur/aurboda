import type { ArchiveImportItemRecord } from '../../db/index.ts'
import type {
  StravaDetailedActivity,
  StravaStream,
  StravaStreamsResponse,
} from '../../integrations/strava/types.ts'
import type { ActivitySample, ParsedActivityFile } from '../activity-files/parse.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { processStravaActivity } from '../../integrations/strava/process.ts'
import { parseActivityFileBytes } from '../activity-files/parse.ts'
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

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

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
    manual: !file,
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
 * value holds null. A stream only when some sample has its value; null when there are no samples.
 */
export const stravaStreamsFromSamples = (
  start: Date,
  samples: ActivitySample[],
): StravaStreamsResponse | null => {
  if (samples.length === 0) return null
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
  return streams
}

const settle = async (ctx: ArchiveImportContext, key: string, outcome: FileOutcome): Promise<FileOutcome> => {
  await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [{ key, ...outcome }])
  return outcome
}

const existing = async (ctx: ArchiveImportContext, rows: StravaArchiveRow[]) =>
  ctx.deps.db.findActivityStates(ctx.user, SOURCE, rows.map(externalIdOf))

const existingOutcome = (state: 'live' | 'deleted' | undefined): FileOutcome | null => {
  if (state === 'live') return { message: 'Already in Aurboda', outcome: 'duplicate' }
  if (state === 'deleted') return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  return null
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
  ctx.deps.onActivityMutated?.(ctx.user, '*', result.start_time, result.end_time)
  return { activity_id: result.activity_id, outcome: 'imported' }
}

/** Imports one row (with its file, read by `readFile`) unless it is in Aurboda already. */
const importRow = async (
  ctx: ArchiveImportContext,
  row: StravaArchiveRow,
  readFile: (() => ParsedActivityFile | null) | null,
  fileName?: string,
): Promise<FileOutcome> => {
  const known = existingOutcome((await existing(ctx, [row])).get(externalIdOf(row)))
  if (known) return known
  try {
    const file = readFile ? readFile() : null
    if (readFile && !file) return { message: `No activity in ${fileName}`, outcome: 'skipped' }
    return await store(ctx, row, file)
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

const unchanged = (item: ArchiveImportItemRecord): FileOutcome => ({
  activity_id: item.activity_id ?? undefined,
  message: item.message ?? undefined,
  outcome: item.outcome,
})

export const stravaAdapter: ArchiveImportAdapter = {
  complete: async (ctx) => {
    const pending = (await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id)).flatMap((item) => {
      const row = rowOf(item)
      return row ? [{ key: item.key, row }] : []
    })
    const withoutFile = pending.filter(({ row }) => !row.file)
    const states = await existing(
      ctx,
      withoutFile.map(({ row }) => row),
    )
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [
      ...pending.flatMap(({ key, row }) =>
        row.file
          ? [{ key, message: 'File not in the archive, or not sent', outcome: 'skipped' as const }]
          : [],
      ),
      ...withoutFile.flatMap(({ key, row }) => {
        const known = existingOutcome(states.get(externalIdOf(row)))
        return known ? [{ key, ...known }] : []
      }),
    ])
    for (const { key, row } of withoutFile) {
      if (states.has(externalIdOf(row))) continue
      await settle(ctx, key, await importRow(ctx, row, null))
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
    return settle(ctx, key, await importRow(ctx, row, () => parseActivityFileBytes(bytes, path), path))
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
      const known = existingOutcome(states.get(externalIdOf(row)))
      return known ? [{ key, ...known }] : []
    })
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, settled)
    const settledKeys = new Set(settled.map(({ key }) => key))
    const neededKeys = new Set(indexed.flatMap(({ key }) => (settledKeys.has(key) ? [] : [key])))
    return [...pathByKey].flatMap(([key, path]) => (neededKeys.has(key) ? [path] : []))
  },
}
