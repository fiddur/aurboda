import type { DropboxFolderResponse } from '@aurboda/api-spec'

import type { SyncState } from '../db/index.ts'
import type { DropboxClient } from '../integrations/dropbox/client.ts'
import type { DropboxSyncResult } from '../integrations/dropbox/sync.ts'

import { DROPBOX_PROVIDER } from '../integrations/dropbox/client.ts'
import { DROPBOX_DATA_TYPE } from '../integrations/dropbox/sync.ts'
import { createBackgroundSync } from './background-sync.ts'

export interface DropboxServiceDeps {
  client: Pick<DropboxClient, 'disconnect' | 'getAccessToken' | 'getAccountEmail' | 'isConnected'>
  /** One pass over the folder (`syncDropboxFolder` with its deps). */
  runPass: (user: string) => Promise<DropboxSyncResult>
  getFolder: (user: string) => Promise<{ folder_path: string; account_email: string | null }>
  setAccountEmail: (user: string, email: string) => Promise<void>
  setFolderPath: (user: string, folderPath: string) => Promise<void>
  /** `resetProviderSyncState(user, 'dropbox')`: forgets the sync state and the listing position. */
  resetSyncState: (user: string) => Promise<void>
  /** The sync states as the status routes show them, a stale `syncing` already read as idle. */
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
}

export const createDropboxService = (deps: DropboxServiceDeps) => {
  const sync = createBackgroundSync({
    dataTypes: [DROPBOX_DATA_TYPE],
    getVisibleSyncStates: deps.getVisibleSyncStates,
    isConnected: (user) => deps.client.isConnected(user),
    provider: DROPBOX_PROVIDER,
    runPass: deps.runPass,
  })

  /** Asks Dropbox only when no email is stored, as for a grant from before the email was kept. */
  const accountEmail = async (user: string, stored: string | null): Promise<string | undefined> => {
    if (stored) return stored
    const fetched = await deps.client
      .getAccessToken(user)
      .then((token) => deps.client.getAccountEmail(token))
      .catch(() => undefined)
    if (fetched) await deps.setAccountEmail(user, fetched)
    return fetched
  }

  const getFolder = async (user: string): Promise<DropboxFolderResponse> => {
    const [folder, connected] = await Promise.all([deps.getFolder(user), deps.client.isConnected(user)])
    const account_email = connected ? await accountEmail(user, folder.account_email) : undefined
    return {
      connected,
      folder_path: folder.folder_path,
      success: true,
      ...(account_email ? { account_email } : {}),
    }
  }

  return {
    startSync: sync.startSync,
    syncNow: sync.syncNow,

    isConnected: (user: string) => deps.client.isConnected(user),

    getFolder,

    async setFolder(user: string, folderPath: string): Promise<DropboxFolderResponse> {
      await deps.setFolderPath(user, folderPath)
      return getFolder(user)
    },

    async disconnect(user: string): Promise<void> {
      await deps.client.disconnect(user)
      await deps.resetSyncState(user)
    },
  }
}

export type DropboxService = ReturnType<typeof createDropboxService>
