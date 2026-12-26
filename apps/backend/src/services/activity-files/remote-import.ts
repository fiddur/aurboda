import { archiveImportSourceInfo, classifyArchivePath } from '@aurboda/api-spec'

import type { ServerSideActivityFileImports } from '../archive-imports/server-side.ts'

const activityFiles = archiveImportSourceInfo('activity_files')

export const isActivityFilePath = (path: string): boolean =>
  classifyArchivePath(activityFiles, path) === 'item'

export type RemoteImportOutcome = 'imported' | 'failed' | 'other'

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Downloads one file and sends it through the import run, which `run` opens or names once there is something
 * to put in it. What goes wrong with the file is recorded as its failure; a download error that `isFileError`
 * does not blame on the file is thrown on, for the pass to deal with.
 */
export const importRemoteFile = async (
  imports: ServerSideActivityFileImports,
  user: string,
  run: () => Promise<string>,
  { key, path }: { key: string; path: string },
  download: () => Promise<Uint8Array>,
  isFileError: (error: unknown) => boolean,
): Promise<RemoteImportOutcome> => {
  let bytes: Uint8Array
  try {
    bytes = await download()
  } catch (error) {
    if (!isFileError(error)) throw error
    await imports.recordFailed(user, await run(), key, `${path}: ${errorText(error)}`)
    return 'failed'
  }
  const runId = await run()
  const imported = await imports.importFile(user, runId, path, bytes)
  if (!imported.ok) {
    if (imported.runClosed) throw new Error(`The import of this sync was closed: ${imported.error}`)
    await imports.recordFailed(user, runId, key, `${path}: ${imported.error}`)
    return 'failed'
  }
  if (imported.outcome === 'failed') return 'failed'
  return imported.outcome === 'imported' || imported.outcome === 'updated' ? 'imported' : 'other'
}
