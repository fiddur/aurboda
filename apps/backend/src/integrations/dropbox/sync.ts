/**
 * One pass over the chosen Dropbox folder: list what changed since the stored cursor (everything on
 * the first pass), download each activity file and send it through an archive import of the source
 * `activity_files`, one run per pass, so it lands exactly as a manual upload and shows in the import
 * history. The cursor is stored only once every file of its page is handled, so a pass cut short
 * lists those files again; the importer recognises a file it has seen by its content. A download that
 * fails for a while (429, 5xx, network, timeout) ends the pass there, so its page is listed again next time.
 */
import { archiveImportSourceInfo, classifyArchivePath } from '@aurboda/api-spec'
import { addMinutes, addSeconds } from 'date-fns'

import type { DropboxFolder, SyncState } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type {
  DropboxApiError,
  DropboxClient,
  DropboxEntry,
  DropboxFileEntry,
  DropboxListPage,
} from './client.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { rateLimitedState } from '../../services/sync-hold.ts'
import { DROPBOX_PROVIDER, isDropboxApiError, isOversizedDownload } from './client.ts'

export const DROPBOX_DATA_TYPE = 'files'
/** Dropbox names how long to wait on a 429; this is for one that does not. */
const RATE_LIMIT_FALLBACK_MINUTES = 5
const MAX_RATE_LIMIT_HOLD_SECONDS = 24 * 60 * 60
const SYNCING_HEARTBEAT_FILES = 10

export interface DropboxSyncDeps {
  client: Pick<
    DropboxClient,
    'download' | 'getAccessToken' | 'isConnected' | 'listFolder' | 'listFolderContinue'
  >
  getFolder: (user: string) => Promise<DropboxFolder>
  setCursor: (user: string, folderPath: string, cursor: string | null) => Promise<boolean>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  imports: ServerSideActivityFileImports
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface DropboxSyncResult {
  status: 'success' | 'error' | 'rate_limited' | 'not_connected'
  files_found: number
  files_imported: number
  files_failed: number
  error?: string
  retry_after?: Date
}

const activityFiles = archiveImportSourceInfo('activity_files')

const isActivityFile = (entry: DropboxEntry): entry is DropboxFileEntry =>
  entry['.tag'] === 'file' && classifyArchivePath(activityFiles, entry.path_display ?? entry.name) === 'item'

/** The activity files of a page that are small enough to import; the rest are audited and left out. */
export const importableFiles = (
  entries: DropboxEntry[],
  warnOversized: (file: DropboxFileEntry) => void,
): DropboxFileEntry[] =>
  entries.filter(isActivityFile).filter((file) => {
    if (file.size <= MAX_ACTIVITY_FILE_BYTES) return true
    warnOversized(file)
    return false
  })

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const isPathNotFound = (error: unknown): boolean =>
  isDropboxApiError(error) && error.status === 409 && error.summary.startsWith('path/not_found')

const isCursorReset = (error: unknown): boolean =>
  isDropboxApiError(error) && error.status === 409 && error.summary.startsWith('reset')

const isAuthFailure = (error: unknown): boolean => isDropboxApiError(error) && error.status === 401

const isRateLimit = (error: unknown): error is DropboxApiError =>
  isDropboxApiError(error) && error.status === 429

/** A download error that says nothing about the file: trying it again later may well work. */
const isTransient = (error: unknown): boolean =>
  !isOversizedDownload(error) && (!isDropboxApiError(error) || error.status === 429 || error.status >= 500)

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: DROPBOX_DATA_TYPE,
  provider: DROPBOX_PROVIDER,
  status,
  ...extra,
})

export const syncDropboxFolder = async (user: string, deps: DropboxSyncDeps): Promise<DropboxSyncResult> => {
  const counts = { files_failed: 0, files_found: 0, files_imported: 0 }
  if (!(await deps.client.isConnected(user))) return { ...counts, status: 'not_connected' }

  await deps.upsertSyncState(user, syncState('syncing'))
  let folderPath = ''
  let runId: string | null = null

  try {
    const folder = await deps.getFolder(user)
    folderPath = folder.folder_path
    // Asked for again before each page: a pass over a large folder can outlast one access token.
    let token = await deps.client.getAccessToken(user)
    const firstPage = async (): Promise<DropboxListPage> => {
      if (!folder.cursor) return deps.client.listFolder(token, folder.folder_path)
      try {
        return await deps.client.listFolderContinue(token, folder.cursor)
      } catch (error) {
        if (!isCursorReset(error)) throw error
        deps.auditInfo(user, 'sync', 'Dropbox reset the folder cursor; listing the folder from the start')
        return deps.client.listFolder(token, folder.folder_path)
      }
    }

    const importOne = async (run: string, file: DropboxFileEntry): Promise<void> => {
      const path = file.path_display ?? file.path_lower ?? file.name
      let bytes: Uint8Array
      try {
        bytes = await deps.client.download(token, file.id, file.size)
      } catch (error) {
        if (isAuthFailure(error) || isTransient(error)) throw error
        counts.files_failed++
        await deps.imports.recordFailed(user, run, `dropbox:${file.id}`, `${path}: ${errorText(error)}`)
        return
      }
      const imported = await deps.imports.importFile(user, run, path, bytes)
      if (!imported.ok) {
        if (imported.runClosed) {
          throw new Error(`The import of this Dropbox sync was closed: ${imported.error}`)
        }
        counts.files_failed++
        await deps.imports.recordFailed(user, run, `dropbox:${file.id}`, `${path}: ${imported.error}`)
        return
      }
      if (imported.outcome === 'failed') counts.files_failed++
      if (imported.outcome === 'imported' || imported.outcome === 'updated') counts.files_imported++
    }

    let page = await firstPage()
    for (;;) {
      const files = importableFiles(page.entries, (file) =>
        deps.auditWarn(user, 'sync', 'Dropbox file too large to import, skipped', {
          path: file.path_display ?? file.name,
          size: file.size,
        }),
      )
      counts.files_found += files.length
      for (const [index, file] of files.entries()) {
        runId ??= await deps.imports.start(user, 'dropbox')
        await importOne(runId, file)
        if ((index + 1) % SYNCING_HEARTBEAT_FILES === 0) {
          await deps.upsertSyncState(user, syncState('syncing'))
        }
      }
      if (!(await deps.setCursor(user, folder.folder_path, page.cursor))) {
        deps.auditInfo(user, 'sync', 'Dropbox folder changed during a sync; the next sync lists the new one')
        break
      }
      if (!page.has_more) break
      await deps.upsertSyncState(user, syncState('syncing'))
      token = await deps.client.getAccessToken(user)
      page = await deps.client.listFolderContinue(token, page.cursor)
    }

    if (runId) await deps.imports.complete(user, runId)
    await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
    if (counts.files_found > 0) {
      deps.auditInfo(user, 'sync', 'Dropbox sync imported activity files', { ...counts })
    }
    return { ...counts, status: 'success' }
  } catch (error) {
    if (runId) await deps.imports.complete(user, runId).catch(() => undefined)
    if (isRateLimit(error)) {
      const now = deps.now()
      const retryAfter = error.retry_after_seconds
        ? addSeconds(now, Math.min(error.retry_after_seconds, MAX_RATE_LIMIT_HOLD_SECONDS))
        : addMinutes(now, RATE_LIMIT_FALLBACK_MINUTES)
      await deps.upsertSyncState(user, {
        ...syncState('rate_limited'),
        ...rateLimitedState(retryAfter, 'Rate limited by the Dropbox API'),
      })
      deps.auditInfo(user, 'sync', 'Dropbox rate limit reached; the next sync goes on from here', {
        ...counts,
        retry_after: retryAfter.toISOString(),
      })
      return { ...counts, retry_after: retryAfter, status: 'rate_limited' }
    }
    const message = isPathNotFound(error) ? `Folder ${folderPath} not found in Dropbox` : errorText(error)
    await deps.upsertSyncState(user, syncState('error', { error_message: message }))
    deps.auditWarn(user, 'sync', 'Dropbox sync failed', { error: message })
    return { ...counts, error: message, status: 'error' }
  }
}
