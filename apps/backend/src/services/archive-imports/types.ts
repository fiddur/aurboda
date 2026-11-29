import type { ArchiveImportOutcome } from '@aurboda/api-spec'

import type {
  ArchiveImportRunRecord,
  createArchiveImportRun,
  findActivityStatesByExternalIds,
  getArchiveImportItem,
  getArchiveImportItems,
  getArchiveImportRun,
  listArchiveImportItems,
  listArchiveImportRuns,
  listIndexedArchiveImportItems,
  setArchiveImportItemOutcomes,
  updateArchiveImportRun,
  upsertArchiveImportIndexItems,
} from '../../db/index.ts'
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
  findActivityStates: typeof findActivityStatesByExternalIds
}

export interface ArchiveImportDeps {
  db: ArchiveImportDb
  strava: StravaProcessDeps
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
  /** Settles every item still `indexed`. */
  complete: (ctx: ArchiveImportContext) => Promise<void>
}
