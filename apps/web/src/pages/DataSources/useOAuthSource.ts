import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import {
  completeOAuth,
  disconnectOAuth,
  fetchProviderSyncStatus,
  fetchUserSettings,
  getOAuthConnectUrl,
  type OAuthProvider,
  type SyncProvider,
} from '../../state/api'
import { auth } from '../../state/auth'
import { callbackErrorText, useOAuthCompletion } from './oauthReturn'
import { type FlaggedOAuthProvider, oauthConnectionState, syncStatusQueryKey } from './oauthSource'
import { invalidateSourceQueries } from './sourceQueries'
import { refetchWhileSyncing } from './syncPolling'

/**
 * The page-level state of an OAuth source: the user settings, the connection flags, the sync status
 * (polled while a pass runs) and a refresh for after connecting or disconnecting.
 */
export function useOAuthSource<P extends SyncProvider & FlaggedOAuthProvider>(provider: P) {
  const isLoggedIn = !!auth.value.token
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })
  const { isConnected, isConfigured } = oauthConnectionState(userSettings, provider)

  const { data: syncStatus, isLoading: syncStatusLoading } = useQuery({
    enabled: isLoggedIn && isConnected,
    queryFn: () => fetchProviderSyncStatus(provider),
    queryKey: syncStatusQueryKey(provider),
    refetchInterval: (query) => refetchWhileSyncing(query.state.data),
  })

  const refresh = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey(provider) })
  }, [queryClient, provider])

  return {
    isConfigured,
    isConnected,
    isLoading,
    isLoggedIn,
    refresh,
    syncStatus,
    syncStatusLoading,
    userSettings,
  }
}

export interface OAuthConnectionOptions {
  provider: OAuthProvider
  providerName: string
  onChanged: () => Promise<void>
  /** Asked before disconnecting; no question when absent. */
  confirmDisconnect?: string
}

/** Connect, disconnect and finishing a sign-in handed back to the page. Mount only for a signed-in user. */
export function useOAuthConnection({
  provider,
  providerName,
  onChanged,
  confirmDisconnect,
}: OAuthConnectionOptions) {
  const [error, setError] = useState<string | null>(() => callbackErrorText(providerName))
  const [disconnecting, setDisconnecting] = useState(false)

  const complete = useCallback(
    (code: string, state: string) => completeOAuth(provider, code, state),
    [provider],
  )
  const finishing = useOAuthCompletion({ complete, onChanged, provider, providerName, setError })

  const connect = useCallback(async () => {
    try {
      window.location.href = await getOAuthConnectUrl(provider, providerName)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to start the ${providerName} connection`)
    }
  }, [provider, providerName])

  const disconnect = useCallback(async () => {
    if (confirmDisconnect && !confirm(confirmDisconnect)) return
    setDisconnecting(true)
    try {
      await disconnectOAuth(provider)
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect')
    } finally {
      setDisconnecting(false)
    }
  }, [confirmDisconnect, onChanged, provider])

  return { connect, disconnect, disconnecting, error, finishing }
}
