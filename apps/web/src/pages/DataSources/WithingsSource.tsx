import type { ProviderSyncStatus, WithingsPushStatus } from '@aurboda/api-spec'

import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import { subscribeWithingsPush, syncProvider } from '../../state/api'
import { OAuthConnectionSection } from './OAuthConnectionSection'
import { syncStatusQueryKey } from './oauthSource'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  StaleAlertField,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { useOAuthSource } from './useOAuthSource'
import { withingsSyncError } from './withings'
import './style.css'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Weight', href: '/metric/weight' },
  { label: 'Body fat, lean mass, water and bone mass', href: '/metric/body_fat' },
  { label: 'Height', href: '/metric/height' },
  { label: 'Blood pressure', href: '/metric/blood_pressure_systolic' },
  { label: 'Heart rate (spot measurements)', href: '/metric/heart_rate' },
  { label: 'SpO2', href: '/metric/spo2' },
  { label: 'Body temperature', href: '/metric/body_temperature' },
  { label: 'VO2 max', href: '/metric/vo2_max' },
]

const WITHINGS_DEFAULT_INTERVAL_MINUTES = 60

const DISCONNECT_CONFIRMATION =
  'Disconnect Withings? Aurboda cancels its notifications, forgets the authorization and stops syncing; you will need to connect again to resume. Data already synced is kept.'

const pushText = (push: WithingsPushStatus | undefined): string => {
  if (!push || push.status === 'unknown') return 'Push notifications: not set up yet'
  if (push.status === 'subscribed') return 'Push notifications: subscribed'
  return `Push notifications: failed${push.error ? ` (${push.error})` : ''}`
}

function WithingsPush({ push }: { push: WithingsPushStatus | undefined }) {
  const queryClient = useQueryClient()
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRetry = useCallback(async () => {
    setRetrying(true)
    setError(null)
    try {
      await subscribeWithingsPush()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subscription failed')
    } finally {
      setRetrying(false)
      await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey('withings') })
    }
  }, [queryClient])

  return (
    <section class="settings-section">
      <h2>Push notifications</h2>
      <p class={`field-description${push?.status === 'failed' ? ' warning' : ''}`}>{pushText(push)}</p>
      {push?.status !== 'subscribed' && (
        <>
          <button type="button" class="connect-button" disabled={retrying} onClick={handleRetry}>
            {retrying ? 'Subscribing...' : 'Retry push subscription'}
          </button>
          <p class="field-description">
            Withings checks the notification address when Aurboda subscribes, so it must be reachable from the
            internet. Without push, new measurements still arrive with the regular sync.
          </p>
        </>
      )}
      {error && <p class="field-description warning">{error}</p>}
    </section>
  )
}

function WithingsConnection({
  isConnected,
  isConfigured,
  onChanged,
  syncStates,
  syncStatusLoading,
  push,
}: {
  isConnected: boolean
  isConfigured: boolean
  onChanged: () => Promise<void>
  syncStates: ProviderSyncStatus[] | undefined
  syncStatusLoading: boolean
  push: WithingsPushStatus | undefined
}) {
  const queryClient = useQueryClient()

  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle')
  const [syncMessage, setSyncMessage] = useState<string>('')

  const handleSyncNow = useCallback(async () => {
    const response = await syncProvider('withings', { full_resync: false })
    await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey('withings') })
    const error = withingsSyncError(response)
    if (error) throw new Error(error)
  }, [queryClient])

  const handleFullResync = useCallback(async () => {
    setSyncStatus('syncing')
    setSyncMessage('')
    try {
      const response = await syncProvider('withings', { full_resync: true })
      if (response.result?.status === 'success') {
        setSyncStatus('done')
        setSyncMessage(
          `Wrote ${response.result.points_written} measurements; older years follow in the background`,
        )
      } else {
        setSyncStatus('error')
        setSyncMessage(withingsSyncError(response) ?? '')
      }
      await queryClient.invalidateQueries()
    } catch (err) {
      setSyncStatus('error')
      setSyncMessage(err instanceof Error ? err.message : 'Sync failed')
    }
  }, [queryClient])

  return (
    <>
      <StatusBanner
        connected={isConnected}
        label={isConnected ? 'Withings is connected' : 'Withings not connected'}
      />

      {isConnected && (
        <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      )}

      <OAuthConnectionSection
        provider="withings"
        providerName="Withings"
        isConfigured={isConfigured}
        isConnected={isConnected}
        onChanged={onChanged}
        confirmDisconnect={DISCONNECT_CONFIRMATION}
        notConfiguredText="Withings OAuth is not configured on the server. Ask your administrator to set the Withings Client ID and Client Secret in Admin Settings."
        connectDescription="Click to authorize Aurboda to read your Withings measurements. You will be redirected to Withings to grant permission."
        connectedActions={
          <button
            type="button"
            class="connect-button"
            disabled={syncStatus === 'syncing'}
            onClick={handleFullResync}
          >
            {syncStatus === 'syncing' ? 'Syncing...' : 'Full Re-sync'}
          </button>
        }
      >
        {syncMessage && <p class={`garmin-sync-message ${syncStatus}`}>{syncMessage}</p>}
      </OAuthConnectionSection>
      {isConnected && <WithingsPush push={push} />}
      <SyncIntervalField provider="withings" defaultMinutes={WITHINGS_DEFAULT_INTERVAL_MINUTES} />
      <StaleAlertField sourceId="withings" />
    </>
  )
}

export function WithingsSource() {
  const {
    isConfigured,
    isConnected,
    isLoading,
    isLoggedIn,
    refresh,
    syncStatus,
    syncStatusLoading,
    userSettings,
  } = useOAuthSource('withings')

  if (!isLoggedIn) return <LoginRequiredToFinish provider="withings" providerName="Withings" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Withings</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          <a href="https://www.withings.com/" target="_blank" rel="noopener noreferrer">
            Withings
          </a>{' '}
          scales, blood pressure monitors and thermometers. Aurboda reads your measurements through the
          Withings API, and Withings notifies Aurboda when a new one arrives.
        </p>

        <DataTypesList types={DATA_TYPES} />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/withings.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Withings integration documentation
          </a>
        </div>

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : userSettings ? (
          <WithingsConnection
            isConfigured={isConfigured}
            isConnected={isConnected}
            onChanged={refresh}
            syncStates={syncStatus?.states}
            syncStatusLoading={syncStatusLoading}
            push={syncStatus?.push}
          />
        ) : null}

        <section class="settings-section">
          <h2>Import your export</h2>
          <p class="field-description">
            <a href="/data-sources/import/withings">Import your Withings data export</a>: works without
            connecting, and skips data already synced.
          </p>
        </section>
      </div>
    </div>
  )
}
