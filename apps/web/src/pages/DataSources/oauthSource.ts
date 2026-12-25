import type {
  DropboxSyncStart,
  NextcloudSyncStart,
  UserSettingsResponse,
  WahooSyncStart,
} from '@aurboda/api-spec'

import type { OAuthProvider, SyncProvider } from '../../state/api'

export const syncStatusQueryKey = (provider: OAuthProvider | SyncProvider) => [`${provider}SyncStatus`]

/** The line shown after "Sync now", or null while the pass runs and the status bar says so. */
export const syncStartText = (
  status: DropboxSyncStart | NextcloudSyncStart | WahooSyncStart | undefined,
  providerName: string,
): string | null => {
  if (status === 'already_syncing') return 'A sync is already running.'
  if (status === 'not_connected') return `${providerName} is not connected.`
  return null
}

/** Providers whose user settings carry both a `_connected` and a `_configured` flag. */
export type FlaggedOAuthProvider = {
  [P in OAuthProvider]: `${P}_connected` | `${P}_configured` extends keyof UserSettingsResponse ? P : never
}[OAuthProvider]

/** Whether the provider is connected for this user and configured on the server. */
export const oauthConnectionState = (
  settings: UserSettingsResponse | undefined,
  provider: FlaggedOAuthProvider,
): { isConnected: boolean; isConfigured: boolean } => ({
  isConfigured: settings?.[`${provider}_configured`] ?? false,
  isConnected: settings?.[`${provider}_connected`] ?? false,
})
