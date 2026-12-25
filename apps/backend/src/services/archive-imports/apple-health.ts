import { archivePartBasePath, isExerciseActivityType } from '@aurboda/api-spec'
import { createHash } from 'node:crypto'

import type { ArchiveImportItemRecord, Location, TimeSeriesPoint } from '../../db/index.ts'
import type { Activity } from '../../db/types.ts'
import type { ActivitySample } from '../activity-files/types.ts'
import type { TrackPoint } from '../tracks.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { activityTrackSources, gpsPrecedenceSpan } from '../../integrations/gps-precedence.ts'
import { parseActivityFileBytes } from '../activity-files/parse.ts'
import { buildTrack } from '../tracks.ts'
import {
  APPLE_HEALTH_SOURCE,
  attributesOf,
  childrenOf,
  cumulativeMinutePoints,
  type HealthActivity,
  type HealthElement,
  healthMetricSample,
  healthMetricSpecs,
  type HealthMetricSpec,
  healthMindfulSession,
  type HealthSample,
  groupInBedSamples,
  groupSleepSamples,
  healthInBedData,
  healthSleepData,
  healthSleepSample,
  type HealthSleepPeriod,
  type HealthSleepSample,
  healthWorkout,
  MINDFUL_TYPE,
  mergeSleepPeriods,
  readHealthXml,
  shortTypeName,
  SLEEP_GAP_MS,
  SLEEP_TYPE,
  sleepExternalId,
} from './apple-health-export.ts'
import { attempt, existingOutcome, settle, type Tally, unchanged } from './outcomes.ts'

const SOURCE = APPLE_HEALTH_SOURCE

const ROUTE_PATH = /(?:^|\/)workout-routes\/[^/]+\.gpx$/i

/** The most of `export.xml` read in one request; the page sends parts of about 4 MB. */
export const MAX_XML_PART_BYTES = 32 * 1024 * 1024

/** How far a route may start from the start of its workout. */
const ROUTE_MATCH_MS = 10 * 60_000
const LOCATION_INTERVAL_MS = 60_000

/** Longer than any sleep, so the parts of a night are found from any one of them. */
const MAX_SLEEP_MS = 36 * 3_600_000
const MAX_MERGE_ROUNDS = 20

/** Elements under the root with nothing to import: the export's date, the person, and correlations, whose records are at the top level too. */
const SILENT_ELEMENTS = new Set(['@', 'ExportDate', 'Me', 'Correlation', 'Record', 'Workout'])
const NOT_READ_LISTED = 8

const fileNameOf = (path: string): string => path.split('/').at(-1) ?? path

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** A part is keyed on its name and content, so a part sent again under its name answers its first outcome. */
const partKey = (path: string, bytes: Uint8Array): string => `${path}@${sha256(bytes).slice(0, 16)}`

const sleepKey = (period: HealthSleepPeriod): string =>
  `${period.in_bed ? 'in-bed' : 'sleep'}:${new Date(period.start_ms).toISOString()}:${period.source_name}`

interface PartContent {
  series: Map<string, { spec: HealthMetricSpec; samples: HealthSample[] }>
  workouts: HealthActivity[]
  mindful: HealthActivity[]
  sleep: HealthSleepSample[]
  in_bed: HealthSleepSample[]
  unusable: number
  not_read: Map<string, number>
}

const countIn = (counts: Map<string, number>, key: string, n = 1) =>
  counts.set(key, (counts.get(key) ?? 0) + n)

const readMetric = (content: PartContent, record: HealthElement, type: string, spec: HealthMetricSpec) => {
  const sample = healthMetricSample(record, spec)
  const series = content.series.get(type)
  if (!sample) content.unusable++
  else if (series) series.samples.push(sample)
  else content.series.set(type, { samples: [sample], spec })
}

const readSleep = (content: PartContent, record: HealthElement) => {
  const sample = healthSleepSample(record)
  if (!sample) content.unusable++
  else if (sample.in_bed) content.in_bed.push(sample)
  else content.sleep.push(sample)
}

const readMindful = (content: PartContent, record: HealthElement) => {
  const session = healthMindfulSession(record)
  if (session) content.mindful.push(session)
  else content.unusable++
}

const readRecord = (content: PartContent, record: HealthElement) => {
  const type = attributesOf(record).type ?? ''
  const spec = healthMetricSpecs[type]
  if (spec) readMetric(content, record, type, spec)
  else if (type === SLEEP_TYPE) readSleep(content, record)
  else if (type === MINDFUL_TYPE) readMindful(content, record)
  else countIn(content.not_read, shortTypeName(type) || 'Record without a type')
}

/** What a part holds, by what is done with it. */
export const readPart = (root: HealthElement): PartContent => {
  const content: PartContent = {
    in_bed: [],
    mindful: [],
    not_read: new Map(),
    series: new Map(),
    sleep: [],
    unusable: 0,
    workouts: [],
  }
  for (const record of childrenOf(root, 'Record')) readRecord(content, record)
  for (const element of childrenOf(root, 'Workout')) {
    const workout = healthWorkout(element)
    if (workout) content.workouts.push(workout)
    else content.unusable++
  }
  for (const name of Object.keys(root)) {
    if (!SILENT_ELEMENTS.has(name)) countIn(content.not_read, name, childrenOf(root, name).length)
  }
  return content
}

const writeSeries = async (ctx: ArchiveImportContext, content: PartContent): Promise<Tally[]> => {
  const deps = ctx.deps.appleHealth
  const tallies: Tally[] = []
  for (const { samples, spec } of content.series.values()) {
    if (spec.cumulative) {
      const timezone = await deps.getUserTimezone(ctx.user)
      const points = cumulativeMinutePoints(samples.map((sample) => ({ ...sample, metric: spec.metric })))
      tallies.push({
        label: spec.label,
        ...(await deps.writeCumulativeImport(ctx.user, SOURCE, points, timezone, { keep_greater: true })),
      })
    } else {
      const points = samples.map(
        (sample): TimeSeriesPoint => ({
          metric: spec.metric,
          source: SOURCE,
          time: sample.start,
          value: sample.value,
        }),
      )
      tallies.push({ label: spec.label, ...(await deps.insertTimeSeriesSkippingEqual(ctx.user, points)) })
    }
  }
  return tallies
}

interface StoredRow {
  id: string
  start_time: Date
  end_time: Date | null
}

/**
 * A row stored with no length (a workout whose export end was its start) gets the end read since. With a length it
 * can overlap the same workout from another source, which no length did, so supersession is marked again.
 */
const repairEnd = async (
  ctx: ArchiveImportContext,
  activity: Omit<HealthActivity, 'key'>,
  stored: StoredRow | undefined,
): Promise<FileOutcome | null> => {
  if (!stored || activity.end_time <= activity.start_time) return null
  if (stored.end_time && stored.end_time > stored.start_time) return null
  await ctx.deps.appleHealth.updateActivity(ctx.user, stored.id, { end_time: activity.end_time })
  await ctx.deps.appleHealth.materializeSuperseded(ctx.user, stored.start_time)
  ctx.deps.onActivityMutated?.(ctx.user, '*', stored.start_time, activity.end_time)
  return {
    activity_id: stored.id,
    message: `${activity.title}: duration added from the export`,
    outcome: 'updated',
  }
}

/**
 * Stores the activity unless Aurboda has it: under its own id (live, or deleted here), or as an equivalent activity
 * of any source.
 */
const storeActivity = async (
  ctx: ArchiveImportContext,
  activity: Omit<HealthActivity, 'key'>,
  state: 'live' | 'deleted' | undefined,
  stored?: StoredRow,
): Promise<FileOutcome> => {
  if (state === 'live') {
    const repaired = await repairEnd(ctx, activity, stored)
    if (repaired) return repaired
  }
  const known = existingOutcome(state)
  if (known) return known
  const deps = ctx.deps.appleHealth
  const row = {
    activity_type: activity.activity_type,
    data: activity.data,
    end_time: activity.end_time,
    external_id: activity.external_id,
    source: SOURCE,
    start_time: activity.start_time,
    title: activity.title,
  } satisfies Activity
  const equivalent = await deps.findEquivalentActivity(ctx.user, row)
  if (equivalent) {
    return {
      activity_id: equivalent.id,
      message: `Already in Aurboda from ${equivalent.source}`,
      outcome: 'duplicate',
    }
  }
  const id = await deps.insertActivity(ctx.user, row)
  if (!id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  ctx.deps.onActivityMutated?.(ctx.user, '*', row.start_time, row.end_time)
  return { activity_id: id, message: `${row.title} imported`, outcome: 'imported' }
}

interface ActivityCounts {
  imported: number
  updated: number
  already: number
  other: number
}

/**
 * Each workout or mindful session as an item of its own; one settled before in the run is left as it is. An export
 * may list one twice: the copy is counted as in Aurboda and leaves the item to the first. Two that differ only in
 * their end are both stored and share an item, which tells of the last.
 */
const importActivities = async (
  ctx: ArchiveImportContext,
  listed: HealthActivity[],
): Promise<ActivityCounts> => {
  const ids = new Set<string>()
  const activities = listed.filter((a) => !ids.has(a.external_id) && ids.add(a.external_id))
  const counts: ActivityCounts = {
    already: listed.length - activities.length,
    imported: 0,
    other: 0,
    updated: 0,
  }
  if (activities.length === 0) return counts
  const settled = new Map(
    (
      await ctx.deps.db.getItems(
        ctx.user,
        ctx.run.id,
        activities.map((a) => a.key),
      )
    )
      .filter((item) => item.outcome !== 'indexed' && item.outcome !== 'failed')
      .map((item) => [item.key, item]),
  )
  const rows = await ctx.deps.db.findActivityRows(
    ctx.user,
    SOURCE,
    activities.map((a) => a.external_id),
  )
  for (const activity of activities) {
    const before = settled.get(activity.key)
    const row = rows.get(activity.external_id)
    const outcome = before
      ? unchanged(before)
      : await settle(
          ctx,
          activity.key,
          await attempt(() => storeActivity(ctx, activity, row && (row.deleted ? 'deleted' : 'live'), row)),
        )
    if (outcome.outcome === 'imported') counts.imported++
    else if (outcome.outcome === 'updated') counts.updated++
    else if (outcome.outcome === 'duplicate') counts.already++
    else counts.other++
  }
  return counts
}

const activityLine = (label: string, { already, imported, other, updated }: ActivityCounts): string =>
  `${imported} ${label} imported, ${updated > 0 ? `${updated} updated, ` : ''}${already} already in Aurboda${other > 0 ? `, ${other} skipped or failed` : ''}`

const notReadLine = (notRead: Map<string, number>): string | undefined => {
  if (notRead.size === 0) return undefined
  const sorted = [...notRead].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const listed = sorted.slice(0, NOT_READ_LISTED).map(([name, n]) => `${name} (${n})`)
  const more = sorted.length - listed.length
  return `not read: ${listed.join(', ')}${more > 0 ? ` and ${more} more types` : ''}`
}

/** The sleep periods of a part, listed to be stored at complete, when every part of a night has arrived. */
const listSleep = async (
  ctx: ArchiveImportContext,
  periods: HealthSleepPeriod[],
): Promise<HealthSleepPeriod[]> => {
  if (periods.length === 0) return periods
  await ctx.deps.db.upsertIndexItems(
    ctx.user,
    ctx.run.id,
    periods.map((period) => ({ data: period, key: sleepKey(period) })),
  )
  return periods
}

const importPart = async (ctx: ArchiveImportContext, text: string): Promise<FileOutcome> => {
  const root = readHealthXml(text)
  if (!root) return { message: 'Not an Apple Health export: no root element', outcome: 'skipped' }
  const content = readPart(root)
  const tallies = await writeSeries(ctx, content)
  const workouts = await importActivities(ctx, content.workouts)
  const mindful = await importActivities(ctx, content.mindful)
  const periods = await listSleep(ctx, groupSleepSamples(content.sleep))
  const inBed = await listSleep(ctx, groupInBedSamples(content.in_bed))

  const lines = tallies.map((t) => `${t.written} ${t.label} imported, ${t.already} already in Aurboda`)
  if (content.workouts.length > 0) lines.push(activityLine('workouts', workouts))
  if (content.mindful.length > 0) lines.push(activityLine('mindful sessions', mindful))
  if (periods.length > 0) lines.push(`${periods.length} sleep periods listed, stored at the end`)
  if (inBed.length > 0) lines.push(`${inBed.length} in-bed periods listed, stored at the end`)
  if (content.unusable > 0) lines.push(`${content.unusable} records without a usable time, value or unit`)
  const notRead = notReadLine(content.not_read)
  if (notRead) lines.push(notRead)

  const written = tallies.reduce((sum, t) => sum + t.written, 0) + workouts.imported + mindful.imported
  const updated = workouts.updated + mindful.updated
  const already = tallies.reduce((sum, t) => sum + t.already, 0) + workouts.already + mindful.already
  return {
    message: lines.join('; ') || 'Nothing in it',
    outcome:
      written > 0
        ? 'imported'
        : updated > 0
          ? 'updated'
          : already > 0
            ? 'duplicate'
            : periods.length + inBed.length > 0
              ? 'imported'
              : 'skipped',
  }
}

const trackPoints = (samples: ActivitySample[]): TrackPoint[] =>
  samples.flatMap((s) =>
    s.lat !== undefined && s.lon !== undefined
      ? [{ alt: s.altitude ?? null, lat: s.lat, lon: s.lon, time: s.time }]
      : [],
  )

/** The route's positions as locations, one a minute. */
export const routeLocations = (points: TrackPoint[]): Location[] => {
  const locations: Location[] = []
  let last = -Infinity
  for (const point of points) {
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

type RouteWorkout = Activity & { id: string; end_time: Date }

/** The Apple Health workout starting nearest the route, of a workout type and overlapping it. */
const routeWorkout = async (
  ctx: ArchiveImportContext,
  route: { start_time: Date; end_time: Date },
): Promise<RouteWorkout | null> => {
  const candidates = await ctx.deps.appleHealth.findLiveActivitiesNear(
    ctx.user,
    SOURCE,
    route.start_time,
    ROUTE_MATCH_MS,
  )
  for (const { end_time: end, id, ...activity } of candidates) {
    if (!id || !end || !isExerciseActivityType(activity.activity_type)) continue
    if (activity.start_time > route.end_time || end < route.start_time) continue
    return { ...activity, end_time: end, id }
  }
  return null
}

/** A route file attached as the track of the workout it belongs to: the Apple Health workout starting nearest it. */
const importRoute = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const deps = ctx.deps.appleHealth
  const file = await parseActivityFileBytes(bytes, fileNameOf(path))
  if (!file) return { message: 'Not a GPX route', outcome: 'skipped' }
  const points = trackPoints(file.samples)
  if (points.length === 0) return { message: 'The route has no positions', outcome: 'skipped' }
  const workout = await routeWorkout(ctx, file)
  if (!workout) return { message: 'No workout for this route', outcome: 'skipped' }
  if (await deps.activityHasTrack(ctx.user, workout.id)) {
    return { activity_id: workout.id, message: 'Route already in Aurboda', outcome: 'duplicate' }
  }
  const track = buildTrack(points, workout.start_time)
  if (!track) return { message: 'The route has fewer than two positions', outcome: 'skipped' }
  const end = workout.end_time
  const locations = routeLocations(points)
  const span = gpsPrecedenceSpan(locations, { end, start: workout.start_time })
  if (span) await deps.softDeleteSupersededLocations(ctx.user, activityTrackSources, span.start, span.end)
  const written = await deps.insertLocations(ctx.user, locations)
  await deps.upsertActivityTrack(ctx.user, {
    activity_id: workout.id,
    ewkt: track.ewkt,
    full_resolution: true,
    source: SOURCE,
  })
  deps.onTrackWritten?.(ctx.user, workout.id)
  ctx.deps.onActivityMutated?.(ctx.user, '*', workout.start_time, end)
  return {
    activity_id: workout.id,
    message: `Route of ${workout.title ?? 'the workout'} imported; ${written} locations`,
    outcome: 'imported',
  }
}

const isPeriod = (data: unknown): data is HealthSleepPeriod =>
  typeof data === 'object' &&
  data !== null &&
  typeof (data as HealthSleepPeriod).source_name === 'string' &&
  typeof (data as HealthSleepPeriod).start_ms === 'number' &&
  typeof (data as HealthSleepPeriod).end_ms === 'number' &&
  Array.isArray((data as HealthSleepPeriod).stages) &&
  ['boolean', 'undefined'].includes(typeof (data as HealthSleepPeriod).in_bed)

const periodOf = (item: ArchiveImportItemRecord): HealthSleepPeriod | null =>
  item.outcome === 'indexed' && isPeriod(item.data) ? item.data : null

const isInBed = (period: HealthSleepPeriod): boolean => period.in_bed === true

/**
 * The listed periods of the same source and kind (stages or time in bed) that touch this one, directly or through
 * each other: the parts of a night the page sent in different parts of `export.xml`.
 */
const nightOf = async (
  ctx: ArchiveImportContext,
  key: string,
  period: HealthSleepPeriod,
): Promise<Map<string, HealthSleepPeriod>> => {
  const parts = new Map([[key, period]])
  let { end_ms: end, start_ms: start } = period
  for (let round = 0; round < MAX_MERGE_ROUNDS; round++) {
    const near = await ctx.deps.db.findItemsInRange(
      ctx.user,
      ctx.run.id,
      start - MAX_SLEEP_MS,
      end + SLEEP_GAP_MS,
    )
    let grew = false
    for (const item of near) {
      const other = parts.has(item.key) ? null : periodOf(item)
      if (!other || other.source_name !== period.source_name || isInBed(other) !== isInBed(period)) continue
      if (other.start_ms > end + SLEEP_GAP_MS || other.end_ms < start - SLEEP_GAP_MS) continue
      parts.set(item.key, other)
      start = Math.min(start, other.start_ms)
      end = Math.max(end, other.end_ms)
      grew = true
    }
    if (!grew) break
  }
  return parts
}

/** A night of any source of the run that overlaps the in-bed period and is stored as sleep. */
const stagedNightOver = async (
  ctx: ArchiveImportContext,
  period: HealthSleepPeriod,
): Promise<HealthSleepPeriod | null> => {
  const near = await ctx.deps.db.findItemsInRange(
    ctx.user,
    ctx.run.id,
    period.start_ms - MAX_SLEEP_MS,
    period.end_ms,
  )
  for (const item of near) {
    const other = isPeriod(item.data) ? item.data : null
    const overlaps = other && other.start_ms < period.end_ms && other.end_ms > period.start_ms
    if (overlaps && !isInBed(other) && healthSleepData(other)) return other
  }
  return null
}

/** Whether the row was stored from time in bed: its external id is the one such a period of its source and start gets. */
const isStoredInBed = ({ data, external_id: externalId, start_time: start }: Activity): boolean =>
  typeof data?.source_name === 'string' &&
  externalId ===
    sleepExternalId({
      end_ms: start.getTime(),
      in_bed: true,
      source_name: data.source_name,
      stages: [],
      start_ms: start.getTime(),
    })

type StoredSleep = Activity & { end_time: Date; external_id: string }

/** The live sleeps of Apple Health that overlap the period, whatever import stored them. */
const storedSleepsOver = async (
  ctx: ArchiveImportContext,
  period: HealthSleepPeriod,
): Promise<StoredSleep[]> => {
  const near = await ctx.deps.appleHealth.findLiveActivitiesNear(
    ctx.user,
    SOURCE,
    new Date(period.start_ms),
    MAX_SLEEP_MS,
  )
  return near.flatMap((row) =>
    row.activity_type === 'sleep' &&
    row.external_id &&
    row.end_time &&
    row.start_time.getTime() < period.end_ms &&
    row.end_time.getTime() > period.start_ms
      ? [{ ...row, end_time: row.end_time, external_id: row.external_id }]
      : [],
  )
}

const importInBed = async (ctx: ArchiveImportContext, period: HealthSleepPeriod): Promise<FileOutcome> => {
  const externalId = sleepExternalId(period)
  const staged =
    (await stagedNightOver(ctx, period))?.source_name ??
    (await storedSleepsOver(ctx, period)).find((row) => !isStoredInBed(row))?.data?.source_name
  if (typeof staged === 'string') {
    return { message: `Sleep stages of this night imported from ${staged}`, outcome: 'duplicate' }
  }
  const state = (await ctx.deps.db.findActivityStates(ctx.user, SOURCE, [externalId])).get(externalId)
  return storeActivity(
    ctx,
    {
      activity_type: 'sleep',
      data: healthInBedData(period),
      end_time: new Date(period.end_ms),
      external_id: externalId,
      start_time: new Date(period.start_ms),
      title: 'Sleep (time in bed)',
    },
    state,
  )
}

/**
 * Soft-deletes the live time-in-bed rows an earlier import stored over this night, and answers their sources. Left
 * live, one would be taken for the night itself when their times match, and would join the separate sleeps of a
 * split night into one that keeps only the last one's stages.
 */
const replaceInBed = async (ctx: ArchiveImportContext, night: HealthSleepPeriod): Promise<string[]> => {
  const replaced = (await storedSleepsOver(ctx, night)).filter(isStoredInBed)
  if (replaced.length === 0) return []
  await ctx.deps.appleHealth.softDeleteActivitiesByExternalIds(
    ctx.user,
    SOURCE,
    replaced.map((row) => row.external_id),
  )
  for (const row of replaced) ctx.deps.onActivityMutated?.(ctx.user, '*', row.start_time, row.end_time)
  return [...new Set(replaced.map((row) => String(row.data?.source_name)))]
}

const importNight = async (ctx: ArchiveImportContext, period: HealthSleepPeriod): Promise<FileOutcome> => {
  if (isInBed(period)) return importInBed(ctx, period)
  const data = healthSleepData(period)
  if (!data) return { message: 'Only awake time, no sleep', outcome: 'skipped' }
  const externalId = sleepExternalId(period)
  const state = (await ctx.deps.db.findActivityStates(ctx.user, SOURCE, [externalId])).get(externalId)
  const replaced = state === 'deleted' ? [] : await replaceInBed(ctx, period)
  const outcome = await storeActivity(
    ctx,
    {
      activity_type: 'sleep',
      data,
      end_time: new Date(period.end_ms),
      external_id: externalId,
      start_time: new Date(period.start_ms),
      title: 'Sleep',
    },
    state,
  )
  if (replaced.length === 0) return outcome
  return { ...outcome, message: `${outcome.message}; time in bed of ${replaced.join(', ')} replaced` }
}

export const appleHealthAdapter: ArchiveImportAdapter = {
  /** Each night listed by the parts becomes a sleep, its pieces from different parts joined; unless Aurboda has it. */
  complete: async (ctx, limit) => {
    const indexed = await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id, limit)
    const done = new Set<string>()
    for (const item of indexed) {
      if (done.has(item.key)) continue
      const period = periodOf(item)
      if (!period) {
        await settle(ctx, item.key, { message: 'Not a sleep period', outcome: 'skipped' })
        continue
      }
      const parts = await nightOf(ctx, item.key, period)
      for (const key of parts.keys()) done.add(key)
      const outcome = await attempt(() => importNight(ctx, mergeSleepPeriods([...parts.values()])))
      await ctx.deps.db.setItemOutcomes(
        ctx.user,
        ctx.run.id,
        [...parts.keys()].map((key) => ({ key, ...outcome })),
      )
    }
  },

  importItem: async (ctx, path, bytes) => {
    if (ROUTE_PATH.test(archivePartBasePath(path))) {
      const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
      if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
      return settle(ctx, path, await attempt(() => importRoute(ctx, path, bytes)))
    }
    const key = partKey(path, bytes)
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, key)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    if (bytes.length > MAX_XML_PART_BYTES) {
      return settle(ctx, key, {
        message: `Too large to read at once: send it in parts of at most ${MAX_XML_PART_BYTES / 1024 / 1024} MB, <path>#<k>`,
        outcome: 'failed',
      })
    }
    return settle(ctx, key, await attempt(() => importPart(ctx, new TextDecoder().decode(bytes))))
  },

  ingestIndex: async () => ({ message: 'Apple Health has no index files', outcome: 'skipped' }),

  /** Nothing is known of a file before it arrives, so every one is needed. */
  neededItems: async (_ctx, paths) => paths,
}
