import { archivePartBasePath, exerciseTypeNames, isExerciseActivityType } from '@aurboda/api-spec'

import type { ArchiveImportItemRecord, ImportWriteCounts, Location, TimeSeriesPoint } from '../../db/index.ts'
import type { Activity } from '../../db/types.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { maxOf, minOf } from '../numeric-extremes.ts'
import { buildTrack } from '../tracks.ts'
import { describeJson, parseExportJson } from './garmin-export.ts'
import {
  fitActivityType,
  type FitDataPoint,
  fitSleepStages,
  parseFitDataFile,
  parseFitSession,
} from './google-fit.ts'
import {
  type HealthCsv,
  type HealthExercise,
  healthExerciseData,
  healthExerciseType,
  healthFileKind,
  type HealthIndexEntry,
  healthIndexKind,
  type HealthMetricKind,
  healthMetricSpecs,
  type HealthSleep,
  type HealthSleepScore,
  healthSleepStages,
  parseHealthGpsCsv,
  parseHealthIndexCsv,
  parseHealthMetricCsv,
  readHealthCsv,
} from './google-health.ts'
import { errorMessage, existingOutcome, settle, unchanged } from './outcomes.ts'

const HEALTH = 'google_health'
const FIT = 'google_fit'
const LOCATION_BATCH_SIZE = 5000
const TRACKS_PER_FILE = 200
const TRACK_TYPES = ['exercise', ...exerciseTypeNames]

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const attempt = async (run: () => Promise<FileOutcome>): Promise<FileOutcome> => {
  try {
    return await run()
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

interface Tally extends ImportWriteCounts {
  label: string
  note?: string
}

/** `<n> <what> imported, <m> already in Aurboda` for each kind of data, and the outcome they add up to. */
const tallied = (tallies: Tally[]): FileOutcome => {
  const written = tallies.reduce((sum, t) => sum + t.written, 0)
  const already = tallies.reduce((sum, t) => sum + t.already, 0)
  return {
    message: tallies
      .map(
        (t) =>
          `${t.written} ${t.label} imported, ${t.already} already in Aurboda${t.note ? `; ${t.note}` : ''}`,
      )
      .join('; '),
    outcome: written > 0 ? 'imported' : already > 0 ? 'duplicate' : 'skipped',
  }
}

/** Locations are stored once per source and time; one there already counts as such. */
const writeLocations = async (
  ctx: ArchiveImportContext,
  locations: Location[],
): Promise<ImportWriteCounts> => {
  let written = 0
  for (let i = 0; i < locations.length; i += LOCATION_BATCH_SIZE) {
    written += await ctx.deps.google.insertLocations(ctx.user, locations.slice(i, i + LOCATION_BATCH_SIZE))
  }
  return { already: locations.length - written, written }
}

const writePoints = async (
  ctx: ArchiveImportContext,
  source: typeof HEALTH | typeof FIT,
  points: TimeSeriesPoint[],
  cumulative: boolean,
): Promise<ImportWriteCounts> => {
  if (!cumulative) return ctx.deps.google.insertTimeSeriesSkippingEqual(ctx.user, points)
  const timezone = await ctx.deps.google.getUserTimezone(ctx.user)
  return ctx.deps.google.writeCumulativeImport(ctx.user, source, points, timezone)
}

const noRows = (csv: HealthCsv): FileOutcome => ({
  message: `No usable rows; the header is ${csv.header.join(',') || 'empty'}`,
  outcome: 'skipped',
})

const importHealthFile = async (
  ctx: ArchiveImportContext,
  kind: HealthMetricKind | 'gps',
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const csv = readHealthCsv(decode(bytes))
  if (kind === 'gps') {
    const locations = parseHealthGpsCsv(csv)
    if (locations.length === 0) return noRows(csv)
    return tallied([{ label: 'locations', ...(await writeLocations(ctx, locations)) }])
  }
  const spec = healthMetricSpecs[kind]
  const points = parseHealthMetricCsv(kind, csv)
  if (points.length === 0) return noRows(csv)
  return tallied([{ label: spec.label, ...(await writePoints(ctx, HEALTH, points, spec.cumulative)) }])
}

const pointsOf = (points: FitDataPoint[], metric: string): TimeSeriesPoint[] =>
  points.flatMap((point): TimeSeriesPoint[] => {
    const value = point.values[0]
    return Number.isFinite(value) && value > 0 ? [{ metric, source: FIT, time: point.time, value }] : []
  })

const locationsOf = (points: FitDataPoint[]): Location[] =>
  points.flatMap(({ time, values: [lat, lon, accuracy, altitude] }): Location[] => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return []
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return []
    return [
      {
        accuracy: Number.isFinite(accuracy) ? accuracy : undefined,
        altitude: Number.isFinite(altitude) ? altitude : undefined,
        lat,
        lon,
        source: FIT,
        time,
      },
    ]
  })

/**
 * The `source` locations stored in the activity's span as its track, when there are at least two; answers whether
 * one was written.
 */
const writeTrack = async (
  ctx: ArchiveImportContext,
  source: typeof HEALTH | typeof FIT,
  activity: { id: string; start_time: Date; end_time: Date },
): Promise<boolean> => {
  const written = await ctx.deps.google.rebuildActivityTrack(
    ctx.user,
    { activity_id: activity.id, end: activity.end_time, source, start: activity.start_time },
    (fixes) =>
      buildTrack(
        fixes.map((fix) => ({ alt: fix.altitude, lat: fix.lat, lon: fix.lon, time: fix.time })),
        activity.start_time,
      )?.ewkt ?? null,
  )
  if (written) ctx.deps.google.onTrackWritten?.(ctx.user, activity.id)
  return written
}

/**
 * The tracks of the Google Fit workouts in the time range of these locations that lack some of the locations stored
 * in their span, rebuilt from all of them: a session imported before its locations gets its track here, and one
 * whose locations come in several files gets each file's.
 */
const updateFitTracks = async (
  ctx: ArchiveImportContext,
  locations: Location[],
): Promise<string | undefined> => {
  const times = locations.map((location) => location.time.getTime())
  const start = minOf(times)
  const end = maxOf(times)
  if (start === undefined || end === undefined) return undefined
  const activities = await ctx.deps.google.findActivitiesMissingTrackPoints(
    ctx.user,
    FIT,
    { end: new Date(end), start: new Date(start) },
    { limit: TRACKS_PER_FILE + 1, types: TRACK_TYPES },
  )
  let written = 0
  for (const activity of activities.slice(0, TRACKS_PER_FILE)) {
    if (await writeTrack(ctx, FIT, activity)) written++
  }
  if (activities.length > TRACKS_PER_FILE) {
    return `${written} activity tracks written (at most ${TRACKS_PER_FILE} per file: more activities in its time range were left without theirs)`
  }
  return written > 0 ? `${written} activity tracks written` : undefined
}

const writeFitLocations = async (
  ctx: ArchiveImportContext,
  points: FitDataPoint[],
): Promise<ImportWriteCounts & { note?: string }> => {
  const locations = locationsOf(points)
  const counts = await writeLocations(ctx, locations)
  return { ...counts, note: await updateFitTracks(ctx, locations) }
}

interface FitStream {
  type: string
  label: string
  write: (ctx: ArchiveImportContext, points: FitDataPoint[]) => Promise<ImportWriteCounts & { note?: string }>
}

const FIT_STREAMS: FitStream[] = [
  {
    label: 'heart rate samples',
    type: 'com.google.heart_rate.bpm',
    write: (ctx, points) => writePoints(ctx, FIT, pointsOf(points, 'heart_rate'), false),
  },
  {
    label: 'locations',
    type: 'com.google.location.sample',
    write: writeFitLocations,
  },
  {
    label: 'step samples',
    type: 'com.google.step_count.delta',
    write: (ctx, points) => writePoints(ctx, FIT, pointsOf(points, 'steps'), true),
  },
  {
    label: 'distance samples',
    type: 'com.google.distance.delta',
    write: (ctx, points) => writePoints(ctx, FIT, pointsOf(points, 'distance'), true),
  },
  {
    label: 'weights',
    type: 'com.google.weight',
    write: (ctx, points) => writePoints(ctx, FIT, pointsOf(points, 'weight'), false),
  },
]

/** One file, or one part of a file, of `Fit/All Data/`: each data point by its type; types not read are left out. */
const importFitData = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const file = parseFitDataFile(json)
  if (!file) return { message: `Not a Google Fit data file: ${describeJson(json)}`, outcome: 'skipped' }
  const tallies: Tally[] = []
  for (const stream of FIT_STREAMS) {
    const points = file.points.filter((point) => point.type === stream.type)
    if (points.length > 0) tallies.push({ label: stream.label, ...(await stream.write(ctx, points)) })
  }
  if (tallies.length === 0) {
    const types = [...new Set(file.points.map((point) => point.type))].join(', ') || 'none'
    return {
      message: `No data points this import reads in ${file.data_source} (types: ${types})`,
      outcome: 'skipped',
    }
  }
  return tallied(tallies)
}

/**
 * Stores the activity unless Aurboda has it: under its own id (live, or deleted here), or as an equivalent session
 * of any source. `after` writes what belongs to it once it is stored.
 */
const storeActivity = async (
  ctx: ArchiveImportContext,
  activity: Activity & { external_id: string; end_time: Date },
  state: 'live' | 'deleted' | undefined,
  after?: (id: string) => Promise<void>,
): Promise<FileOutcome> => {
  const known = existingOutcome(state)
  if (known) return known
  const equivalent = await ctx.deps.google.findEquivalentActivity(ctx.user, activity)
  if (equivalent) {
    return {
      activity_id: equivalent.id,
      message: `Already in Aurboda from ${equivalent.source}`,
      outcome: 'duplicate',
    }
  }
  const id = await ctx.deps.google.insertActivity(ctx.user, activity)
  if (!id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  await after?.(id)
  ctx.deps.onActivityMutated?.(ctx.user, '*', activity.start_time, activity.end_time)
  return { activity_id: id, outcome: 'imported' }
}

const activityState = async (ctx: ArchiveImportContext, source: string, externalId: string) =>
  (await ctx.deps.db.findActivityStates(ctx.user, source, [externalId])).get(externalId)

const definedOnly = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))

/** One file of `Fit/All Sessions/` as a `google_fit` activity; a sleep's segments become its stages. */
const importFitSession = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const session = parseFitSession(json)
  if (!session) return { message: `Not a Google Fit session: ${describeJson(json)}`, outcome: 'skipped' }
  if (session.activity.toLowerCase() === 'sleep.awake') {
    return { message: 'An awake period, not an activity', outcome: 'skipped' }
  }
  const type = fitActivityType(session.activity)
  const stages = type === 'sleep' ? fitSleepStages(session.segments) : []
  const activity = {
    activity_type: type,
    data: definedOnly({
      calories: session.calories,
      description: session.description,
      distance: session.distance,
      origin_app: session.origin_app,
      stages: stages.length > 0 ? stages : undefined,
      steps: session.steps,
    }),
    end_time: session.end,
    external_id: `google-fit-session-${session.start.getTime()}-${session.activity}`,
    source: FIT,
    start_time: session.start,
    title: session.name ?? type,
  } satisfies Activity
  return storeActivity(ctx, activity, await activityState(ctx, FIT, activity.external_id), async (id) => {
    if (isExerciseActivityType(type)) {
      await writeTrack(ctx, FIT, { end_time: activity.end_time, id, start_time: activity.start_time })
    }
  })
}

const isFitSessionPath = (path: string): boolean => /(?:^|\/)Fit\/All Sessions\/[^/]*\.json$/i.test(path)
const isFitDataPath = (path: string): boolean => /(?:^|\/)Fit\/All Data\/[^/]*\.json$/i.test(path)

const entryOf = (item: ArchiveImportItemRecord): HealthIndexEntry =>
  typeof item.data === 'object' && item.data !== null ? (item.data as HealthIndexEntry) : {}

const sleepExternalId = (sleep: HealthSleep): string => `google-health-sleep-${sleep.sleep_id}`
const exerciseExternalId = (exercise: HealthExercise): string =>
  `google-health-exercise-${exercise.exercise_id}`

const externalIdOf = (entry: HealthIndexEntry): string | null =>
  entry.sleep ? sleepExternalId(entry.sleep) : entry.exercise ? exerciseExternalId(entry.exercise) : null

const writeScore = async (ctx: ArchiveImportContext, score: HealthSleepScore | undefined): Promise<void> => {
  if (!score || score.overall_score < 0) return
  await ctx.deps.google.insertTimeSeriesSkippingEqual(ctx.user, [
    { metric: 'sleep_score', source: HEALTH, time: new Date(score.time), value: score.overall_score },
  ])
}

const importSleep = async (
  ctx: ArchiveImportContext,
  entry: HealthIndexEntry,
  state: 'live' | 'deleted' | undefined,
): Promise<FileOutcome> => {
  const { sleep } = entry
  if (!sleep) return { message: 'No sleep record for these stages', outcome: 'skipped' }
  const stages = healthSleepStages(entry.stages ?? [])
  const activity = {
    activity_type: 'sleep',
    data: definedOnly({
      data_source: sleep.data_source,
      minutes_asleep: sleep.minutes_asleep,
      minutes_awake: sleep.minutes_awake,
      sleep_type: sleep.sleep_type,
      stages: stages.length > 0 ? stages : undefined,
    }),
    end_time: new Date(sleep.end),
    external_id: sleepExternalId(sleep),
    source: HEALTH,
    start_time: new Date(sleep.start),
    title: 'Sleep',
  } satisfies Activity
  return storeActivity(ctx, activity, state, () => writeScore(ctx, entry.score))
}

const importExercise = (
  ctx: ArchiveImportContext,
  exercise: HealthExercise,
  state: 'live' | 'deleted' | undefined,
): Promise<FileOutcome> => {
  const type = healthExerciseType(exercise.activity_name)
  const activity = {
    activity_type: type,
    data: healthExerciseData(exercise),
    end_time: new Date(exercise.end),
    external_id: exerciseExternalId(exercise),
    source: HEALTH,
    start_time: new Date(exercise.start),
    title: exercise.activity_name.trim() || type,
  } satisfies Activity
  return storeActivity(ctx, activity, state, async (id) => {
    await writeTrack(ctx, HEALTH, { end_time: activity.end_time, id, start_time: activity.start_time })
  })
}

const importEntry = (
  ctx: ArchiveImportContext,
  entry: HealthIndexEntry,
  state: 'live' | 'deleted' | undefined,
): Promise<FileOutcome> => {
  if (entry.exercise) return importExercise(ctx, entry.exercise, state)
  return importSleep(ctx, entry, state)
}

export const googleAdapter: ArchiveImportAdapter = {
  /** Each sleep and exercise of the index becomes a `google_health` activity, unless Aurboda has it. */
  complete: async (ctx, limit) => {
    const indexed = await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id, limit)
    const entries = indexed.map((item) => ({ entry: entryOf(item), key: item.key }))
    const externalIds = entries.flatMap(({ entry }) => externalIdOf(entry) ?? [])
    const states = await ctx.deps.db.findActivityStates(ctx.user, HEALTH, externalIds)
    for (const { entry, key } of entries) {
      const externalId = externalIdOf(entry)
      const state = externalId === null ? undefined : states.get(externalId)
      await settle(ctx, key, await attempt(() => importEntry(ctx, entry, state)))
    }
  },

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    const base = archivePartBasePath(path)
    const kind = healthFileKind(base)
    if (kind) return settle(ctx, path, await attempt(() => importHealthFile(ctx, kind, bytes)))
    if (isFitSessionPath(base)) return settle(ctx, path, await attempt(() => importFitSession(ctx, bytes)))
    if (isFitDataPath(base)) return settle(ctx, path, await attempt(() => importFitData(ctx, bytes)))
    return settle(ctx, path, { message: 'Not a file this import reads', outcome: 'skipped' })
  },

  /** Sleeps, their stages and scores, and exercises; a sleep's pieces come from different files, in any order. */
  ingestIndex: async (ctx, path, bytes) => {
    const kind = healthIndexKind(path)
    if (!kind) return { message: 'Not an index file this import reads', outcome: 'skipped' }
    let entries
    try {
      entries = parseHealthIndexCsv(kind, readHealthCsv(decode(bytes)))
    } catch (error) {
      return { message: errorMessage(error), outcome: 'failed' }
    }
    await ctx.deps.db.mergeIndexItemData(ctx.user, ctx.run.id, entries)
    const what = {
      exercises: 'exercises',
      scores: 'sleep scores',
      sleeps: 'sleeps',
      stages: 'sleeps with stages',
    }
    return { message: `${entries.length} ${what[kind]} listed`, outcome: 'indexed' }
  },

  /** Every file is needed: their paths name no record to look up. */
  neededItems: async (_ctx, paths) => paths,
}
