import type { IActivity } from '@fiddur/garmin-connect/dist/garmin/types/activity'
import type { SessionMesg } from '@garmin/fitsdk'

import type { ArchiveImportItemRecord } from '../../db/index.ts'
import type { Activity } from '../../db/types.ts'
import type { GarminProcessDeps } from '../../integrations/garmin/process.ts'
import type { ParsedActivityFile } from '../activity-files/parse.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import {
  processActivityFit,
  processGarminData,
  resolveGarminActivityType,
} from '../../integrations/garmin/process.ts'
import { parseActivityFileBytes } from '../activity-files/parse.ts'
import { maxOf, minOf } from '../numeric-extremes.ts'
import { garminActivityExternalId, garminSleepExternalId } from '../source-identity.ts'
import {
  describeJson,
  exportRecords,
  fitSportTypeKey,
  garminActivityKey,
  garminExportDailySummary,
  garminExportSleep,
  garminIdInFileName,
  type GarminIndexEntry,
  hasDailyValues,
  isDailyRecord,
  isSleepRecord,
  parseExportJson,
  parseSummarizedActivities,
  recordKeys,
} from './garmin-export.ts'
import {
  localDate,
  MONITORING_COVERAGE,
  MONITORING_LABELS,
  MONITORING_METRICS,
  MONITORING_UNITS,
  type MonitoringMetric,
  type MonitoringSample,
  pushedSampleDate,
  readMonitoringFit,
} from './garmin-monitoring.ts'
import { errorMessage, existingOutcome, settle, unchanged } from './outcomes.ts'

const SOURCE = 'garmin'
const MATCH_TOLERANCE_MS = 60_000
const DUPLICATE_TOLERANCE_MS = 120_000
const DAY_MS = 86_400_000

const NO_DETAIL = 'Stored without per-sample detail, which is read from FIT files only'
const UNLISTED = 'Not in the activity list; stored as an activity of its own'

const fileNameOf = (path: string): string => path.split('/').at(-1) ?? path
const isSleepFile = (path: string): boolean => /sleepData[^/]*\.json$/i.test(fileNameOf(path))
const isDailyFile = (path: string): boolean => /^UDSFile[^/]*\.json$/i.test(fileNameOf(path))
const isActivityFile = (path: string): boolean => !isSleepFile(path) && !isDailyFile(path)

const dailySummaryRawId = (calendarDate: string): string => `garmin-summary-${calendarDate}`

const isEntry = (data: unknown): data is GarminIndexEntry =>
  typeof data === 'object' && data !== null && typeof (data as GarminIndexEntry).activity_id === 'number'

const entryOf = (item: ArchiveImportItemRecord): GarminIndexEntry | null =>
  isEntry(item.data) ? item.data : null

const listedExternalId = (entry: GarminIndexEntry): string => garminActivityExternalId(entry.activity_id)

const activityStates = (ctx: ArchiveImportContext, externalIds: string[]) =>
  ctx.deps.db.findActivityStates(ctx.user, SOURCE, externalIds)

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const sessionOf = (file: ParsedActivityFile): SessionMesg | undefined =>
  file.fit?.sessions.find((session) => session.startTime instanceof Date)

const fileTypeKey = (file: ParsedActivityFile): string => {
  const session = sessionOf(file)
  return fitSportTypeKey(
    session?.sport === undefined ? file.sport : String(session.sport),
    session?.subSport === undefined ? undefined : String(session.subSport),
  )
}

/** The totals of the activity: its FIT session's, else what the file and its samples say. */
const fileTotals = (file: ParsedActivityFile) => {
  const session = sessionOf(file)
  const heartRates = file.samples.flatMap((s) => (s.heart_rate && s.heart_rate > 0 ? [s.heart_rate] : []))
  const meanHeartRate =
    heartRates.length > 0 ? Math.round(heartRates.reduce((a, b) => a + b, 0) / heartRates.length) : undefined
  return {
    average_hr: num(session?.avgHeartRate) ?? meanHeartRate,
    calories: num(session?.totalCalories) ?? file.calories,
    distance: num(session?.totalDistance) ?? file.distance_meters,
    elevation_gain: num(session?.totalAscent),
    max_hr: num(session?.maxHeartRate) ?? maxOf(heartRates),
  }
}

const durationSeconds = (file: ParsedActivityFile): number =>
  Math.round((file.end_time.getTime() - file.start_time.getTime()) / 1000)

/** The activity as the API describes it (`IActivity`), from its entry in the list and its file. */
const garminActivityFromFile = (entry: GarminIndexEntry, file: ParsedActivityFile): IActivity => {
  const totals = fileTotals(file)
  const seconds = durationSeconds(file)
  const activity = {
    activityId: entry.activity_id,
    activityName: entry.name ?? '',
    activityType: { typeKey: entry.type_key ?? fileTypeKey(file) },
    archive_import: true,
    averageHR: totals.average_hr,
    beginTimestamp: file.start_time.getTime(),
    calories: totals.calories,
    distance: totals.distance,
    duration: seconds,
    elapsedDuration: seconds,
    elevationGain: totals.elevation_gain,
    maxHR: totals.max_hr,
    startTimeGMT: file.start_time.toISOString(),
  }
  return activity as unknown as IActivity
}

/** The id of a file not in the list: the FIT file id's serial number and creation time, else its start. */
const unlistedExternalId = (file: ParsedActivityFile): string => {
  const fileId = file.fit?.fileIds[0]
  const serial = num(fileId?.serialNumber)
  const created = fileId?.timeCreated instanceof Date ? fileId.timeCreated.getTime() : Number.NaN
  return serial !== undefined && Number.isFinite(created)
    ? `garmin-file-${serial}-${Math.floor(created / 1000)}`
    : `garmin-file-${Math.floor(file.start_time.getTime() / 1000)}`
}

const noData = (path: string): string => `No activity or monitoring data in ${path}`
const noSamples = (path: string): string => `No monitoring samples in ${path}`
const MONITORING_ALREADY = 'Monitoring data already in Aurboda'
const MONITORING_IMPORTED = /^\d+ .+ samples imported(, \d+ already in Aurboda)?$/
const READ_EARLIER_SKIPPED = 'Read by an earlier import, which found no activity or monitoring data in it'
const READ_EARLIER_DUPLICATE = 'Its monitoring data was read by an earlier import'

/**
 * How a file is settled without being sent when an earlier run read it as a monitoring file or as one with neither
 * activity nor monitoring data; null when it is needed. An older run's `No activity in` settles nothing: monitoring
 * files were recorded under it before they were read.
 */
const settledByEarlierRun = ({ key, message, outcome }: ArchiveImportItemRecord): FileOutcome | null => {
  const readNothing = [noData(key), noSamples(key), READ_EARLIER_SKIPPED]
  if (outcome === 'skipped' && message !== null && readNothing.includes(message)) {
    return { message: READ_EARLIER_SKIPPED, outcome: 'skipped' }
  }
  const readSamples =
    (outcome === 'duplicate' && (message === MONITORING_ALREADY || message === READ_EARLIER_DUPLICATE)) ||
    (outcome === 'imported' && message !== null && MONITORING_IMPORTED.test(message))
  return readSamples ? { message: READ_EARLIER_DUPLICATE, outcome: 'duplicate' } : null
}

/**
 * Of these activity files, the ones the latest completed run of the source that had them read as monitoring or
 * empty, with how each is settled now. Only the path ties a file to the earlier one: another export of the same
 * account names its files the same way.
 */
const readByEarlierRun = async (
  ctx: ArchiveImportContext,
  paths: string[],
): Promise<(FileOutcome & { key: string })[]> =>
  (await ctx.deps.db.findCompletedItems(ctx.user, ctx.run.source, paths)).flatMap((item) => {
    const settled = settledByEarlierRun(item)
    return settled ? [{ key: item.key, ...settled }] : []
  })

const attempt = async (run: () => Promise<FileOutcome>): Promise<FileOutcome> => {
  try {
    return await run()
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

interface StoredActivity {
  id: string
  start_time: Date
  end_time: Date
}

/** A FIT file's samples, GPS track and strength sets on the stored row; marked as its detail. */
const writeFitDetail = async (
  ctx: ArchiveImportContext,
  row: StoredActivity,
  file: ParsedActivityFile,
  identity: { garminActivityId: number; rawExternalId?: string; label?: string },
  deps: GarminProcessDeps,
): Promise<void> => {
  if (!file.fit) return
  await processActivityFit(
    ctx.user,
    { fit: file.fit, ...identity },
    {
      activityId: row.id,
      activitySpan: { end: row.end_time, start: row.start_time },
      activityStart: row.start_time,
      deps,
      onTrackWritten: ctx.deps.garmin.onTrackWritten,
    },
  )
  await ctx.deps.garmin.markActivityDetailSynced(ctx.user, row.id)
}

const imported = (ctx: ArchiveImportContext, row: StoredActivity, messages: string[]): FileOutcome => {
  ctx.deps.onActivityMutated?.(ctx.user, '*', row.start_time, row.end_time)
  return {
    activity_id: row.id,
    message: messages.length > 0 ? messages.join('. ') : undefined,
    outcome: 'imported',
  }
}

/** Through the Garmin sync's own processing, under the identity the API gives the activity. */
const importListed = async (
  ctx: ArchiveImportContext,
  entry: GarminIndexEntry,
  file: ParsedActivityFile,
): Promise<FileOutcome> => {
  const externalId = listedExternalId(entry)
  const known = existingOutcome((await activityStates(ctx, [externalId])).get(externalId))
  if (known) return known
  const process = ctx.deps.garmin.process
  const stored = await processGarminData(
    ctx.user,
    'activities',
    [garminActivityFromFile(entry, file)],
    process,
  )
  if (stored === 0) return { message: 'Not stored; the audit log says why', outcome: 'failed' }
  const row = await ctx.deps.garmin.findActivityByExternalId(ctx.user, SOURCE, externalId)
  if (!row?.id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  const activity = { end_time: row.end_time ?? file.end_time, id: row.id, start_time: row.start_time }
  await writeFitDetail(ctx, activity, file, { garminActivityId: entry.activity_id }, process)
  return imported(ctx, activity, file.fit ? [] : [NO_DETAIL])
}

/**
 * A file the list does not name has no Garmin activity id, so it is not stored as one: no `garmin_activity_id`
 * for the sync to fetch, and a stored Garmin activity starting near it is taken to be it.
 */
const importUnlisted = async (ctx: ArchiveImportContext, file: ParsedActivityFile): Promise<FileOutcome> => {
  const externalId = unlistedExternalId(file)
  const known = existingOutcome((await activityStates(ctx, [externalId])).get(externalId))
  if (known) return known
  const near = await ctx.deps.garmin.findLiveActivityNear(
    ctx.user,
    SOURCE,
    file.start_time,
    DUPLICATE_TOLERANCE_MS,
  )
  if (near) return { activity_id: near.id, message: 'Already in Aurboda', outcome: 'duplicate' }

  const process = ctx.deps.garmin.process
  const typeKey = fileTypeKey(file)
  const resolved = await resolveGarminActivityType(ctx.user, typeKey, process)
  const activity: Activity = {
    activity_type: resolved.activity_type,
    data: {
      ...fileTotals(file),
      ...(resolved.unmapped_key ? { garmin_type_key: resolved.unmapped_key } : {}),
    },
    end_time: file.end_time,
    external_id: externalId,
    source: SOURCE,
    start_time: file.start_time,
    title: file.name || typeKey,
  }
  const id = await process.insertActivity(ctx.user, activity)
  if (!id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  const row = { end_time: file.end_time, id, start_time: file.start_time }
  // The start in epoch seconds stands in for the Garmin activity id the FIT processing takes. It lies in the range
  // of real Garmin activity ids, so the raw record is keyed, and the audits name the file, by its own id instead.
  const syntheticId = Math.floor(file.start_time.getTime() / 1000)
  await writeFitDetail(
    ctx,
    row,
    file,
    { garminActivityId: syntheticId, label: `Garmin file ${externalId}`, rawExternalId: externalId },
    { ...process, fitReplace: undefined },
  )
  return imported(ctx, row, file.fit ? [UNLISTED] : [UNLISTED, NO_DETAIL])
}

/**
 * The listed activity a file belongs to: the one starting within a minute of it (the closest, or the one its name
 * carries the id of), else the one whose id its name ends with.
 */
const listedItemFor = async (
  ctx: ArchiveImportContext,
  path: string,
  file: ParsedActivityFile,
): Promise<{ item: ArchiveImportItemRecord; entry: GarminIndexEntry } | null> => {
  const start = file.start_time.getTime()
  const idInName = garminIdInFileName(path)
  const near = (
    await ctx.deps.db.findItemsInRange(
      ctx.user,
      ctx.run.id,
      start - MATCH_TOLERANCE_MS,
      start + MATCH_TOLERANCE_MS,
    )
  )
    .flatMap((item) => {
      const entry = entryOf(item)
      if (entry?.start_ms === undefined) return []
      return [
        { distance: Math.abs(entry.start_ms - start), entry, item, named: entry.activity_id === idInName },
      ]
    })
    .sort((a, b) => Number(b.named) - Number(a.named) || a.distance - b.distance)
  if (near.length > 0) return { entry: near[0].entry, item: near[0].item }
  if (idInName === null) return null
  const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, garminActivityKey(idInName))
  const entry = item ? entryOf(item) : null
  return item && entry ? { entry, item } : null
}

/** Which days of each metric the Garmin sync already has: its raw record of the day, pulled or pushed. */
const coveredDays = async (
  ctx: ArchiveImportContext,
  samples: MonitoringSample[],
  timezone: string,
): Promise<Map<MonitoringMetric, Set<string>>> => {
  const garmin = ctx.deps.garmin
  const times = samples.map((sample) => sample.time.getTime())
  // A push summary is recorded at the start of its day, a day either way of UTC at most.
  const start = new Date((minOf(times) ?? 0) - 2 * DAY_MS)
  const end = new Date((maxOf(times) ?? 0) + 2 * DAY_MS)
  const datesOf = (metric: MonitoringMetric) =>
    new Set(samples.flatMap((s) => (s.metric === metric ? [localDate(s.time, timezone)] : [])))
  const metrics = MONITORING_METRICS.filter((metric) => samples.some((s) => s.metric === metric))
  return new Map(
    await Promise.all(
      metrics.map(async (metric) => {
        const coverage = MONITORING_COVERAGE[metric]
        const dates = [...datesOf(metric)]
        const [pulled, pushed] = await Promise.all([
          garmin.findRawRecordExternalIds(
            ctx.user,
            SOURCE,
            coverage.pull_record_type,
            dates.map((date) => `${coverage.pull_id_prefix}${date}`),
          ),
          garmin.findRawRecordDataInRange(ctx.user, SOURCE, coverage.push_record_type, start, end),
        ])
        const covered = new Set(dates.filter((date) => pulled.has(`${coverage.pull_id_prefix}${date}`)))
        for (const data of pushed) {
          const date = pushedSampleDate(metric, data)
          if (date) covered.add(date)
        }
        return [metric, covered] as const
      }),
    ),
  )
}

const joinedList = (parts: string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`

/**
 * A monitoring file's samples, each metric left out on the days the Garmin sync covers it: its curve there is the
 * one Garmin computed. The rest is upserted, so the same file sent again changes nothing.
 */
const importMonitoring = async (
  ctx: ArchiveImportContext,
  path: string,
  samples: MonitoringSample[],
): Promise<FileOutcome> => {
  if (samples.length === 0) return { message: noSamples(path), outcome: 'skipped' }
  const garmin = ctx.deps.garmin
  const timezone = await garmin.getUserTimezone(ctx.user)
  const covered = await coveredDays(ctx, samples, timezone)
  const kept = samples.filter((s) => !covered.get(s.metric)?.has(localDate(s.time, timezone)))

  let already = samples.length - kept.length
  const parts: string[] = []
  let written = 0
  for (const metric of MONITORING_METRICS) {
    if (!samples.some((s) => s.metric === metric)) continue
    const points = kept.flatMap((s) =>
      s.metric === metric
        ? [
            {
              metric,
              source: 'garmin' as const,
              time: s.time,
              unit: MONITORING_UNITS[metric],
              value: s.value,
            },
          ]
        : [],
    )
    const counts =
      points.length > 0 ? await garmin.insertTimeSeriesCounted(ctx.user, points) : { already: 0, written: 0 }
    already += counts.already
    written += counts.written
    parts.push(`${counts.written} ${MONITORING_LABELS[metric]}`)
  }
  if (written === 0) return { message: MONITORING_ALREADY, outcome: 'duplicate' }

  const keptTimes = kept.map((s) => s.time.getTime())
  notifySpan(ctx, keptTimes, keptTimes)
  return {
    message: `${joinedList(parts)} samples imported${already > 0 ? `, ${already} already in Aurboda` : ''}`,
    outcome: 'imported',
  }
}

/** A FIT file without an activity: a monitoring file's samples, else nothing. */
const importNonActivityFile = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const monitoring = readMonitoringFit(bytes)
  if (!monitoring) return { message: noData(path), outcome: 'skipped' }
  return importMonitoring(ctx, path, monitoring.samples)
}

const importActivityFile = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  let file: ParsedActivityFile | null
  try {
    file = await parseActivityFileBytes(bytes, path)
  } catch (error) {
    return settle(ctx, path, { message: errorMessage(error), outcome: 'failed' })
  }
  if (!file) return settle(ctx, path, await attempt(() => importNonActivityFile(ctx, path, bytes)))
  const parsed = file
  const listed = await listedItemFor(ctx, path, parsed)
  if (!listed) return settle(ctx, path, await attempt(() => importUnlisted(ctx, parsed)))
  if (listed.item.outcome !== 'indexed') return unchanged(listed.item)
  return settle(ctx, listed.item.key, await attempt(() => importListed(ctx, listed.entry, parsed)))
}

const NO_FILE_NO_SPAN = 'No original file in the export, and the list has no start or duration'
const CREATED_FROM_LIST = "Created from the export's list (no original file)"

const hasListedSpan = (entry: GarminIndexEntry): boolean =>
  entry.start_ms !== undefined && entry.duration_ms !== undefined

/**
 * A listed activity without a file, through the Garmin sync's own processing from its entry alone: no distance,
 * calories, heart rate or elevation, and not marked as having its detail, so a connected sync still fetches it.
 */
const importFromList = async (ctx: ArchiveImportContext, entry: GarminIndexEntry): Promise<FileOutcome> => {
  const start = entry.start_ms ?? 0
  const seconds = (entry.duration_ms ?? 0) / 1000
  const activity = {
    activityId: entry.activity_id,
    activityName: entry.name ?? '',
    activityType: { typeKey: entry.type_key ?? 'other' },
    archive_import: true,
    beginTimestamp: start,
    duration: seconds,
    elapsedDuration: seconds,
    startTimeGMT: new Date(start).toISOString(),
  }
  const externalId = listedExternalId(entry)
  const stored = await processGarminData(
    ctx.user,
    'activities',
    [activity as unknown as IActivity],
    ctx.deps.garmin.process,
  )
  if (stored === 0) return { message: 'Not stored; the audit log says why', outcome: 'failed' }
  const row = await ctx.deps.garmin.findActivityByExternalId(ctx.user, SOURCE, externalId)
  if (!row?.id) return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  const end = row.end_time ?? new Date(start + seconds * 1000)
  return imported(ctx, { end_time: end, id: row.id, start_time: row.start_time }, [CREATED_FROM_LIST])
}

const counted = (unit: string, written: number, already: number, skipped: number): FileOutcome => ({
  message: `${written} ${unit} imported, ${already} already there, ${skipped} skipped`,
  outcome: written > 0 ? 'imported' : already > 0 ? 'duplicate' : 'skipped',
})

/** The first of each key. */
const uniqueBy = <T>(values: T[], key: (value: T) => string): T[] => {
  const seen = new Set<string>()
  return values.filter((value) => {
    const k = key(value)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const notifySpan = (ctx: ArchiveImportContext, starts: number[], ends: number[]): void => {
  const start = minOf(starts)
  const end = maxOf(ends)
  if (start !== undefined && end !== undefined) {
    ctx.deps.onActivityMutated?.(ctx.user, '*', new Date(start), new Date(end))
  }
}

const notRecognised = (what: string, records: unknown[]): FileOutcome => ({
  message: `No ${what} recognised; the first record has ${recordKeys(records[0])}`,
  outcome: 'skipped',
})

/**
 * Each night not in Aurboda yet through the Garmin sync's sleep processing. A night the API synced is left alone,
 * as is one deleted here: the API's record is the richer one.
 */
const importSleepFile = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const records = exportRecords(json, isSleepRecord)
  if (!records) return { message: `Not a list of sleep records: ${describeJson(json)}`, outcome: 'skipped' }
  const parsed = records.flatMap((record) => garminExportSleep(record) ?? [])
  if (records.length > 0 && parsed.length === 0) return notRecognised('sleep record', records)
  const nights = uniqueBy(parsed, (night) => night.dailySleepDTO.calendarDate)

  const ids = nights.map((night) => garminSleepExternalId(night.dailySleepDTO.calendarDate))
  const [states, raws] = await Promise.all([
    activityStates(ctx, ids),
    ctx.deps.garmin.findRawRecordExternalIds(ctx.user, SOURCE, 'garmin_sleep', ids),
  ])
  const fresh = nights.filter((_, i) => !states.has(ids[i]) && !raws.has(ids[i]))
  for (const night of fresh) await processGarminData(ctx.user, 'sleep', night, ctx.deps.garmin.process)

  notifySpan(
    ctx,
    fresh.map((night) => night.dailySleepDTO.sleepStartTimestampGMT),
    fresh.map((night) => night.dailySleepDTO.sleepEndTimestampGMT),
  )
  return counted('nights', fresh.length, nights.length - fresh.length, records.length - nights.length)
}

/** Each day not in Aurboda yet through the Garmin sync's daily summary processing. */
const importDailyFile = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  const json = parseExportJson(bytes)
  const records = exportRecords(json, isDailyRecord)
  if (!records) return { message: `Not a list of daily summaries: ${describeJson(json)}`, outcome: 'skipped' }
  const parsed = records.flatMap((record) => garminExportDailySummary(record) ?? [])
  if (records.length > 0 && parsed.length === 0) return notRecognised('daily summary', records)
  const days = uniqueBy(parsed.filter(hasDailyValues), (day) => day.calendarDate)

  const ids = days.map((day) => dailySummaryRawId(day.calendarDate))
  const raws = await ctx.deps.garmin.findRawRecordExternalIds(ctx.user, SOURCE, 'garmin_daily_summary', ids)
  const fresh = days.filter((_, i) => !raws.has(ids[i]))
  for (const day of fresh) await processGarminData(ctx.user, 'dailySummary', day, ctx.deps.garmin.process)

  const dayStarts = fresh.map((day) => Date.parse(`${day.calendarDate}T00:00:00Z`))
  notifySpan(
    ctx,
    dayStarts,
    dayStarts.map((start) => start + DAY_MS),
  )
  return counted('days', fresh.length, days.length - fresh.length, records.length - days.length)
}

export const garminAdapter: ArchiveImportAdapter = {
  /**
   * A listed activity no file settled is created from the list with what the list is verified to say: its name,
   * type, start and duration.
   */
  complete: async (ctx, limit) => {
    const indexed = await ctx.deps.db.listIndexedItems(ctx.user, ctx.run.id, limit)
    const pending = indexed.flatMap((item) => {
      const entry = entryOf(item)
      return entry ? [{ entry, key: item.key }] : []
    })
    const states = await activityStates(
      ctx,
      pending.map(({ entry }) => listedExternalId(entry)),
    )
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [
      ...indexed.flatMap((item) =>
        entryOf(item)
          ? []
          : [{ key: item.key, message: 'Not an activity of the list', outcome: 'skipped' as const }],
      ),
      ...pending.flatMap(({ entry, key }) => {
        const known = existingOutcome(states.get(listedExternalId(entry)))
        if (known) return [{ key, ...known }]
        return hasListedSpan(entry) ? [] : [{ key, message: NO_FILE_NO_SPAN, outcome: 'skipped' as const }]
      }),
    ])
    for (const { entry, key } of pending) {
      if (states.has(listedExternalId(entry)) || !hasListedSpan(entry)) continue
      await settle(ctx, key, await attempt(() => importFromList(ctx, entry)))
    }
  },

  importItem: async (ctx, path, bytes) => {
    if (isSleepFile(path)) return settle(ctx, path, await attempt(() => importSleepFile(ctx, bytes)))
    if (isDailyFile(path)) return settle(ctx, path, await attempt(() => importDailyFile(ctx, bytes)))
    return importActivityFile(ctx, path, bytes)
  },

  ingestIndex: async (ctx, path, bytes) => {
    let json: unknown
    try {
      json = parseExportJson(bytes)
    } catch (error) {
      return { message: errorMessage(error), outcome: 'failed' }
    }
    const parsed = parseSummarizedActivities(json)
    if (!parsed) {
      return { message: `No activity list in ${fileNameOf(path)}: ${describeJson(json)}`, outcome: 'failed' }
    }
    await ctx.deps.db.upsertIndexItems(
      ctx.user,
      ctx.run.id,
      parsed.entries.map((entry) => ({ data: entry, key: garminActivityKey(entry.activity_id) })),
    )
    if (parsed.left_out > 0) {
      const warning = `${parsed.left_out} record(s) of ${fileNameOf(path)} have no activityId and were left out`
      await ctx.deps.db.updateRun(ctx.user, ctx.run.id, {
        warnings: [...new Set([...ctx.run.warnings, warning])],
      })
    }
    return { message: `${parsed.entries.length} activities listed`, outcome: 'indexed' }
  },

  /**
   * Sleep and daily summary files are always needed. An activity file is not when its name ends with the id of a
   * listed activity already in Aurboda (or deleted here), nor when an earlier completed run read it as a monitoring
   * file or found neither activity nor monitoring data in it; both are settled now.
   */
  neededItems: async (ctx, paths) => {
    const idByPath = new Map(
      paths.flatMap((path) => {
        const id = isActivityFile(path) ? garminIdInFileName(path) : null
        return id === null ? [] : [[path, id] as const]
      }),
    )
    const [items, readEarlier] = await Promise.all([
      ctx.deps.db.getItems(ctx.user, ctx.run.id, [...new Set(idByPath.values())].map(garminActivityKey)),
      readByEarlierRun(ctx, paths.filter(isActivityFile)),
    ])
    const listed = items.flatMap((item) => {
      const entry = entryOf(item)
      return entry ? [{ entry, item }] : []
    })
    const states = await activityStates(
      ctx,
      listed.map(({ entry }) => listedExternalId(entry)),
    )
    await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [
      ...listed.flatMap(({ entry, item }) => {
        const known = item.outcome === 'indexed' ? existingOutcome(states.get(listedExternalId(entry))) : null
        return known ? [{ key: item.key, ...known }] : []
      }),
      ...readEarlier,
    ])
    const inAurboda = new Set(
      listed.flatMap(({ entry }) => (states.has(listedExternalId(entry)) ? [entry.activity_id] : [])),
    )
    const settled = new Set(readEarlier.map(({ key }) => key))
    return paths.filter((path) => {
      const id = idByPath.get(path)
      return !settled.has(path) && (id === undefined || !inAurboda.has(id))
    })
  },
}
