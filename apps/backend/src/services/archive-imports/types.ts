import type { ArchiveImportOutcome } from '@aurboda/api-spec'

import type {
  ArchiveImportRunRecord,
  createArchiveImportRun,
  findActivityByExternalId,
  findActivityStatesByExternalIds,
  findActivityTrackStatesByExternalIds,
  findArchiveImportItemsInRange,
  findLiveActivityNear,
  findRawRecordExternalIds,
  getArchiveImportItem,
  getArchiveImportItems,
  getArchiveImportRun,
  listArchiveImportItems,
  listArchiveImportRuns,
  listIndexedArchiveImportItems,
  markActivityDetailSynced,
  setArchiveImportItemOutcomes,
  updateArchiveImportRun,
  upsertArchiveImportIndexItems,
} from '../../db/index.ts'
import type { GarminProcessDeps } from '../../integrations/garmin/process.ts'
import type { StravaProcessDeps } from '../../integrations/strava/process.ts'
import type { ActivityNotifier } from '../deduction-queue.ts'

export interface ArchiveImportDb {
  createRun: typeof createArchiveImportRun
  getRun: typeof getArchiveImportRun
  listRuns: typeof listArchiveImportRuns
  updateRun: typeof updateArchiveImportRun
  upsertIndexItems: typeof upsertArchiveImportIndexItems
  getItem: typeof getArchiveImportItem
  getItems: typeof getArchiveImportItems
  setItemOutcomes: typeof setArchiveImportItemOutcomes
  listItems: typeof listArchiveImportItems
  listIndexedItems: typeof listIndexedArchiveImportItems
  findItemsInRange: typeof findArchiveImportItemsInRange
  findActivityStates: typeof findActivityStatesByExternalIds
  findActivityTrackStates: typeof findActivityTrackStatesByExternalIds
}

/** What the Garmin export import needs beyond the Garmin sync's processing. */
export interface GarminArchiveImportDeps {
  process: GarminProcessDeps
  findActivityByExternalId: typeof findActivityByExternalId
  findLiveActivityNear: typeof findLiveActivityNear
  findRawRecordExternalIds: typeof findRawRecordExternalIds
  markActivityDetailSynced: typeof markActivityDetailSynced
  onTrackWritten?: (user: string, activityId: string) => void
}

export interface ArchiveImportDeps {
  db: ArchiveImportDb
  strava: StravaProcessDeps
  garmin: GarminArchiveImportDeps
  onActivityMutated?: ActivityNotifier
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
