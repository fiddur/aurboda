import type { ArchiveImportOutcome } from '@aurboda/api-spec'

import type {
  activityHasTrack,
  ArchiveImportRunRecord,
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
  insertActivity,
  insertLocations,
  insertTimeSeriesCounted,
  insertTimeSeriesSkippingEqual,
  listArchiveImportItems,
  listArchiveImportRuns,
  listIndexedArchiveImportItems,
  markActivityDetailSynced,
  mergeActivityData,
  materializeSuperseded,
  mergeArchiveImportIndexItemData,
  rebuildActivityTrackFromLocations,
  setArchiveImportItemOutcomes,
  softDeleteActivitiesByExternalIds,
  softDeleteSupersededLocations,
  updateActivity,
  updateArchiveImportRun,
  upsertActivityTrack,
  upsertArchiveImportIndexItems,
} from '../../db/index.ts'
import type { GarminProcessDeps } from '../../integrations/garmin/process.ts'
import type { processOuraData } from '../../integrations/oura/process.ts'
import type { StravaProcessDeps } from '../../integrations/strava/process.ts'
import type { gunzipCapped } from '../activity-files/parse.ts'
import type { ActivityFileReader } from '../activity-files/types.ts'
import type { ActivityNotifier } from '../deduction-queue.ts'
import type { Scrobble } from '../scrobbles.ts'
import type { writeCumulativeImport } from './dedupe.ts'
import type { InFlightWork } from './in-flight.ts'
import type { createUserTurns } from './user-turns.ts'

export type ArchiveImportResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 404 | 409 | 503; error: string; retry_after_seconds?: number }

export interface ArchiveImportDb {
  createRun: typeof createArchiveImportRun
  getRun: typeof getArchiveImportRun
  listRuns: typeof listArchiveImportRuns
  updateRun: typeof updateArchiveImportRun
  upsertIndexItems: typeof upsertArchiveImportIndexItems
  mergeIndexItemData: typeof mergeArchiveImportIndexItemData
  getItem: typeof getArchiveImportItem
  getItems: typeof getArchiveImportItems
  setItemOutcomes: typeof setArchiveImportItemOutcomes
  listItems: typeof listArchiveImportItems
  listIndexedItems: typeof listIndexedArchiveImportItems
  findItemsInRange: typeof findArchiveImportItemsInRange
  findCompletedItems: typeof findCompletedArchiveImportItems
  findActivityStates: typeof findActivityStatesByExternalIds
  findActivityRows: typeof findActivityRowsByExternalIds
  findActivityTrackStates: typeof findActivityTrackStatesByExternalIds
  markActivityDetailSynced: typeof markActivityDetailSynced
  mergeActivityData: typeof mergeActivityData
}

/** What the Garmin export import needs beyond the Garmin sync's processing. */
export interface GarminArchiveImportDeps {
  process: GarminProcessDeps
  findActivityByExternalId: typeof findActivityByExternalId
  findLiveActivityNear: typeof findLiveActivityNear
  findRawRecordExternalIds: typeof findRawRecordExternalIds
  findRawRecordDataInRange: typeof findRawRecordDataInRange
  getUserTimezone: (user: string) => Promise<string>
  insertTimeSeriesCounted: typeof insertTimeSeriesCounted
  markActivityDetailSynced: typeof markActivityDetailSynced
  onTrackWritten?: (user: string, activityId: string) => void
}

/** What the Google Takeout import writes with. */
export interface GoogleArchiveImportDeps {
  getUserTimezone: (user: string) => Promise<string>
  insertTimeSeriesSkippingEqual: typeof insertTimeSeriesSkippingEqual
  writeCumulativeImport: typeof writeCumulativeImport
  insertLocations: typeof insertLocations
  findEquivalentActivity: typeof findEquivalentActivity
  insertActivity: typeof insertActivity
  rebuildActivityTrack: typeof rebuildActivityTrackFromLocations
  findActivitiesMissingTrackPoints: typeof findActivitiesMissingTrackPoints
  onTrackWritten?: (user: string, activityId: string) => void
}

/** What the Polar Flow export import writes with. */
export interface PolarArchiveImportDeps {
  getUserTimezone: (user: string) => Promise<string>
  insertActivity: typeof insertActivity
  findEquivalentActivity: typeof findEquivalentActivity
  insertTimeSeriesSkippingEqual: typeof insertTimeSeriesSkippingEqual
  writeCumulativeImport: typeof writeCumulativeImport
  insertLocations: typeof insertLocations
  softDeleteSupersededLocations: typeof softDeleteSupersededLocations
  upsertActivityTrack: typeof upsertActivityTrack
  onTrackWritten?: (user: string, activityId: string) => void
}

/** What the Withings data export import writes with. */
export interface WithingsArchiveImportDeps {
  getUserTimezone: (user: string) => Promise<string>
  insertTimeSeriesSkippingEqual: typeof insertTimeSeriesSkippingEqual
  writeCumulativeImport: typeof writeCumulativeImport
  findEquivalentActivity: typeof findEquivalentActivity
  insertActivity: typeof insertActivity
}

/** What the Zero data export import writes with. */
export interface ZeroArchiveImportDeps {
  findEquivalentActivity: typeof findEquivalentActivity
  insertActivity: typeof insertActivity
  /** The type a catalogue type's rows land on (see `landCatalogActivityType`); null when there is none. */
  landCatalogActivityType: (user: string, name: string) => Promise<string | null>
}

/** What the Apple Health export import writes with. */
export interface AppleHealthArchiveImportDeps {
  getUserTimezone: (user: string) => Promise<string>
  insertTimeSeriesSkippingEqual: typeof insertTimeSeriesSkippingEqual
  writeCumulativeImport: typeof writeCumulativeImport
  insertActivity: typeof insertActivity
  findEquivalentActivity: typeof findEquivalentActivity
  findLiveActivitiesNear: typeof findLiveActivitiesNear
  updateActivity: typeof updateActivity
  materializeSuperseded: typeof materializeSuperseded
  activityHasTrack: typeof activityHasTrack
  insertLocations: typeof insertLocations
  softDeleteActivitiesByExternalIds: typeof softDeleteActivitiesByExternalIds
  softDeleteSupersededLocations: typeof softDeleteSupersededLocations
  upsertActivityTrack: typeof upsertActivityTrack
  onTrackWritten?: (user: string, activityId: string) => void
}

/** What the Oura export import writes with: the Oura sync's own processing. */
export interface OuraArchiveImportDeps {
  getUserTimezone: (user: string) => Promise<string>
  getTagMappings: (user: string) => Promise<Record<string, string> | undefined>
  findRawRecordExternalIds: typeof findRawRecordExternalIds
  process: typeof processOuraData
}

/** What the activity files import writes with. */
export interface ActivityFilesArchiveImportDeps {
  insertActivity: typeof insertActivity
  findEquivalentActivity: typeof findEquivalentActivity
  activityHasTrack: typeof activityHasTrack
  insertTimeSeriesSkippingEqual: typeof insertTimeSeriesSkippingEqual
  insertLocations: typeof insertLocations
  softDeleteSupersededLocations: typeof softDeleteSupersededLocations
  upsertActivityTrack: typeof upsertActivityTrack
  onTrackWritten?: (user: string, activityId: string) => void
}

/** What the Last.fm scrobbles import writes with: the write the pull and the receivers share. */
export interface LastfmArchiveImportDeps {
  findRawRecordExternalIds: typeof findRawRecordExternalIds
  storeScrobbles: (user: string, scrobbles: Scrobble[]) => Promise<{ stored: number }>
}

export interface ArchiveImportDeps {
  db: ArchiveImportDb
  strava: StravaProcessDeps
  garmin: GarminArchiveImportDeps
  google: GoogleArchiveImportDeps
  polar: PolarArchiveImportDeps
  appleHealth: AppleHealthArchiveImportDeps
  oura: OuraArchiveImportDeps
  withings: WithingsArchiveImportDeps
  zero: ZeroArchiveImportDeps
  activityFiles: ActivityFilesArchiveImportDeps
  lastfm: LastfmArchiveImportDeps
  onActivityMutated?: ActivityNotifier
  /** One file's import, joined by a resend while it runs; shared by every caller of the same process. */
  inFlight: InFlightWork<ArchiveImportResult<FileOutcome>>
  /** Runs one account's file imports one at a time, null when too many wait; shared by every caller of the same process. */
  inUserTurn: ReturnType<typeof createUserTurns>
  gunzip: typeof gunzipCapped
  parseActivityFile: ActivityFileReader
}

export interface ArchiveImportContext {
  user: string
  run: ArchiveImportRunRecord
  deps: ArchiveImportDeps
}

export interface FileOutcome {
  outcome: ArchiveImportOutcome
  message?: string
  activity_id?: string
}

/** What a source knows about its archive; the service handles runs, decoding and classification. */
export interface ArchiveImportAdapter {
  /** Reads an index file and records the items it lists as `indexed`. */
  ingestIndex: (ctx: ArchiveImportContext, path: string, bytes: Uint8Array) => Promise<FileOutcome>
  /** Of these item paths, the ones whose file is still needed; settles the rest (e.g. as duplicates). */
  neededItems: (ctx: ArchiveImportContext, paths: string[]) => Promise<string[]>
  importItem: (ctx: ArchiveImportContext, path: string, bytes: Uint8Array) => Promise<FileOutcome>
  /** Settles the first `limit` items still `indexed`, each of them. */
  complete: (ctx: ArchiveImportContext, limit: number) => Promise<void>
}
