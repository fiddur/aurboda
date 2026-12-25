import type { ConnectedApp } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { websiteHost } from '../pages/OAuthAuthorize/request'
import { apiErrorMessage } from '../state/api'
import { disconnectApp, listConnectedApps } from '../state/api/oauth-consent'
import { formatTokenDate } from './api-tokens'
import { connectedAppAccess, disconnectConfirmMessage } from './connected-apps'
import { SettingsSection } from './SettingsSection'
import './ApiTokensSettings.css'

export function ConnectedAppsSettings() {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)

  const {
    data: apps,
    error: loadError,
    isLoading,
  } = useQuery({ queryFn: listConnectedApps, queryKey: ['connectedApps'] })

  const disconnectMut = useMutation({
    mutationFn: disconnectApp,
    onError: (err) => setError(apiErrorMessage(err, 'The app could not be disconnected')),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['connectedApps'] }),
  })

  const onDisconnect = (app: ConnectedApp) => {
    if (window.confirm(disconnectConfirmMessage(app.name))) {
      setError(null)
      disconnectMut.mutate(app.client_id)
    }
  }

  const shownError =
    error ?? (loadError ? apiErrorMessage(loadError, 'The connected apps could not be loaded') : null)

  return (
    <SettingsSection
      id="connected-apps"
      title="Connected apps"
      description="Apps you allowed to use your account. Each can do only what is listed under it. Disconnect one you no longer use. Apps stay connected after a password change or reset."
      isLoading={isLoading}
    >
      {shownError && <p class="error">{shownError}</p>}
      {apps?.length === 0 && <p class="no-data">No apps are connected.</p>}
      {apps && apps.length > 0 && (
        <ul class="api-tokens-list">
          {apps.map((app) => (
            <ConnectedAppItem
              key={app.client_id}
              app={app}
              disabled={disconnectMut.isPending}
              onDisconnect={() => onDisconnect(app)}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  )
}

function ConnectedAppItem({
  app,
  disabled,
  onDisconnect,
}: {
  app: ConnectedApp
  disabled: boolean
  onDisconnect: () => void
}) {
  const host = websiteHost(app.website)
  return (
    <li class="api-tokens-item">
      <div class="api-tokens-item-text">
        <span class="api-tokens-name">{app.name}</span>
        {host && <span class="api-tokens-dates">{host}</span>}
        <span>{connectedAppAccess(app.scopes)}</span>
        <span class="api-tokens-dates">Connected {formatTokenDate(app.connected_at)}</span>
      </div>
      <button type="button" disabled={disabled} onClick={onDisconnect}>
        Disconnect
      </button>
    </li>
  )
}
