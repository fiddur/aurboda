import type { ProviderSyncStatus, UserSettingsResponse } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import {
  completeOAuth,
  disconnectOura,
  fetchOuraSyncStatus,
  fetchUserSettings,
  getOuraConnectUrl,
  syncOura,
} from '../../state/api'
import { auth } from '../../state/auth'
import { callbackErrorText, useOAuthCompletion } from './oauthReturn'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  OAuthFinishLines,
  StaleAlertField,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Sleep (duration, stages, scores)', href: '/sleep' },
  { label: 'Readiness score', href: '/metric/readiness_score' },
  { label: 'Resilience', href: '/metric/resilience_score' },
  { label: 'HRV (resting)', href: '/metric/hrv_rmssd' },
  { label: 'Heart rate through the day', href: '/metric/heart_rate' },
  { label: 'Cardiovascular age', href: '/metric/cardiovascular_age' },
  { label: 'Resting heart rate', href: '/metric/resting_heart_rate' },
  { label: 'Steps (days no other source covers)', href: '/metric/steps' },
  { label: 'Activity score', href: '/metric/activity_score' },
  { label: 'SpO2 (nightly average)', href: '/metric/spo2' },
  { label: 'Stress (time in high stress and high recovery)', href: '/metric/stress_high_sec' },
  { label: 'Workouts' },
  { label: 'Meditation / breathing sessions' },
  { label: 'Oura tags (mood, symptoms, etc.)' },
]

const completeOura = (code: string, state: string) => completeOAuth('oura', code, state)

const DISCONNECT_CONFIRMATION =
  'Disconnect Oura Ring? Aurboda forgets the authorization and stops syncing; you will need to connect again to resume. Data already synced is kept.'

function OuraConnection({
  userSettings,
  syncStates,
  syncStatusLoading,
}: {
  userSettings: UserSettingsResponse
  syncStates: ProviderSyncStatus[] | undefined
  syncStatusLoading: boolean
}) {
  const queryClient = useQueryClient()
  const isOuraConnected = userSettings.oura_connected ?? false

  const [ouraSyncStatus, setOuraSyncStatus] = useState<'idle' | 'syncing' | 'done' | 'error'>('idle')
  const [ouraSyncMessage, setOuraSyncMessage] = useState<string>('')
  const [disconnecting, setDisconnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(() => callbackErrorText('Oura'))

  const refreshConnection = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await queryClient.invalidateQueries({ queryKey: ['ouraSyncStatus'] })
  }, [queryClient])

  const finishing = useOAuthCompletion({
    complete: completeOura,
    onChanged: refreshConnection,
    provider: 'oura',
    providerName: 'Oura',
    setError: setConnectError,
  })

  const handleConnectOura = useCallback(async () => {
    try {
      const url = await getOuraConnectUrl()
      window.location.href = url
    } catch (err) {
      setOuraSyncStatus('error')
      setOuraSyncMessage(err instanceof Error ? err.message : 'Failed to start Oura connection')
    }
  }, [])

  const handleSyncNow = useCallback(async () => {
    await syncOura(false)
    await queryClient.invalidateQueries({ queryKey: ['ouraSyncStatus'] })
  }, [queryClient])

  const handleOuraFullResync = useCallback(async () => {
    setOuraSyncStatus('syncing')
    setOuraSyncMessage('')
    try {
      const response = await syncOura(true)
      const totalRecords = (response.results ?? []).reduce((sum, r) => sum + (r.records_processed ?? 0), 0)
      setOuraSyncStatus('done')
      setOuraSyncMessage(`Synced ${totalRecords} records`)
      await queryClient.invalidateQueries()
    } catch (err) {
      setOuraSyncStatus('error')
      setOuraSyncMessage(err instanceof Error ? err.message : 'Sync failed')
    }
  }, [queryClient])

  const handleDisconnect = useCallback(async () => {
    if (!confirm(DISCONNECT_CONFIRMATION)) return
    setDisconnecting(true)
    try {
      await disconnectOura()
      await invalidateSourceQueries(queryClient)
      await queryClient.invalidateQueries({ queryKey: ['ouraSyncStatus'] })
    } catch (err) {
      setOuraSyncStatus('error')
      setOuraSyncMessage(err instanceof Error ? err.message : 'Disconnect failed')
    } finally {
      setDisconnecting(false)
    }
  }, [queryClient])

  return (
    <>
      <StatusBanner
        connected={isOuraConnected}
        label={isOuraConnected ? 'Oura Ring is connected' : 'Oura Ring not connected'}
      />

      {isOuraConnected && (
        <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      )}

      <section class="settings-section">
        <h2>Connection</h2>

        {isOuraConnected ? (
          <div class="oura-connected-row">
            <p class="connected-status">Connected</p>
            <button
              type="button"
              class="connect-button oura-resync-button"
              disabled={ouraSyncStatus === 'syncing'}
              onClick={handleOuraFullResync}
            >
              {ouraSyncStatus === 'syncing' ? 'Syncing...' : 'Full Re-sync'}
            </button>
            <button
              type="button"
              class="connect-button disconnect-button"
              disabled={disconnecting}
              onClick={handleDisconnect}
            >
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </button>
            {ouraSyncMessage && <span class={`oura-sync-message ${ouraSyncStatus}`}>{ouraSyncMessage}</span>}
          </div>
        ) : userSettings.oura_configured === false ? (
          <>
            <button type="button" class="connect-button" disabled>
              Connect Oura
            </button>
            <p class="field-description warning">
              Oura OAuth is not configured on the server. Ask your administrator to set the Oura Client ID and
              Client Secret in Admin Settings.
            </p>
          </>
        ) : (
          <>
            <button type="button" class="connect-button" onClick={handleConnectOura}>
              Connect Oura
            </button>
            <p class="field-description">
              Click to authorize Aurboda to access your Oura data. You will be redirected to Oura to grant
              permission.
            </p>
          </>
        )}
        <OAuthFinishLines error={connectError} finishing={finishing} providerName="Oura" />
      </section>
      <SyncIntervalField provider="oura" />
      <StaleAlertField sourceId="oura" />
    </>
  )
}

export function OuraSource() {
  const isLoggedIn = auth.value.token

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const isOuraConnected = userSettings?.oura_connected ?? false

  const { data: syncStatusData, isLoading: syncStatusLoading } = useQuery({
    enabled: !!isLoggedIn && isOuraConnected,
    queryFn: fetchOuraSyncStatus,
    queryKey: ['ouraSyncStatus'],
  })

  if (!isLoggedIn) return <LoginRequiredToFinish provider="oura" providerName="Oura" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Oura Ring</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          The{' '}
          <a href="https://ouraring.com/" target="_blank" rel="noopener noreferrer">
            Oura Ring
          </a>{' '}
          provides detailed sleep analysis, readiness scores, and HRV data. Aurboda syncs data automatically
          via the Oura Cloud API and receives real-time updates via webhooks.
        </p>

        <DataTypesList types={DATA_TYPES} />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/oura.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Oura integration documentation
          </a>
        </div>

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : userSettings ? (
          <OuraConnection
            userSettings={userSettings}
            syncStates={syncStatusData?.states}
            syncStatusLoading={syncStatusLoading}
          />
        ) : null}

        <section class="settings-section">
          <h2>Import your export</h2>
          <p class="field-description">
            <a href="/data-sources/import/oura">Import your Oura data export</a>: works without an Oura
            membership, and skips data already synced.
          </p>
        </section>
      </div>
    </div>
  )
}
