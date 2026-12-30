import {
  importFolderProviderSchema,
  setDropboxFolderBodySchema,
  setImportFolderToolSchema,
  setNextcloudFilesFolderBodySchema,
} from '@aurboda/api-spec'

import type { DropboxService } from '../services/dropbox.ts'
import type { NextcloudToolService } from './nextcloud-tools.ts'

import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'
import { answerFromNextcloud } from './nextcloud-tools.ts'

export interface SourceConnectionToolDeps {
  dropbox?: Pick<DropboxService, 'getFolder' | 'setFolder'>
  nextcloud?: Pick<NextcloudToolService, 'getConnection' | 'setFilesFolder'>
}

const NO_DROPBOX = 'Dropbox integration is not available on this server.'

const issues = (error: { issues: { message: string }[] }): string =>
  error.issues.map(({ message }) => message).join('; ')

export const registerSourceConnectionTools = (
  server: McpServer,
  user: string,
  { dropbox, nextcloud }: SourceConnectionToolDeps,
) => {
  const setDropboxFolder = async (folderPath: string | null) => {
    if (!dropbox) return errorResponse(NO_DROPBOX)
    if (folderPath === null) {
      return errorResponse(
        'provider "dropbox" always imports from a folder: give a folder_path, / for all files.',
      )
    }
    const body = setDropboxFolderBodySchema.safeParse({ folder_path: folderPath })
    if (!body.success) return errorResponse(issues(body.error))
    return jsonResponse(await dropbox.setFolder(user, body.data.folder_path))
  }

  const setNextcloudFolder = async (folderPath: string | null) => {
    const body = setNextcloudFilesFolderBodySchema.safeParse({ folder_path: folderPath })
    if (!body.success) return errorResponse(issues(body.error))
    return answerFromNextcloud(nextcloud, (service) => service.setFilesFolder(user, body.data.folder_path))
  }

  server.tool(
    'get_source_connection',
    `Whether Dropbox or Nextcloud is connected, and as which account. The same as GET /dropbox/folder and GET /nextcloud.
- dropbox: also the folder whose activity files are imported (default /Apps/WahooFitness, where the Wahoo app saves rides), and the account email.
- nextcloud: the server and login name, and a sign-in that is waiting to be finished. Asks nothing of Nextcloud. The folder it imports from is read with get_nextcloud_files_folder.`,
    { provider: importFolderProviderSchema },
    async ({ provider }) => {
      if (provider === 'nextcloud') {
        return answerFromNextcloud(nextcloud, (service) => service.getConnection(user))
      }
      return dropbox ? jsonResponse(await dropbox.getFolder(user)) : errorResponse(NO_DROPBOX)
    },
  )

  server.tool(
    'set_import_folder',
    `Choose the one folder in Dropbox or Nextcloud whose activity files (FIT, GPX, TCX) are imported, with its subfolders. A new folder is read from the start at the next sync, and a file imported before is recognised by its content and not imported twice. Activities already imported stay. Call sync_source afterwards to read it now. The same as PUT /dropbox/folder and PUT /nextcloud/files/folder.
- dropbox: \`/\` for the whole Dropbox. It always has a folder.
- nextcloud: a path such as \`/Sport/Rides\`, \`/\` for all files, or null to import none. list_nextcloud (kind folders) finds it. Nothing is ever written to Nextcloud.`,
    { ...setImportFolderToolSchema.shape },
    ({ folder_path, provider }) =>
      provider === 'dropbox' ? setDropboxFolder(folder_path) : setNextcloudFolder(folder_path),
  )
}
