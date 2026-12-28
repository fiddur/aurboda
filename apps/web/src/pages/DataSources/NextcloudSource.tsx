import type {
  NextcloudCalendar,
  NextcloudConnectionResponse,
  NextcloudPendingLogin,
  ProviderSyncStatus,
} from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

import {
  apiErrorMessage,
  disconnectNextcloud,
  fetchNextcloudCalendars,
  fetchNextcloudConnection,
  fetchProviderSyncStatus,
  pollNextcloudLogin,
  startNextcloudLogin,
  syncProvider,
  updateNextcloudCalendars,
} from '../../state/api'
import { auth } from '../../state/auth'
import {
  differingName,
  loginPollInterval,
  NEXTCLOUD_CONNECTION_KEY,
  selectionChanged,
  storedSelection,
  waitingLogin,
  withToggled,
} from './nextcloud'
import { NEXTCLOUD_CONTACTS_KEY, NextcloudContactsSection } from './NextcloudContacts'
import { NEXTCLOUD_FILES_FOLDER_KEY, NEXTCLOUD_FOLDERS_KEY, NextcloudFilesSection } from './NextcloudFiles'
import { syncStartText, syncStatusQueryKey } from './oauthSource'
import {
  type DataTypeItem,
  DataTypesList,
  formatSyncTime,
  LoginRequired,
  type SaveStatus,
  SaveStatusIndicator,
  StatusBanner,
  SyncIntervalField,
  SyncStatusBar,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'
import { refetchWhileSyncing } from './syncPolling'

const DATA_TYPES: DataTypeItem[] = [
  { label: 'Calendar events (imported as tags)' },
  { label: 'Event titles and times' },
  { label: 'Birthdays and anniversaries of contacts (added to People)' },
  { label: 'Activities from FIT, GPX and TCX files (gzipped or not) in one folder and its subfolders' },
]

const CALENDARS_KEY = ['nextcloudCalendars']

const errorText = (error: unknown, fallback: string): string =>
  apiErrorMessage(error, error instanceof Error ? error.message : fallback)

function WaitingForLogin({
  login,
  onCancel,
  onExpired,
  onFinished,
}: {
  login: NextcloudPendingLogin
  onCancel: () => void
  onExpired: () => void
  onFinished: () => void
}) {
  const { data: poll, error } = useQuery({
    gcTime: 0,
    queryFn: pollNextcloudLogin,
    queryKey: ['nextcloudLoginPoll', login.login_url],
    refetchInterval: (query) => loginPollInterval(query.state.data),
    // The user is in another tab, signing in.
    refetchIntervalInBackground: true,
    retry: false,
  })

  const status = poll?.status
  useEffect(() => {
    if (status === 'expired') onExpired()
    if (status === 'connected' || status === 'not_started') onFinished()
  }, [status, onExpired, onFinished])

  return (
    <>
      <p>
        <a href={login.login_url} target="_blank" rel="noopener noreferrer" class="external-link">
          Sign in at Nextcloud
        </a>
      </p>
      <p class="field-description" role="status">
        Waiting for you to sign in…
      </p>
      {error && <p class="garmin-login-error">{errorText(error, 'Could not check the sign-in')}</p>}
      <button type="button" class="connect-button disconnect-button" onClick={onCancel}>
        Cancel
      </button>
    </>
  )
}

function ConnectForm({ busy, onConnect }: { busy: boolean; onConnect: (address: string) => void }) {
  const [address, setAddress] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onConnect(address)
      }}
    >
      <div class="form-field">
        <label for="nextcloud-address">Nextcloud address</label>
        <input
          id="nextcloud-address"
          type="text"
          inputMode="url"
          value={address}
          onInput={(e) => setAddress(e.currentTarget.value)}
          placeholder="https://cloud.example.org"
          autocomplete="off"
          autocapitalize="none"
        />
        <p class="field-description">
          You sign in at your own Nextcloud, in a new tab. Aurboda never sees your password: Nextcloud gives
          it an app password, which you can withdraw at any time.
        </p>
      </div>
      <button type="submit" class="connect-button" disabled={busy || !address.trim()}>
        {busy ? 'Connecting...' : 'Connect'}
      </button>
    </form>
  )
}

function NextcloudConnectionSection({
  connection,
  onChanged,
}: {
  connection: NextcloudConnectionResponse
  onChanged: () => Promise<void>
}) {
  const [started, setStarted] = useState<NextcloudPendingLogin | null>(null)
  const [cancelled, setCancelled] = useState<string | null>(null)
  const [busy, setBusy] = useState<'connecting' | 'disconnecting' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [keepsAppPassword, setKeepsAppPassword] = useState(false)

  const { connected, login_name, pending_login, server_url } = connection
  const login = waitingLogin({ cancelled, pending: pending_login, started })

  const run = async (action: 'connecting' | 'disconnecting', work: () => Promise<void>) => {
    setBusy(action)
    setError(null)
    setKeepsAppPassword(false)
    try {
      await work()
    } catch (err) {
      setError(errorText(err, 'Something went wrong'))
    } finally {
      setBusy(null)
    }
  }

  const connect = (address: string) =>
    run('connecting', async () => {
      setStarted(await startNextcloudLogin(address.trim()))
    })

  const disconnect = () =>
    run('disconnecting', async () => {
      const { revoked } = await disconnectNextcloud()
      setStarted(null)
      setKeepsAppPassword(!revoked)
      await onChanged()
    })

  const cancel = () => {
    setStarted(null)
    if (login) setCancelled(login.login_url)
    // Without a connection there is nothing else to drop, so the server forgets the sign-in too.
    if (!connected) {
      void run('disconnecting', async () => {
        await disconnectNextcloud()
        await onChanged()
      })
    }
  }

  const handleExpired = useCallback(() => {
    setStarted(null)
    setError('The sign-in took too long. Start again.')
    void onChanged()
  }, [onChanged])

  const handleFinished = useCallback(() => {
    setStarted(null)
    void onChanged()
  }, [onChanged])

  return (
    <section class="settings-section">
      <h2>Connection</h2>
      {connected && (
        <div class="garmin-connected-actions">
          <p class="connected-status">
            Connected to {server_url} as {login_name}
          </p>
          <div class="garmin-button-row">
            {!login && server_url && (
              <button
                type="button"
                class="connect-button"
                disabled={busy !== null}
                onClick={() => void connect(server_url)}
              >
                {busy === 'connecting' ? 'Connecting...' : 'Sign in again'}
              </button>
            )}
            <button
              type="button"
              class="connect-button disconnect-button"
              disabled={busy !== null}
              onClick={() => void disconnect()}
            >
              {busy === 'disconnecting' ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </div>
        </div>
      )}
      {login && (
        <WaitingForLogin
          key={login.login_url}
          login={login}
          onCancel={cancel}
          onExpired={handleExpired}
          onFinished={handleFinished}
        />
      )}
      {!connected && !login && (
        <ConnectForm busy={busy !== null} onConnect={(address) => void connect(address)} />
      )}
      {keepsAppPassword && (
        <p class="field-description warning" role="status">
          Remove the app password named Aurboda in Nextcloud&apos;s security settings yourself.
        </p>
      )}
      {error && (
        <p class="garmin-login-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function CalendarRow({
  calendar,
  checked,
  disabled,
  onToggle,
}: {
  calendar: NextcloudCalendar
  checked: boolean
  disabled: boolean
  onToggle: () => void
}) {
  const { color, display_name, error, last_synced_at, missing } = calendar
  const nameInAurboda = differingName(calendar)
  return (
    <div class="calendar-item">
      <div class="calendar-info">
        <label class="checkbox-field">
          <input type="checkbox" checked={checked} disabled={disabled || missing} onChange={onToggle} />
          <span
            class="nextcloud-calendar-color"
            style={color ? { backgroundColor: color } : undefined}
            aria-hidden="true"
          />
          {display_name}
        </label>
        {nameInAurboda && <span class="field-description">Called {nameInAurboda} in Aurboda</span>}
        {last_synced_at && (
          <span class="field-description">Last synced {formatSyncTime(last_synced_at)}</span>
        )}
        {missing ? (
          <span class="field-description warning">
            No longer on Nextcloud. Saving takes it off the list; its events stay.
          </span>
        ) : (
          error && <span class="field-description warning">{error}</span>
        )}
      </div>
    </div>
  )
}

function NextcloudCalendarsSection({ onSaved }: { onSaved: () => Promise<void> }) {
  const queryClient = useQueryClient()
  const { data, error, isLoading } = useQuery({
    queryFn: fetchNextcloudCalendars,
    queryKey: CALENDARS_KEY,
    retry: false,
  })
  const [edited, setEdited] = useState<string[] | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })

  const calendars = data?.data ?? []
  const ticked = edited ?? storedSelection(calendars)
  const isSaving = saveStatus.status === 'saving'

  const save = async () => {
    setSaveStatus({ status: 'saving' })
    try {
      const listed = new Set(calendars.map(({ href }) => href))
      const saved = await updateNextcloudCalendars(ticked.filter((href) => listed.has(href)))
      queryClient.setQueryData(CALENDARS_KEY, saved)
      setEdited(null)
      await onSaved()
      setSaveStatus({ status: 'saved' })
    } catch (err) {
      setSaveStatus({ error: errorText(err, 'Failed to save'), status: 'error' })
    }
  }

  return (
    <section class="settings-section">
      <div class="section-header-row">
        <h2>Calendars</h2>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      {isLoading && <div class="loading">Loading...</div>}
      {error && (
        <p class="garmin-sync-message error" role="alert">
          {errorText(error, 'Failed to list the calendars')}
        </p>
      )}
      {data && calendars.length === 0 && <p class="field-description">Your Nextcloud has no calendars.</p>}
      {calendars.length > 0 && (
        <>
          <div class="calendars-list">
            {calendars.map((calendar) => (
              <CalendarRow
                key={calendar.href}
                calendar={calendar}
                checked={ticked.includes(calendar.href)}
                disabled={isSaving}
                onToggle={() => setEdited(withToggled(ticked, calendar.href))}
              />
            ))}
          </div>
          <button
            type="button"
            class="connect-button"
            disabled={isSaving || !selectionChanged(calendars, ticked)}
            onClick={() => void save()}
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>
          <p class="field-description">
            Saving starts a sync. The events of a calendar you untick stay in Aurboda, and no longer change
            until you tick a calendar of the same name, which removes the ones it does not have.
          </p>
        </>
      )}
    </section>
  )
}

/** Reads the calendars again when a sync has ended, for their new times and errors. */
const useCalendarsAfterSync = (states: ProviderSyncStatus[] | undefined) => {
  const queryClient = useQueryClient()
  const ended =
    states?.length && states.every(({ status }) => status !== 'syncing')
      ? states
          .map(({ error_message, last_sync_time, status }) =>
            [status, last_sync_time ?? '', error_message ?? ''].join(' '),
          )
          .join('\n')
      : null
  const seen = useRef<string | null>(null)
  useEffect(() => {
    if (ended === null || ended === seen.current) return
    if (seen.current !== null) void queryClient.invalidateQueries({ queryKey: CALENDARS_KEY })
    seen.current = ended
  }, [ended, queryClient])
}

function ConnectedSections() {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const { data: syncStatus, isLoading } = useQuery({
    queryFn: () => fetchProviderSyncStatus('nextcloud'),
    queryKey: syncStatusQueryKey('nextcloud'),
    refetchInterval: (query) => refetchWhileSyncing(query.state.data),
  })
  useCalendarsAfterSync(syncStatus?.states)

  const syncNow = useCallback(async () => {
    setMessage(null)
    const response = await syncProvider('nextcloud')
    setMessage(syncStartText(response.status, 'Nextcloud'))
    await queryClient.invalidateQueries({ queryKey: syncStatusQueryKey('nextcloud') })
  }, [queryClient])

  const failures = new Set(
    syncStatus?.states?.filter(({ status }) => status === 'error').map(({ error_message }) => error_message),
  )

  return (
    <>
      <section class="settings-section">
        <SyncStatusBar states={syncStatus?.states} isLoading={isLoading} onSyncNow={syncNow} />
        {message && <p class="garmin-sync-message">{message}</p>}
        {[...failures].map((failure) => (
          <p key={failure} class="garmin-sync-message error">
            {failure}
          </p>
        ))}
      </section>
      <NextcloudCalendarsSection onSaved={syncNow} />
      <NextcloudContactsSection />
      <NextcloudFilesSection onSaved={syncNow} />
      <SyncIntervalField provider="nextcloud" />
    </>
  )
}

export function NextcloudSource() {
  const isLoggedIn = !!auth.value.token
  const queryClient = useQueryClient()

  const {
    data: connection,
    error,
    isLoading,
  } = useQuery({
    enabled: isLoggedIn,
    queryFn: fetchNextcloudConnection,
    queryKey: NEXTCLOUD_CONNECTION_KEY,
  })

  const refresh = useCallback(async () => {
    await invalidateSourceQueries(queryClient)
    await Promise.all(
      [
        NEXTCLOUD_CONNECTION_KEY,
        CALENDARS_KEY,
        NEXTCLOUD_CONTACTS_KEY,
        NEXTCLOUD_FILES_FOLDER_KEY,
        NEXTCLOUD_FOLDERS_KEY,
        syncStatusQueryKey('nextcloud'),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    )
  }, [queryClient])

  if (!isLoggedIn) return <LoginRequired />

  const isConnected = connection?.connected ?? false

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Nextcloud</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Connect your{' '}
          <a href="https://nextcloud.com/" target="_blank" rel="noopener noreferrer">
            Nextcloud
          </a>{' '}
          and choose which of its calendars to import. Their events appear in trends and correlation analysis,
          just like those of <a href="/data-sources/calendars">calendars added with a link</a>. The birthdays
          and anniversaries of the contacts you pick go into <a href="/people">People</a>, and the activity
          files in a folder you choose are imported as activities. Aurboda only reads from your Nextcloud.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner
          connected={isConnected}
          label={isConnected ? 'Nextcloud is connected' : 'Nextcloud not connected'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/nextcloud.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Nextcloud integration documentation
          </a>
        </div>

        {isLoading && <div class="loading">Loading...</div>}
        {error && (
          <p class="garmin-sync-message error">{errorText(error, 'Failed to load the connection')}</p>
        )}
        {connection && (
          <>
            <NextcloudConnectionSection connection={connection} onChanged={refresh} />
            {isConnected && <ConnectedSections />}
          </>
        )}
      </div>
    </div>
  )
}
