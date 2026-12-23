import type { WahooSyncStatusResponse } from '@aurboda/api-spec'

import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import { syncProvider } from '../../state/api'
import { OAuthConnectionSection } from './OAuthConnectionSection'
import { syncStartText, syncStatusQueryKey } from './oauthSource'
import {
  type DataTypeItem,
  DataTypesList,
  LoginRequiredToFinish,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { useOAuthSource } from './useOAuthSource'
import './style.css'
import { wahooHistoryText, wahooHoldUntil } from './wahoo'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Workouts recorded with Wahoo devices and apps, from their FIT files' },
  { label: 'Heart rate, cadence, power, speed and elevation samples' },
  { label: 'GPS routes and locations' },
]

function WahooSyncSection({
  syncStatus,
  syncStatusLoading,
}: {
  syncStatus: WahooSyncStatusResponse | undefined
  syncStatusLoading: boolean
}) {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const syncStates = syncStatus?.states
  const holdUntil = wahooHoldUntil(syncStates, new Date())
  const historyText = wahooHistoryText(syncStatus?.history_complete, syncStatus?.history_next_page)

  const handleSyncNow = useCallback(async () => {
    setMessage(null)
    const response = await syncProvider('wahoo')
    setMessage(syncStartText(response.status, 'Wahoo'))
    await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey('wahoo') })
  }, [queryClient])

  return (
    <section class="settings-section">
      <SyncStatusBar states={syncStates} isLoading={syncStatusLoading} onSyncNow={handleSyncNow} />
      {message && <p class="garmin-sync-message">{message}</p>}
      {historyText && <p class="field-description">{historyText}</p>}
      {holdUntil && (
        <p class="field-description">
          Wahoo's rate limit was reached; the next sync goes on after {holdUntil.toLocaleTimeString()}.
        </p>
      )}
      <p class="field-description">
        Each sync that finds new workouts shows in the{' '}
        <a href="/data-sources/import/activity_files">activity files import history</a>. Wahoo limits how
        often a server may ask for workouts, so a long history fills in over several syncs.
      </p>
    </section>
  )
}

export function WahooSource() {
  const { isConfigured, isConnected, isLoading, isLoggedIn, refresh, syncStatus, syncStatusLoading } =
    useOAuthSource('wahoo')

  if (!isLoggedIn) return <LoginRequiredToFinish provider="wahoo" providerName="Wahoo" />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Wahoo</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Rides and other workouts recorded with{' '}
          <a href="https://www.wahoofitness.com/" target="_blank" rel="noopener noreferrer">
            Wahoo
          </a>{' '}
          devices and apps are kept in your Wahoo account. Aurboda checks it in the background and imports
          each new workout's FIT file the same way as an activity file upload; a file it has seen before is
          not imported twice. The first sync imports your whole Wahoo history.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner
          connected={isConnected}
          label={isConnected ? 'Wahoo is connected' : 'Wahoo not connected'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/wahoo.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Wahoo integration documentation
          </a>
        </div>

        {isConnected && <WahooSyncSection syncStatus={syncStatus} syncStatusLoading={syncStatusLoading} />}

        {isLoading ? (
          <div class="loading">Loading...</div>
        ) : (
          <>
            <OAuthConnectionSection
              provider="wahoo"
              providerName="Wahoo"
              isConfigured={isConfigured}
              isConnected={isConnected}
              onChanged={refresh}
              notConfiguredText="Wahoo is not configured on the server. Ask your administrator to set the Wahoo client ID and secret in server settings."
              connectDescription="You will be redirected to Wahoo to let Aurboda read your profile and workouts. Aurboda never writes to your Wahoo account."
            />
            <SyncIntervalField provider="wahoo" />
          </>
        )}
      </div>
    </div>
  )
}
