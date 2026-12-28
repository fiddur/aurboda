import type { ComponentChildren } from 'preact'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import { NewApiToken } from '../../components/NewApiToken'
import { API_URL } from '../../config'
import {
  apiTokenErrorMessage,
  createApiToken,
  fetchDataSourcesOverview,
  fetchUserSettings,
  type UpdateSettingsInput,
  updateUserSettings,
} from '../../state/api'
import { auth } from '../../state/auth'
import { lastFmBanner, scrobbleReceiverUrls } from './lastFm'
import {
  DataTypesList,
  LoginRequired,
  type SaveStatus,
  SaveStatusIndicator,
  StaleAlertField,
  StatusBanner,
  SyncIntervalField,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'

const DATA_TYPES = ['Music scrobbles']

export function LastFmSource() {
  const isLoggedIn = auth.value.token
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const { data: overview } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchDataSourcesOverview,
    queryKey: ['dataSourcesOverview'],
    staleTime: 60 * 1000,
  })
  const banner = lastFmBanner(
    userSettings?.lastfm_username,
    overview?.sources.find((source) => source.id === 'lastfm'),
  )

  const isConfigured = !!userSettings?.lastfm_username

  const [lastfmUsername, setLastfmUsername] = useState<string>('')
  const [initialized, setInitialized] = useState(false)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })

  if (userSettings && !initialized) {
    setLastfmUsername(userSettings.lastfm_username ?? '')
    setInitialized(true)
  }

  const saveSection = useCallback(
    async (params: UpdateSettingsInput, setStatus: (s: SaveStatus) => void) => {
      setStatus({ status: 'saving' })
      try {
        const result = await updateUserSettings(params)
        await invalidateSourceQueries(queryClient, result)
        setStatus({ status: 'saved' })
      } catch (err) {
        setStatus({
          error: err instanceof Error ? err.message : 'Failed to save',
          status: 'error',
        })
      }
    },
    [queryClient],
  )

  const handleLastfmUsernameBlur = () => {
    const serverValue = userSettings?.lastfm_username ?? ''
    if (lastfmUsername === serverValue) return
    saveSection({ lastfm_username: lastfmUsername || null }, setSaveStatus)
  }

  if (!isLoggedIn) return <LoginRequired />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Last.fm</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          <a href="https://www.last.fm/" target="_blank" rel="noopener noreferrer">
            Last.fm
          </a>{' '}
          (Audioscrobbler) tracks your music listening across Spotify, Apple Music, and other players. Aurboda
          stores your scrobbles, sent straight from your scrobbler app or pulled from Last.fm. Use deduction
          rules with scrobble conditions to automatically create activities from what you listen to.
        </p>

        <DataTypesList types={DATA_TYPES} />
        <StatusBanner connected={banner.connected} label={banner.label} />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/lastfm.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Last.fm integration documentation
          </a>
        </div>

        <ScrobbleStraightSection />

        <section class="settings-section">
          <h2>Import your history</h2>
          <p class="field-description">
            Bring in your whole history: <a href="/data-sources/import/lastfm">import a CSV export</a> of your
            Last.fm scrobbles. Plays already in Aurboda are not stored twice.
          </p>
        </section>

        {!isLoading && (
          <>
            <section class="settings-section">
              <div class="section-header-row">
                <h2>Pull from Last.fm</h2>
                <SaveStatusIndicator state={saveStatus} />
              </div>
              <p class="section-description">
                Aurboda can also fetch your scrobbles from Last.fm by username. That needs a Last.fm API key
                on the server, which Last.fm now only gives Last.fm Pro subscribers.
              </p>
              {userSettings?.lastfm_configured === false ? (
                <p class="field-description warning">
                  Last.fm API key is not configured on the server. Ask your administrator to configure the
                  Last.fm API key in Admin Settings.
                </p>
              ) : (
                <div class="form-field">
                  {isConfigured && <p class="connected-status">Configured</p>}
                  <input
                    type="text"
                    value={lastfmUsername}
                    onInput={(e) => setLastfmUsername((e.target as HTMLInputElement).value)}
                    onBlur={handleLastfmUsernameBlur}
                    placeholder="Enter your Last.fm username"
                  />
                  <p class="field-description">
                    Enter your Last.fm username to sync scrobbles. Find your username on your{' '}
                    <a href="https://www.last.fm/user/_" target="_blank" rel="noopener noreferrer">
                      Last.fm profile
                    </a>
                    . Saves automatically when you leave the field.
                  </p>
                </div>
              )}
            </section>
            <SyncIntervalField provider="lastfm" />
            <StaleAlertField sourceId="lastfm" />
          </>
        )}
      </div>
    </div>
  )
}

function UrlField({ hint, label, value }: { hint?: ComponentChildren; label: string; value: string }) {
  return (
    <div class="form-field">
      <label>{label}</label>
      <input
        class="token-display mcp-url"
        type="text"
        readOnly
        aria-label={label}
        value={value}
        onClick={(e) => (e.target as HTMLInputElement).select()}
      />
      {hint && <p class="field-description">{hint}</p>}
    </div>
  )
}

function ScrobbleTokenButton() {
  const createTokenMut = useMutation({
    mutationFn: () => createApiToken({ name: 'Scrobbler', scopes: ['source:scrobbles'] }),
  })
  return (
    <>
      <button
        type="button"
        class="connect-button"
        onClick={() => createTokenMut.mutate()}
        disabled={createTokenMut.isPending}
      >
        {createTokenMut.isPending ? 'Creating…' : 'Create a token for scrobbling'}
      </button>
      {createTokenMut.data && <NewApiToken token={createTokenMut.data.token} />}
      {createTokenMut.isError && (
        <p class="field-description warning">
          {apiTokenErrorMessage(createTokenMut.error, 'The token could not be created')}
        </p>
      )}
    </>
  )
}

function ScrobbleApps({ submitUrl }: { submitUrl: string }) {
  return (
    <ul class="field-description">
      <li>
        Web Scrobbler: a custom ListenBrainz account, with the API URL <code>{submitUrl}</code>.
      </li>
      <li>
        Pano Scrobbler: a custom ListenBrainz account with the server URL (no <code>1/</code>), or a GNU FM
        one with the API root above.
      </li>
      <li>
        Navidrome: set <code>ND_LISTENBRAINZ_BASEURL</code> to the ListenBrainz API URL (with <code>1/</code>
        ), then link ListenBrainz with the token.
      </li>
      <li>Jellyfin ListenBrainz plugin and multi-scrobbler: the ListenBrainz server URL and the token.</li>
    </ul>
  )
}

function ScrobbleStraightSection() {
  const urls = scrobbleReceiverUrls(API_URL, window.location.origin)
  return (
    <section class="settings-section" id="scrobble-straight">
      <h2>Scrobble straight to Aurboda</h2>
      <p class="section-description">
        Point your scrobbler app at Aurboda instead of, or as well as, Last.fm. No Last.fm account is needed.
        Use a ListenBrainz URL where the app lets you set a custom ListenBrainz server, or the Last.fm / GNU
        FM one where it takes a GNU FM or Libre.fm-style server.
      </p>
      <UrlField
        label="ListenBrainz server"
        value={urls.listenbrainzRoot}
        hint={
          <>
            Pano Scrobbler, multi-scrobbler and the Jellyfin plugin add <code>1/</code> themselves.
          </>
        }
      />
      <UrlField
        label="ListenBrainz API URL (with 1/)"
        value={urls.listenbrainz}
        hint={
          <>
            For Navidrome (<code>ND_LISTENBRAINZ_BASEURL</code>).
          </>
        }
      />
      <UrlField label="Last.fm / GNU FM API root" value={urls.audioscrobbler} />
      <p class="section-description">
        The app authenticates with an API token: as the user token for ListenBrainz, or as the password, with
        any username, for GNU FM. The token can only send scrobbles and read them back.
      </p>
      <ScrobbleTokenButton />
      <ScrobbleApps submitUrl={urls.listenbrainzSubmit} />
      <p class="field-description">
        Already have a token? <a href="/settings#api-tokens">You can limit it in Settings.</a>
      </p>
    </section>
  )
}
