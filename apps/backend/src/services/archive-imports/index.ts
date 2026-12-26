import {
  ARCHIVE_IMPORT_COMPLETE_BATCH,
  archiveImportSourceInfo,
  archiveImportSources,
  type ArchiveImportCheck,
  type ArchiveImportFileResult,
  type ArchiveImportItem,
  type ArchiveImportItemsQuery,
  type ArchiveImportRun,
  type ArchiveImportsQuery,
  type ArchiveImportSource,
  type ArchiveImportSourceInfo,
  classifyArchivePath,
  type ImportArchiveFileBody,
  UUID_RE,
} from '@aurboda/api-spec'

import type { ArchiveImportItemRecord, ArchiveImportOrigin, ArchiveImportRunRecord } from '../../db/index.ts'
import type { StravaProcessDeps } from '../../integrations/strava/process.ts'
import type { ActivityNotifier } from '../deduction-queue.ts'
import type {
  ArchiveImportAdapter,
  ArchiveImportContext,
  ArchiveImportDeps,
  ArchiveImportResult,
  FileOutcome,
} from './types.ts'

import {
  activityHasTrack,
  createArchiveImportRun,
  findActivityByExternalId,
  findActivityRowsByExternalIds,
  findActivityStatesByExternalIds,
  findActivityTrackStatesByExternalIds,
  findActivitiesMissingTrackPoints,
  findArchiveImportItemsInRange,
  findCompletedArchiveImportItems,
  findEquivalentActivity,
  findLiveActivitiesNear,
  findLiveActivityNear,
  findRawRecordDataInRange,
  findRawRecordExternalIds,
  getArchiveImportItem,
  getArchiveImportItems,
  getArchiveImportRun,
  getUserSettings,
  insertActivity,
  insertLocations,
  insertRawRecord,
  insertTimeSeries,
  insertTimeSeriesCounted,
  insertTimeSeriesSkippingEqual,
  landCatalogActivityType,
  listArchiveImportItems as listArchiveImportItemRecords,
  listArchiveImportRuns,
  materializeSuperseded,
  listIndexedArchiveImportItems,
  markActivityDetailSynced,
  mergeActivityData,
  mergeArchiveImportIndexItemData,
  rebuildActivityTrackFromLocations,
  resolveOrCreateActivityType,
  setArchiveImportItemOutcomes,
  softDeleteActivitiesByExternalIds,
  softDeleteSupersededLocations,
  updateActivity,
  updateArchiveImportRun,
  upsertActivityTrack,
  upsertArchiveImportIndexItems,
} from '../../db/index.ts'
import { defaultGarminProcessDeps } from '../../integrations/garmin/process.ts'
import { processOuraData } from '../../integrations/oura/process.ts'
import { readActivityFile } from '../activity-files/off-thread.ts'
import { gunzipCapped, MAX_ACTIVITY_FILE_BYTES } from '../activity-files/parse.ts'
import { auditInfo } from '../audit-log.ts'
import { defaultScrobbleStoreDeps, storeScrobbles } from '../scrobbles.ts'
import { getUserTimezone } from '../settings.ts'
import { activityFilesAdapter } from './activity-files.ts'
import { appleHealthAdapter } from './apple-health.ts'
import { writeCumulativeImport } from './dedupe.ts'
import { garminAdapter } from './garmin.ts'
import { googleAdapter } from './google.ts'
import { createInFlightWork } from './in-flight.ts'
import { lastfmAdapter } from './lastfm.ts'
import { ouraAdapter } from './oura.ts'
import { polarAdapter } from './polar.ts'
import { stravaAdapter } from './strava.ts'
import { createUserTurns } from './user-turns.ts'
import { withingsAdapter } from './withings.ts'
import { zeroAdapter } from './zero.ts'

export type { ArchiveImportDeps, ArchiveImportResult } from './types.ts'

const adapters: Record<ArchiveImportSource, ArchiveImportAdapter> = {
  activity_files: activityFilesAdapter,
  apple_health: appleHealthAdapter,
  garmin: garminAdapter,
  google: googleAdapter,
  lastfm: lastfmAdapter,
  oura: ouraAdapter,
  polar: polarAdapter,
  strava: stravaAdapter,
  withings: withingsAdapter,
  zero: zeroAdapter,
}

const ok = <T>(value: T): ArchiveImportResult<T> => ({ ok: true, value })
const fail = <T>(status: 400 | 404 | 409, error: string): ArchiveImportResult<T> => ({
  error,
  ok: false,
  status,
})

export const ARCHIVE_IMPORT_NOT_FOUND = 'Import not found'
export const ARCHIVE_IMPORT_NOT_OPEN = 'This import is no longer open; start a new one'
export const ARCHIVE_IMPORT_STILL_WORKING =
  'Still importing this file: send it again in a few seconds to get its outcome'
export const ARCHIVE_IMPORT_ANSWER_WITHIN_MS = 25_000
export const ARCHIVE_IMPORT_RETRY_AFTER_SECONDS = 5
export const ARCHIVE_IMPORT_KEEP_OUTCOME_MS = 10 * 60_000

const stillWorking: ArchiveImportResult<never> = {
  error: ARCHIVE_IMPORT_STILL_WORKING,
  ok: false,
  retry_after_seconds: ARCHIVE_IMPORT_RETRY_AFTER_SECONDS,
  status: 503,
}

export const serializeArchiveImportRun = (run: ArchiveImportRunRecord): ArchiveImportRun => ({
  completed_at: run.completed_at?.toISOString(),
  counts: run.counts,
  created_at: run.created_at.toISOString(),
  id: run.id,
  source: run.source,
  status: run.status,
  updated_at: run.updated_at.toISOString(),
  warnings: run.warnings,
})

const serializeItem = (item: ArchiveImportItemRecord): ArchiveImportItem => ({
  activity_id: item.activity_id ?? undefined,
  key: item.key,
  message: item.message ?? undefined,
  outcome: item.outcome,
  updated_at: item.updated_at.toISOString(),
})

const findRun = async (
  user: string,
  id: string,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportRunRecord>> => {
  const run = UUID_RE.test(id) ? await deps.db.getRun(user, id) : null
  return run ? ok(run) : fail(404, ARCHIVE_IMPORT_NOT_FOUND)
}

const findOpenRun = async (
  user: string,
  id: string,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportContext>> => {
  const found = await findRun(user, id, deps)
  if (!found.ok) return found
  if (found.value.status !== 'open') return fail(409, ARCHIVE_IMPORT_NOT_OPEN)
  return ok({ deps, run: found.value, user })
}

const currentRun = async (user: string, id: string, deps: ArchiveImportDeps): Promise<ArchiveImportRun> => {
  const run = await deps.db.getRun(user, id)
  if (!run) throw new Error(`Archive import ${id} disappeared`)
  return serializeArchiveImportRun(run)
}

export const listArchiveImportSources = (): ArchiveImportSourceInfo[] => archiveImportSources

export const startArchiveImport = async (
  user: string,
  source: ArchiveImportSource,
  deps: ArchiveImportDeps,
  origin: ArchiveImportOrigin = 'manual',
): Promise<ArchiveImportRun> => serializeArchiveImportRun(await deps.db.createRun(user, source, origin))

export const getArchiveImport = async (
  user: string,
  id: string,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportRun>> => {
  const found = await findRun(user, id, deps)
  return found.ok ? ok(serializeArchiveImportRun(found.value)) : found
}

export const listArchiveImports = async (
  user: string,
  query: ArchiveImportsQuery,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportRun[]> =>
  (await deps.db.listRuns(user, { limit: query.limit, source: query.source })).map(serializeArchiveImportRun)

export const listArchiveImportItems = async (
  user: string,
  id: string,
  query: ArchiveImportItemsQuery,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportItem[]>> => {
  const found = await findRun(user, id, deps)
  if (!found.ok) return found
  const items = await deps.db.listItems(user, id, { limit: query.limit, outcome: query.outcome })
  return ok(items.map(serializeItem))
}

/** Index paths are always needed, item paths when the source says so; any other path is left out. */
export const checkArchiveImportPaths = async (
  user: string,
  id: string,
  paths: string[],
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportCheck>> => {
  const found = await findOpenRun(user, id, deps)
  if (!found.ok) return found
  const ctx = found.value
  const info = archiveImportSourceInfo(ctx.run.source)
  const kinds = paths.map((path) => ({ kind: classifyArchivePath(info, path), path }))
  const itemPaths = kinds.flatMap(({ kind, path }) => (kind === 'item' ? [path] : []))
  const neededItems = new Set(
    itemPaths.length > 0 ? await adapters[ctx.run.source].neededItems(ctx, itemPaths) : [],
  )
  return ok({
    needed: kinds.flatMap(({ kind, path }) => (kind === 'index' || neededItems.has(path) ? [path] : [])),
  })
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const compactBase64 = (content: string): string | null => {
  const base64 = content.replaceAll(/\s/g, '')
  return base64.length % 4 === 0 && BASE64.test(base64) ? base64 : null
}

const invalidContent = (encoding: ImportArchiveFileBody['encoding']) =>
  fail<never>(
    400,
    encoding === 'gzip'
      ? 'content_base64 is not valid base64 of gzip within the size limit'
      : 'content_base64 is not valid base64',
  )

const decodeContent = async (
  base64: string,
  encoding: ImportArchiveFileBody['encoding'],
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<Uint8Array>> => {
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  if (encoding !== 'gzip') return ok(bytes)
  try {
    return ok(await deps.gunzip(bytes, MAX_ACTIVITY_FILE_BYTES))
  } catch {
    return invalidContent(encoding)
  }
}

const importFile = async (ctx: ArchiveImportContext, path: string, bytes: Uint8Array) => {
  const adapter = adapters[ctx.run.source]
  const kind = classifyArchivePath(archiveImportSourceInfo(ctx.run.source), path)
  return ok<FileOutcome>(
    kind === 'index'
      ? await adapter.ingestIndex(ctx, path, bytes)
      : kind === 'item'
        ? await adapter.importItem(ctx, path, bytes)
        : { message: 'Not a file this import reads', outcome: 'skipped' },
  )
}

/**
 * A resend of a file still being imported joins that import rather than starting it again; a call the import
 * outlasts answers 503 and the import goes on, its outcome kept for the next send. `read` runs only in the
 * account's turn, so at most one file per account is inflated at a time; a file that finds too many of the
 * account's waiting is not queued but answered 503 at once. The run is looked up again when the turn comes, since
 * it may have been completed or replaced while the file waited.
 */
const importContent = async (
  user: string,
  id: string,
  path: string,
  read: () => Promise<ArchiveImportResult<Uint8Array>>,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportFileResult>> => {
  const queued = await findOpenRun(user, id, deps)
  if (!queued.ok) return queued
  const joined = await deps.inFlight.join(
    `${user}\n${id}\n${path}`,
    async () =>
      (await deps.inUserTurn(user, async () => {
        const found = await findOpenRun(user, id, deps)
        if (!found.ok) return found
        const content = await read()
        return content.ok ? importFile(found.value, path, content.value) : content
      })) ?? stillWorking,
  )
  if (!joined.done) return stillWorking
  if (!joined.value.ok) return joined.value
  return ok({ ...joined.value.value, path, run: await currentRun(user, id, deps) })
}

export const importArchiveBytes = (
  user: string,
  id: string,
  path: string,
  bytes: Uint8Array,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportFileResult>> =>
  importContent(user, id, path, async () => ok(bytes), deps)

export const importArchiveFile = async (
  user: string,
  id: string,
  { content_base64, encoding, path }: ImportArchiveFileBody,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportFileResult>> => {
  const base64 = compactBase64(content_base64)
  if (base64 === null) return invalidContent(encoding)
  return importContent(user, id, path, () => decodeContent(base64, encoding, deps), deps)
}

/**
 * Settles at most `ARCHIVE_IMPORT_COMPLETE_BATCH` of the items still `indexed`, so one request stays short. The run
 * is completed once none remain; until then it stays open, and complete is called again.
 */
export const completeArchiveImport = async (
  user: string,
  id: string,
  deps: ArchiveImportDeps,
): Promise<ArchiveImportResult<ArchiveImportRun>> => {
  const found = await findOpenRun(user, id, deps)
  if (!found.ok) return found
  await adapters[found.value.run.source].complete(found.value, ARCHIVE_IMPORT_COMPLETE_BATCH)
  const run = await currentRun(user, id, deps)
  if (run.counts.indexed > 0) return ok(run)
  await deps.db.updateRun(user, id, { status: 'completed' })
  return ok(await currentRun(user, id, deps))
}

const archiveImportsInFlight = createInFlightWork<ArchiveImportResult<FileOutcome>>({
  answerWithinMs: ARCHIVE_IMPORT_ANSWER_WITHIN_MS,
  keepMs: ARCHIVE_IMPORT_KEEP_OUTCOME_MS,
})

const archiveImportTurns = createUserTurns()

/** The real database behind an import, with the callbacks the syncs use for what they store. */
export const defaultArchiveImportDeps = ({
  onActivityMutated,
  onTrackWritten,
}: {
  onActivityMutated?: ActivityNotifier
  onTrackWritten?: (user: string, activityId: string) => void
}): ArchiveImportDeps => {
  const strava: StravaProcessDeps = {
    auditInfo: (...args) => auditInfo(...args),
    insertActivity: (...args) => insertActivity(...args),
    insertLocations: (...args) => insertLocations(...args),
    insertRawRecord: (...args) => insertRawRecord(...args),
    insertTimeSeries: (...args) => insertTimeSeries(...args),
    onTrackWritten,
    resolveOrCreateActivityType: (...args) => resolveOrCreateActivityType(...args),
    softDeleteSupersededLocations: (...args) => softDeleteSupersededLocations(...args),
    upsertActivityTrack: (...args) => upsertActivityTrack(...args),
  }
  return {
    activityFiles: {
      activityHasTrack: (...args) => activityHasTrack(...args),
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      insertActivity: (...args) => insertActivity(...args),
      insertLocations: (...args) => insertLocations(...args),
      insertTimeSeriesSkippingEqual: (...args) => insertTimeSeriesSkippingEqual(...args),
      onTrackWritten,
      softDeleteSupersededLocations: (...args) => softDeleteSupersededLocations(...args),
      upsertActivityTrack: (...args) => upsertActivityTrack(...args),
    },
    appleHealth: {
      activityHasTrack: (...args) => activityHasTrack(...args),
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      findLiveActivitiesNear: (...args) => findLiveActivitiesNear(...args),
      getUserTimezone: (...args) => getUserTimezone(...args),
      insertActivity: (...args) => insertActivity(...args),
      insertLocations: (...args) => insertLocations(...args),
      insertTimeSeriesSkippingEqual: (...args) => insertTimeSeriesSkippingEqual(...args),
      materializeSuperseded: (...args) => materializeSuperseded(...args),
      onTrackWritten,
      softDeleteActivitiesByExternalIds: (...args) => softDeleteActivitiesByExternalIds(...args),
      softDeleteSupersededLocations: (...args) => softDeleteSupersededLocations(...args),
      updateActivity: (...args) => updateActivity(...args),
      upsertActivityTrack: (...args) => upsertActivityTrack(...args),
      writeCumulativeImport: (...args) => writeCumulativeImport(...args),
    },
    db: {
      createRun: (...args) => createArchiveImportRun(...args),
      findActivityRows: (...args) => findActivityRowsByExternalIds(...args),
      findActivityStates: (...args) => findActivityStatesByExternalIds(...args),
      findActivityTrackStates: (...args) => findActivityTrackStatesByExternalIds(...args),
      findCompletedItems: (...args) => findCompletedArchiveImportItems(...args),
      findItemsInRange: (...args) => findArchiveImportItemsInRange(...args),
      getItem: (...args) => getArchiveImportItem(...args),
      getItems: (...args) => getArchiveImportItems(...args),
      getRun: (...args) => getArchiveImportRun(...args),
      listIndexedItems: (...args) => listIndexedArchiveImportItems(...args),
      listItems: (...args) => listArchiveImportItemRecords(...args),
      listRuns: (...args) => listArchiveImportRuns(...args),
      markActivityDetailSynced: (...args) => markActivityDetailSynced(...args),
      mergeActivityData: (...args) => mergeActivityData(...args),
      mergeIndexItemData: (...args) => mergeArchiveImportIndexItemData(...args),
      setItemOutcomes: (...args) => setArchiveImportItemOutcomes(...args),
      updateRun: (...args) => updateArchiveImportRun(...args),
      upsertIndexItems: (...args) => upsertArchiveImportIndexItems(...args),
    },
    garmin: {
      findActivityByExternalId: (...args) => findActivityByExternalId(...args),
      findLiveActivityNear: (...args) => findLiveActivityNear(...args),
      findRawRecordDataInRange: (...args) => findRawRecordDataInRange(...args),
      findRawRecordExternalIds: (...args) => findRawRecordExternalIds(...args),
      getUserTimezone: (...args) => getUserTimezone(...args),
      insertTimeSeriesCounted: (...args) => insertTimeSeriesCounted(...args),
      markActivityDetailSynced: (...args) => markActivityDetailSynced(...args),
      onTrackWritten,
      process: defaultGarminProcessDeps,
    },
    google: {
      findActivitiesMissingTrackPoints: (...args) => findActivitiesMissingTrackPoints(...args),
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      getUserTimezone: (...args) => getUserTimezone(...args),
      insertActivity: (...args) => insertActivity(...args),
      insertLocations: (...args) => insertLocations(...args),
      insertTimeSeriesSkippingEqual: (...args) => insertTimeSeriesSkippingEqual(...args),
      onTrackWritten,
      rebuildActivityTrack: (...args) => rebuildActivityTrackFromLocations(...args),
      writeCumulativeImport: (...args) => writeCumulativeImport(...args),
    },
    gunzip: gunzipCapped,
    inFlight: archiveImportsInFlight,
    inUserTurn: archiveImportTurns,
    lastfm: {
      findRawRecordExternalIds: (...args) => findRawRecordExternalIds(...args),
      storeScrobbles: (user, scrobbles) => storeScrobbles(defaultScrobbleStoreDeps, user, scrobbles),
    },
    onActivityMutated,
    oura: {
      findRawRecordExternalIds: (...args) => findRawRecordExternalIds(...args),
      getTagMappings: async (user) => (await getUserSettings(user))?.tag_mappings,
      getUserTimezone: (...args) => getUserTimezone(...args),
      process: (...args) => processOuraData(...args),
    },
    parseActivityFile: readActivityFile,
    polar: {
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      getUserTimezone: (...args) => getUserTimezone(...args),
      insertActivity: (...args) => insertActivity(...args),
      insertLocations: (...args) => insertLocations(...args),
      insertTimeSeriesSkippingEqual: (...args) => insertTimeSeriesSkippingEqual(...args),
      onTrackWritten,
      softDeleteSupersededLocations: (...args) => softDeleteSupersededLocations(...args),
      upsertActivityTrack: (...args) => upsertActivityTrack(...args),
      writeCumulativeImport: (...args) => writeCumulativeImport(...args),
    },
    strava,
    withings: {
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      getUserTimezone: (...args) => getUserTimezone(...args),
      insertActivity: (...args) => insertActivity(...args),
      insertTimeSeriesSkippingEqual: (...args) => insertTimeSeriesSkippingEqual(...args),
      writeCumulativeImport: (...args) => writeCumulativeImport(...args),
    },
    zero: {
      findEquivalentActivity: (...args) => findEquivalentActivity(...args),
      insertActivity: (...args) => insertActivity(...args),
      landCatalogActivityType: (user, name) => landCatalogActivityType(user, name),
    },
  }
}
