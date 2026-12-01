import type { ArchiveImportItemRecord } from '../../db/index.ts'
import type { Activity } from '../../db/types.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { activityTrackSources, gpsPrecedenceSpan } from '../../integrations/gps-precedence.ts'
import { buildTrack } from '../tracks.ts'
import { describeJson, parseExportJson } from './garmin-export.ts'
import { attempt, errorMessage, existingOutcome, settle, tallied, unchanged } from './outcomes.ts'
import {
  parsePolarSleepResults,
  parsePolarTrainingSession,
  polarDaySteps,
  polarFitnessTestVo2Max,
  polarRouteLocations,
  type PolarSeriesMetric,
  type PolarSession,
  polarSessionIdFromPath,
  type PolarSleepNight,
  polarWeights,
} from './polar-export.ts'

const SOURCE = 'polar'

type State = 'live' | 'deleted' | undefined

const fileNameOf = (path: string): string => path.split('/').at(-1) ?? path

type PolarFileKind = 'session' | 'day' | 'calendar' | 'fitness_test'

const FILE_KINDS: [RegExp, PolarFileKind][] = [
  [/^training-session_/i, 'session'],
  [/^activity-\d{4}-\d{2}-\d{2}-/i, 'day'],
  [/^calendar-items-/i, 'calendar'],
  [/^fitness-test-results-/i, 'fitness_test'],
]

const fileKind = (path: string): PolarFileKind | null =>
  FILE_KINDS.find(([pattern]) => pattern.test(fileNameOf(path)))?.[1] ?? null

const sessionExternalId = (id: string): string => `polar-training-session-${id}`
const sleepExternalId = (night: string): string => `polar-sleep-${night}`
const sleepKey = (night: string): string => `sleep:${night}`

const SERIES_LABELS: Record<PolarSeriesMetric, string> = {
  cadence: 'cadence samples',
  elevation: 'elevation samples',
  heart_rate: 'heart rate samples',
  speed: 'speed samples',
}

const activityState = async (ctx: ArchiveImportContext, externalId: string): Promise<State> =>
  (await ctx.deps.db.findActivityStates(ctx.user, SOURCE, [externalId])).get(externalId)

interface StoreSteps {
  /**
   * Writes what needs no activity id, before the row: if it throws, no row exists, so the failed item is imported
   * again whole (these writes count what is there already). Answers the outcome's message.
   */
  before?: () => Promise<string | undefined>
  /** Writes what belongs to the stored row. */
  after?: (id: string) => Promise<void>
}

/**
 * Stores the activity unless Aurboda has it: under its own id (live, or deleted here), or as an equivalent activity
 * of any source.
 */
const storeActivity = async (
  ctx: ArchiveImportContext,
  activity: Activity & { external_id: string; end_time: Date },
  state: State,
  { after, before }: StoreSteps = {},
): Promise<FileOutcome> => {
  const known = existingOutcome(state)
  if (known) return known
  const equivalent = await ctx.deps.polar.findEquivalentActivity(ctx.user, activity)
  if (equivalent) {
    return {
      activity_id: equivalent.id,
      message: `Already in Aurboda from ${equivalent.source}`,
      outcome: 'duplicate',
    }
  }
  const message = await before?.()
  const id = await ctx.deps.polar.insertActivity(ctx.user, activity)
  if (!id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  await after?.(id)
  ctx.deps.onActivityMutated?.(ctx.user, '*', activity.start_time, activity.end_time)
  return { activity_id: id, message, outcome: 'imported' }
}

/** The locations of the route, superseding passive tracking in the activity's span; answers how many were new. */
const writeLocations = async (ctx: ArchiveImportContext, session: PolarSession): Promise<number> => {
  const locations = polarRouteLocations(session.route)
  if (locations.length === 0) return 0
  const span = gpsPrecedenceSpan(locations, { end: session.end, start: session.start })
  if (span) {
    await ctx.deps.polar.softDeleteSupersededLocations(ctx.user, activityTrackSources, span.start, span.end)
  }
  return ctx.deps.polar.insertLocations(ctx.user, locations)
}

const writeTrack = async (ctx: ArchiveImportContext, id: string, session: PolarSession): Promise<void> => {
  const track = buildTrack(session.route, session.start)
  if (!track) return
  await ctx.deps.polar.upsertActivityTrack(ctx.user, {
    activity_id: id,
    ewkt: track.ewkt,
    full_resolution: true,
    source: SOURCE,
  })
  ctx.deps.polar.onTrackWritten?.(ctx.user, id)
}

/** The session's samples and locations; answers what was written. */
const writeSessionSamples = async (ctx: ArchiveImportContext, session: PolarSession): Promise<string> => {
  const written: string[] = []
  for (const { metric, points } of session.series) {
    const counts = await ctx.deps.polar.insertTimeSeriesSkippingEqual(ctx.user, points)
    if (counts.written > 0) written.push(`${counts.written} ${SERIES_LABELS[metric]}`)
  }
  const locations = await writeLocations(ctx, session)
  if (locations > 0) written.push(`${locations} locations`)
  return written.length > 0 ? `${session.title} imported; ${written.join(', ')}` : `${session.title} imported`
}

const importSession = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const parsed = parsePolarTrainingSession(json)
  if (!parsed) return { message: `Not a Polar training session: ${describeJson(json)}`, outcome: 'skipped' }
  if ('skipped' in parsed) return { message: parsed.skipped, outcome: 'skipped' }
  const { session } = parsed
  const id = session.session_id ?? polarSessionIdFromPath(path)
  if (!id) return { message: 'No training session id', outcome: 'skipped' }
  const activity = {
    activity_type: session.activity_type,
    data: { ...session.data, polar_session_id: id },
    end_time: session.end,
    external_id: sessionExternalId(id),
    source: SOURCE,
    start_time: session.start,
    title: session.title,
  } satisfies Activity
  return storeActivity(ctx, activity, await activityState(ctx, activity.external_id), {
    after: (activityId) => writeTrack(ctx, activityId, session),
    before: () => writeSessionSamples(ctx, session),
  })
}

const importDay = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const timezone = await ctx.deps.polar.getUserTimezone(ctx.user)
  const day = polarDaySteps(json, timezone)
  if (!day) return { message: `Not a Polar activity day: ${describeJson(json)}`, outcome: 'skipped' }
  if (day.samples === 0) return { message: 'No step samples', outcome: 'skipped' }
  if (day.untimed === day.samples) return { message: 'No step samples with a time', outcome: 'skipped' }
  if (day.points.length === 0) return { message: 'No steps recorded', outcome: 'skipped' }
  const counts = await ctx.deps.polar.writeCumulativeImport(ctx.user, SOURCE, day.points, timezone, {
    replace_own_days: [day.date],
  })
  const note = day.untimed > 0 ? `${day.untimed} step samples without a time left out` : undefined
  return tallied([{ label: 'step samples', note, ...counts }])
}

const importCalendar = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const weights = polarWeights(json)
  if (!weights) return { message: `No weights list: ${describeJson(json)}`, outcome: 'skipped' }
  if (weights.length === 0) return { message: 'No weights', outcome: 'skipped' }
  return tallied([
    { label: 'weights', ...(await ctx.deps.polar.insertTimeSeriesSkippingEqual(ctx.user, weights)) },
  ])
}

const importFitnessTest = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const point = polarFitnessTestVo2Max(parseExportJson(bytes))
  if (!point) return { message: 'No fitness test result', outcome: 'skipped' }
  return tallied([
    { label: 'VO2max results', ...(await ctx.deps.polar.insertTimeSeriesSkippingEqual(ctx.user, [point])) },
  ])
}

const importFile = (ctx: ArchiveImportContext, path: string, bytes: Uint8Array): Promise<FileOutcome> => {
  switch (fileKind(path)) {
    case 'session':
      return importSession(ctx, path, bytes)
    case 'day':
      return importDay(ctx, bytes)
    case 'calendar':
      return importCalendar(ctx, bytes)
    case 'fitness_test':
      return importFitnessTest(ctx, bytes)
    default:
      return Promise.resolve({ message: 'Not a file this import reads', outcome: 'skipped' })
  }
}

const isNight = (data: unknown): data is PolarSleepNight =>
  typeof data === 'object' &&
  data !== null &&
  typeof (data as PolarSleepNight).night === 'string' &&
  typeof (data as PolarSleepNight).start === 'string' &&
  typeof (data as PolarSleepNight).end === 'string' &&
  Array.isArray((data as PolarSleepNight).stages)

const nightOf = (item: ArchiveImportItemRecord): PolarSleepNight | null =>
  isNight(item.data) ? item.data : null

const importNight = (
  ctx: ArchiveImportContext,
  night: PolarSleepNight,
  state: State,
): Promise<FileOutcome> => {
  const { end, night: date, stages, start, ...rest } = night
  const activity = {
    activity_type: 'sleep',
    data: { ...rest, ...(stages.length > 0 ? { stages } : {}) },
    end_time: new Date(end),
    external_id: sleepExternalId(date),
    source: SOURCE,
    start_time: new Date(start),
    title: 'Sleep',
  } satisfies Activity
  return storeActivity(ctx, activity, state)
}

export const polarAdapter: ArchiveImportAdapter = {
  /** Each night of the sleep results becomes a `polar` sleep, unless Aurboda has it. */
  complete: async (ctx, limit) => {
    const indexed = await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id, limit)
    const nights = indexed.flatMap((item) => {
      const night = nightOf(item)
      return night ? [{ key: item.key, night }] : []
    })
    await ctx.deps.db.setItemOutcomes(
      ctx.user,
      ctx.run.id,
      indexed.flatMap((item) =>
        nightOf(item)
          ? []
          : [{ key: item.key, message: 'Not a night of the sleep results', outcome: 'skipped' as const }],
      ),
    )
    const states = await ctx.deps.db.findActivityStates(
      ctx.user,
      SOURCE,
      nights.map(({ night }) => sleepExternalId(night.night)),
    )
    for (const { key, night } of nights) {
      const state = states.get(sleepExternalId(night.night))
      await settle(ctx, key, await attempt(() => importNight(ctx, night, state)))
    }
  },

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, path, await attempt(() => importFile(ctx, path, bytes)))
  },

  /** Every night of the sleep results, listed to be settled at complete. */
  ingestIndex: async (ctx, _path, bytes) => {
    let parsed
    try {
      parsed = parsePolarSleepResults(parseExportJson(bytes))
    } catch (error) {
      return { message: errorMessage(error), outcome: 'failed' }
    }
    if (!parsed) return { message: 'Not a list of nights', outcome: 'failed' }
    await ctx.deps.db.upsertIndexItems(
      ctx.user,
      ctx.run.id,
      parsed.nights.map((night) => ({ data: night, key: sleepKey(night.night) })),
    )
    const leftOut = parsed.left_out > 0 ? `; ${parsed.left_out} without a start and end left out` : ''
    return { message: `${parsed.nights.length} nights listed${leftOut}`, outcome: 'indexed' }
  },

  /**
   * A training session file is not needed when the session its name carries is in Aurboda already (or deleted
   * here); it is settled now. Every other file is needed.
   */
  neededItems: async (ctx, paths) => {
    const ids = new Map(
      paths.flatMap((path) => {
        const id = fileKind(path) === 'session' ? polarSessionIdFromPath(path) : null
        return id === null ? [] : [[path, sessionExternalId(id)] as const]
      }),
    )
    const states = await ctx.deps.db.findActivityStates(ctx.user, SOURCE, [...new Set(ids.values())])
    const settled = [...ids].flatMap(([path, externalId]) => {
      const known = existingOutcome(states.get(externalId))
      return known ? [{ key: path, ...known }] : []
    })
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, settled)
    const settledPaths = new Set(settled.map(({ key }) => key))
    return paths.filter((path) => !settledPaths.has(path))
  },
}
