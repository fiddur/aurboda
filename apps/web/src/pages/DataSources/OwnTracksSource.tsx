import { useQuery } from '@tanstack/react-query'
import { endOfDay, formatISO, startOfDay, subDays } from 'date-fns'

import { NewApiToken } from '../../components/NewApiToken'
import { useSourceToken } from '../../components/useSourceToken'
import { apiTokenErrorMessage, hasLocationsFromSource } from '../../state/api'
import { auth } from '../../state/auth'
import { OverlapNote, StaleAlertField } from './shared'
import './style.css'

const DATA_TYPES = ['GPS location', 'Visited places', 'Geofence regions']

export function OwnTracksSource() {
  const isLoggedIn = auth.value.token

  const end = endOfDay(new Date())
  const start7days = startOfDay(subDays(new Date(), 7))

  const ownTracksQuery = useQuery({
    enabled: !!isLoggedIn,
    meta: { kept_as: ['ownTracksLocations7days'] },
    queryFn: () => hasLocationsFromSource('owntracks', start7days, end),
    queryKey: ['ownTracksLocations7days', formatISO(start7days, { representation: 'date' })],
    staleTime: 5 * 60 * 1000,
  })

  const hasLocations = ownTracksQuery.data ?? false

  const createTokenMut = useSourceToken('OwnTracks', 'source:owntracks')

  if (!isLoggedIn) {
    return (
      <div class="page page--full data-sources-page">
        <p>Please log in to view data source settings.</p>
      </div>
    )
  }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>OwnTracks</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          <a href="https://owntracks.org/" target="_blank" rel="noopener noreferrer">
            OwnTracks
          </a>{' '}
          is a privacy-focused location tracker for iOS and Android. It sends your GPS location to Aurboda in
          HTTP mode, allowing you to track where you spend time, correlate locations with health data, and
          view your movement on the Places page.
        </p>

        <OverlapNote sourceId="owntracks" />

        <div class="data-types-section">
          <h2>Data provided</h2>
          <div class="data-types-list">
            {DATA_TYPES.map((dt) => (
              <span key={dt} class="data-type-badge">
                {dt}
              </span>
            ))}
          </div>
        </div>

        <div class={`status-banner ${hasLocations ? 'connected' : 'not-connected'}`}>
          <span class={`status-dot ${hasLocations ? 'connected' : 'not-connected'}`} />
          {hasLocations
            ? 'OwnTracks data received in the last 7 days'
            : 'No OwnTracks data in the last 7 days'}
        </div>

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/owntracks.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            OwnTracks setup guide
          </a>
          <a href="https://owntracks.org/" target="_blank" rel="noopener noreferrer" class="external-link">
            OwnTracks website
          </a>
        </div>

        <StaleAlertField sourceId="owntracks" />

        {!hasLocations && (
          <div class="setup-instructions">
            <h3>Setup</h3>
            <ol>
              <li>Install OwnTracks on your phone (iOS or Android).</li>
              <li>Configure it in HTTP mode pointing to your Aurboda server.</li>
              <li>
                As the password, use your Aurboda password or an API token. With a passkey or a linked sign-in
                provider and no password, use a token.
              </li>
              <li>See the setup guide above for detailed instructions.</li>
            </ol>
          </div>
        )}

        <section class="settings-section">
          <h2>API token</h2>
          <p class="section-description">
            OwnTracks can use an API token instead of your password: your Aurboda username as the username,
            and the token as the password. The token can only send locations.
          </p>
          <button
            type="button"
            class="connect-button"
            onClick={() => createTokenMut.mutate()}
            disabled={createTokenMut.isPending}
          >
            {createTokenMut.isPending ? 'Creating…' : 'Create a token for OwnTracks'}
          </button>
          {createTokenMut.data && <NewApiToken token={createTokenMut.data.token} />}
          {createTokenMut.isError && (
            <p class="field-description warning">
              {apiTokenErrorMessage(createTokenMut.error, 'The token could not be created')}
            </p>
          )}
          <p class="field-description">
            Already have a token? <a href="/settings#api-tokens">You can limit it in Settings.</a>
          </p>
        </section>
      </div>
    </div>
  )
}
