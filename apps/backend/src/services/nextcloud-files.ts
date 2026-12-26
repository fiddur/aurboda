import type { NextcloudFilesFolderResponse, NextcloudFoldersResponse } from '@aurboda/api-spec'

import type { NextcloudConnection } from '../db/index.ts'
import type { FolderListing } from '../integrations/dav/files.ts'
import type { NextcloudClient } from '../integrations/nextcloud/client.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import {
  type NextcloudFilesSyncDeps,
  type NextcloudFilesSyncResult,
  syncNextcloudFiles,
} from '../integrations/nextcloud/files-sync.ts'

export interface NextcloudFilesDeps extends Omit<NextcloudFilesSyncDeps, 'downloadFile' | 'listFolder'> {
  client: Pick<NextcloudClient, 'downloadFile' | 'listFolder'>
  /** Another folder, or none, also forgets which files were handled. */
  setFolder: (user: string, path: string | null) => Promise<void>
}

/** 404 for a path that is not there, 207 for one that is a file. */
const isNoFolder = (error: unknown): boolean =>
  error instanceof NextcloudApiError && (error.status === 404 || error.status === 207)

export const createNextcloudFilesService = ({ client, setFolder, ...deps }: NextcloudFilesDeps) => {
  const listFolder = async (user: string, path: string): Promise<FolderListing> => {
    const connection: NextcloudConnection | null = await deps.getConnection(user)
    if (!connection) throw new NextcloudInputError('Nextcloud is not connected')
    try {
      return await client.listFolder(connection, path)
    } catch (error) {
      if (isNoFolder(error)) throw new NextcloudInputError(`No folder ${path} in your Nextcloud files`)
      throw error
    }
  }

  return {
    async getFolder(user: string): Promise<NextcloudFilesFolderResponse> {
      return { folder_path: await deps.getFolder(user), success: true }
    },

    async setFolder(user: string, path: string | null): Promise<NextcloudFilesFolderResponse> {
      if (path !== null) await listFolder(user, path)
      else if (!(await deps.getConnection(user))) throw new NextcloudInputError('Nextcloud is not connected')
      await setFolder(user, path)
      return { folder_path: path, success: true }
    },

    async listFolders(user: string, path: string): Promise<NextcloudFoldersResponse> {
      const { entries } = await listFolder(user, path)
      return {
        folders: entries
          .filter(({ is_folder }) => is_folder)
          .map((folder) => ({ name: folder.name, path: folder.path.slice(0, -1) }))
          .toSorted((a, b) => a.name.localeCompare(b.name)),
        path,
        success: true,
      }
    },

    /** Forgets the folder and which files were handled. */
    clearFiles: (user: string): Promise<void> => setFolder(user, null),

    syncFiles: (user: string): Promise<NextcloudFilesSyncResult> =>
      syncNextcloudFiles(user, {
        ...deps,
        downloadFile: client.downloadFile,
        listFolder: client.listFolder,
      }),
  }
}

export type NextcloudFilesService = ReturnType<typeof createNextcloudFilesService>
