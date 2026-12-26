/**
 * One pass over the chosen Nextcloud folder: walk it depth first and send each activity file that is new or
 * changed through an archive import of the source `activity_files`, one run per pass. A folder's ETag changes
 * when anything below it does, so a subfolder handled in full is not opened again while its ETag stands. A
 * folder is remembered only once everything below it was handled, so a pass cut short goes on where it was,
 * and a file or subfolder that could not be read is tried again without holding up the rest.
 */
import { min, subHours } from 'date-fns'

import type { NextcloudConnection, NextcloudFileSeen, SyncState } from '../../db/index.ts'
import type { ServerSideActivityFileImports } from '../../services/archive-imports/server-side.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { FolderEntry, FolderListing } from '../dav/files.ts'

import { MAX_ACTIVITY_FILE_BYTES } from '../../services/activity-files/parse.ts'
import { importRemoteFile, isActivityFilePath } from '../../services/activity-files/remote-import.ts'
import { asFolderPath } from '../dav/files.ts'
import { isOversizedAnswer, NextcloudApiError } from './errors.ts'
import { NEXTCLOUD_PROVIDER } from './sync.ts'

export const NEXTCLOUD_FILES_DATA_TYPE = 'files'

/** Storage mounted from elsewhere may change without a new ETag on the folders above. */
const RELIST_HOURS = 24
const MAX_FOLDERS_PER_PASS = 2000
const MAX_LEVELS_BELOW = 32
const SYNCING_HEARTBEAT_FILES = 10
/** After this many downloads or listings in a row without an answer, the pass asks whether Nextcloud is up. */
const MAX_UNANSWERED_IN_A_ROW = 3
/** A download may wait minutes for no answer, so a pass goes on past only so many such rows. */
const MAX_UNANSWERED_ROWS_PER_PASS = 10

export interface NextcloudFilesSyncDeps {
  getConnection: (user: string) => Promise<NextcloudConnection | null>
  getFolder: (user: string) => Promise<string | null>
  listFolder: (connection: NextcloudConnection, path: string) => Promise<FolderListing>
  downloadFile: (connection: NextcloudConnection, path: string, maxBytes: number) => Promise<Uint8Array>
  listSeen: (user: string) => Promise<NextcloudFileSeen[]>
  markSeen: (user: string, seen: NextcloudFileSeen) => Promise<void>
  deleteSeen: (user: string, paths: string[]) => Promise<void>
  deleteSeenBelow: (user: string, folderPath: string) => Promise<void>
  imports: ServerSideActivityFileImports
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface NextcloudFilesSyncResult {
  /** New and changed activity files that were sent to the importer. */
  files_found: number
  files_imported: number
  files_failed: number
  folders_listed: number
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const statusOf = (error: unknown): number | undefined =>
  error instanceof NextcloudApiError ? error.status : undefined

const LOCKED = 423
const NOT_ABOUT_THE_FILE = [401, LOCKED, 429]
/** Nextcloud asks to be left alone: a refused sign-in slows down every request, as does going on at a 429. */
const ENDS_THE_PASS = [401, 429]

/** Nextcloud did not get as far as saying anything of the file or folder. */
const isUnanswered = (error: unknown): boolean => {
  if (!(error instanceof NextcloudApiError) || isOversizedAnswer(error)) return false
  return error.status === undefined || error.status >= 500
}

const isFileError = (error: unknown): boolean => {
  if (isOversizedAnswer(error)) return true
  const status = statusOf(error)
  return status !== undefined && status >= 400 && status < 500 && !NOT_ABOUT_THE_FILE.includes(status)
}

const parentOf = (path: string): string => path.slice(0, path.replace(/\/$/, '').lastIndexOf('/') + 1)

/** What is remembered in or below each folder, by the path of its direct child. */
const rememberedIn = (paths: Iterable<string>): Map<string, Set<string>> => {
  const children = new Map<string, Set<string>>()
  const add = (path: string): void => {
    if (path === '/') return
    const parent = parentOf(path)
    const siblings = children.get(parent) ?? new Set()
    if (siblings.has(path)) return
    children.set(parent, siblings.add(path))
    add(parent)
  }
  for (const path of paths) add(path)
  return children
}

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: NEXTCLOUD_FILES_DATA_TYPE,
  provider: NEXTCLOUD_PROVIDER,
  status,
  ...extra,
})

export const syncNextcloudFiles = async (
  user: string,
  deps: NextcloudFilesSyncDeps,
): Promise<NextcloudFilesSyncResult> => {
  const counts: NextcloudFilesSyncResult = {
    files_failed: 0,
    files_found: 0,
    files_imported: 0,
    folders_listed: 0,
  }
  if (!(await deps.getConnection(user))) return counts
  const chosen = await deps.getFolder(user)
  if (chosen === null) {
    await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
    return counts
  }

  await deps.upsertSyncState(user, syncState('syncing'))
  let runId: string | null = null
  let stopped = false
  let tooDeep = false
  let unanswered = 0
  let unansweredRows = 0
  const left: { path: string; message: string }[] = []

  const openRun = async (): Promise<string> => (runId ??= await deps.imports.start(user, 'nextcloud'))

  const stop = (why: string): null => {
    stopped = true
    deps.auditInfo(user, 'sync', why, { ...counts })
    return null
  }

  /**
   * Leaves a file or folder for the next pass. A few in a row without an answer may be Nextcloud going down or
   * may be those few, which a count alone cannot tell and which would end every pass at the same place, so the
   * folder they are in is listed once more: the pass goes on when that is answered.
   */
  const leave = async (connection: NextcloudConnection, path: string, error: unknown): Promise<void> => {
    left.push({ message: errorText(error), path })
    if (!isUnanswered(error)) return
    unanswered++
    if (unanswered < MAX_UNANSWERED_IN_A_ROW) return
    await deps.listFolder(connection, parentOf(path)).catch((probeError: unknown) => {
      if (ENDS_THE_PASS.includes(statusOf(probeError) ?? 0)) throw probeError
      throw new Error(`Nextcloud stopped answering at ${path}: ${errorText(error)}`, { cause: error })
    })
    unanswered = 0
    unansweredRows++
    if (unansweredRows >= MAX_UNANSWERED_ROWS_PER_PASS) {
      stop('Nextcloud left too much unanswered in one sync; the next sync goes on with the rest')
    } else {
      await deps.upsertSyncState(user, syncState('syncing'))
    }
  }

  try {
    const seen = new Map((await deps.listSeen(user)).map((row) => [row.path, row]))
    const remembered = rememberedIn(seen.keys())

    const markSeen = async (path: string, etag: string | undefined, seen_at: Date): Promise<void> => {
      if (etag !== undefined) await deps.markSeen(user, { etag, path, seen_at })
    }

    /** False when the file has to be looked at again by the next pass. */
    const handleFile = async (connection: NextcloudConnection, file: FolderEntry): Promise<boolean> => {
      const { etag, path, size } = file
      if (etag !== undefined && seen.get(path)?.etag === etag) return true
      if (stopped) return false
      if (size !== undefined && size > MAX_ACTIVITY_FILE_BYTES) {
        deps.auditWarn(user, 'sync', 'Nextcloud file too large to import, skipped', { path, size })
        await markSeen(path, etag, deps.now())
        return true
      }
      try {
        const outcome = await importRemoteFile(
          deps.imports,
          user,
          openRun,
          { key: `nextcloud:${path}`, path },
          () => deps.downloadFile(connection, path, size ?? MAX_ACTIVITY_FILE_BYTES),
          isFileError,
        )
        counts.files_found++
        if (outcome === 'failed') counts.files_failed++
        if (outcome === 'imported') counts.files_imported++
      } catch (error) {
        if (statusOf(error) === LOCKED) return false
        if (!isUnanswered(error)) throw error
        await leave(connection, path, error)
        return false
      }
      unanswered = 0
      await markSeen(path, etag, deps.now())
      if (counts.files_found % SYNCING_HEARTBEAT_FILES === 0) {
        await deps.upsertSyncState(user, syncState('syncing'))
      }
      return true
    }

    const prune = async (folder: string, entries: FolderEntry[]): Promise<void> => {
      const listed = new Set(entries.map(({ path }) => path))
      const gone = [...(remembered.get(folder) ?? [])].filter((path) => !listed.has(path))
      const files = gone.filter((path) => !path.endsWith('/'))
      if (files.length > 0) await deps.deleteSeen(user, files)
      for (const path of gone.filter((other) => other.endsWith('/'))) await deps.deleteSeenBelow(user, path)
    }

    /** Null for a subfolder that is gone since its parent was listed, or that cannot be read this time. */
    const list = async (
      connection: NextcloudConnection,
      folder: string,
      level: number,
    ): Promise<FolderListing | null> => {
      try {
        const listing = await deps.listFolder(connection, folder)
        unanswered = 0
        return listing
      } catch (error) {
        const status = statusOf(error)
        if (level === 0) {
          if (status !== 404) throw error
          throw new Error(`Folder ${chosen} not found in Nextcloud`, { cause: error })
        }
        if (status === 404) return null
        if (!(error instanceof NextcloudApiError) || ENDS_THE_PASS.includes(status ?? 0)) throw error
        await leave(connection, folder, error)
        return null
      }
    }

    /** The connection to list the next folder with: a sign-in during the pass makes a new one. */
    const mayGoOn = async (): Promise<NextcloudConnection | null> => {
      if (stopped) return null
      if (counts.folders_listed >= MAX_FOLDERS_PER_PASS) {
        return stop(
          'The Nextcloud folder has more folders than one sync lists; the next sync goes on from here',
        )
      }
      const connection = await deps.getConnection(user)
      if (!connection || (await deps.getFolder(user)) !== chosen) {
        return stop('Nextcloud folder changed during a sync; the next sync lists the new one')
      }
      return connection
    }

    /** When a subfolder that need not be opened was last handled. */
    const unchangedSince = ({ etag, path }: FolderEntry): Date | undefined => {
      const row = seen.get(path)
      if (!row || row.etag !== etag) return undefined
      return row.seen_at > subHours(deps.now(), RELIST_HOURS) ? row.seen_at : undefined
    }

    /**
     * Answers when the folder and all below it were last listed, the oldest of them, or null when something in
     * it is left for the next pass.
     */
    const walk = async (folder: string, level: number): Promise<Date | null> => {
      if (level > MAX_LEVELS_BELOW) {
        if (!tooDeep) {
          deps.auditInfo(
            user,
            'sync',
            'Nextcloud folders too many levels below the chosen one are not read',
            {
              levels: MAX_LEVELS_BELOW,
              path: folder,
            },
          )
        }
        tooDeep = true
        return null
      }
      const connection = await mayGoOn()
      if (!connection) return null
      await deps.upsertSyncState(user, syncState('syncing'))
      const listedAt = deps.now()
      const listing = await list(connection, folder, level)
      if (!listing) return null
      counts.folders_listed++
      await prune(folder, listing.entries)

      let handledAt: Date | null = listedAt
      for (const entry of listing.entries.filter(({ is_folder }) => !is_folder)) {
        if (isActivityFilePath(entry.path) && !(await handleFile(connection, entry))) handledAt = null
      }
      for (const entry of listing.entries.filter(({ is_folder }) => is_folder)) {
        const below = unchangedSince(entry) ?? (await walk(entry.path, level + 1))
        handledAt = handledAt && below && min([handledAt, below])
      }
      if (handledAt) await markSeen(folder, listing.etag, handledAt)
      return handledAt
    }

    await walk(asFolderPath(chosen), 0)

    if (runId) await deps.imports.complete(user, runId)
    const [first] = left
    if (first) {
      const more = left.length > 1 ? ` (and ${left.length - 1} more)` : ''
      const message = `Left for the next sync: ${first.path}: ${first.message}${more}`
      await deps.upsertSyncState(
        user,
        syncState('error', { error_message: message, last_sync_time: deps.now() }),
      )
      deps.auditWarn(user, 'sync', 'Nextcloud files sync left files for the next sync', { error: message })
    } else {
      await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
    }
    if (counts.files_found > 0) {
      deps.auditInfo(user, 'sync', 'Nextcloud sync imported activity files', { ...counts })
    }
  } catch (error) {
    if (runId) await deps.imports.complete(user, runId).catch(() => undefined)
    const message = errorText(error)
    await deps.upsertSyncState(
      user,
      syncState('error', {
        auth_failed_at: statusOf(error) === 401 ? deps.now() : undefined,
        error_message: message,
      }),
    )
    deps.auditWarn(user, 'sync', 'Nextcloud files sync failed', { error: message })
  }
  return counts
}
