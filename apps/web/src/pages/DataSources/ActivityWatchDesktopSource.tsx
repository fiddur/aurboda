import { useQuery } from '@tanstack/react-query'
import { endOfDay, formatISO, startOfDay, subDays } from 'date-fns'
import { useState } from 'preact/hooks'

import { ActivityWatchInstall } from '../../components/ActivityWatchInstall'
import { NewApiToken } from '../../components/NewApiToken'
import { createApiToken, fetchProductivity } from '../../state/api'
import { auth } from '../../state/auth'
import { OverlapNote, StaleAlertField } from './shared'
import './style.css'

const DATA_TYPES = ['App usage (desktop)', 'Window titles', 'Per-device tracking', 'Productivity categories']

export function ActivityWatchDesktopSource() {
  const isLoggedIn = auth.value.token

  const end = endOfDay(new Date())
  const start7days = startOfDay(subDays(new Date(), 7))

  const productivityQuery = useQuery({
    enabled: !!isLoggedIn,
    queryFn: () => fetchProductivity(start7days, end),
    queryKey: ['productivity7days', formatISO(start7days, { representation: 'date' })],
    staleTime: 5 * 60 * 1000,
  })

  const awProductivity = (productivityQuery.data?.records ?? []).filter(
    (r) => r.source === 'activitywatch' && !r.is_mobile,
  )
  const hasData = awProductivity.length > 0

  const [activityWatchToken, setActivityWatchToken] = useState<string>('')
  const [tokenStatus, setTokenStatus] = useState<'idle' | 'loading' | 'error'>('idle')

  const handleGenerateToken = async () => {
    setTokenStatus('loading')
    try {
      const { token } = await createApiToken('ActivityWatch')
      setActivityWatchToken(token)
      setTokenStatus('idle')
    } catch {
      setTokenStatus('error')
    }
  }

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
        <h1>ActivityWatch (Desktop)</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          <a href="https://activitywatch.net" target="_blank" rel="noopener noreferrer">
            ActivityWatch
          </a>{' '}
          is an open-source, privacy-first activity tracker for your desktop. It records which applications
          and websites you use, and a push agent script sends that data to Aurboda for analysis and
          categorization.
        </p>

        <OverlapNote sourceId="activitywatch_desktop" />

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

        <div class={`status-banner ${hasData ? 'connected' : 'not-connected'}`}>
          <span class={`status-dot ${hasData ? 'connected' : 'not-connected'}`} />
          {hasData ? 'Desktop screen time data syncing' : 'ActivityWatch desktop not set up'}
        </div>

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/activitywatch.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Setup guide (push agent)
          </a>
          <a
            href="https://activitywatch.net/"
            target="_blank"
            rel="noopener noreferrer"
            class="external-link"
          >
            ActivityWatch website
          </a>
        </div>

        <StaleAlertField sourceId="activitywatch_desktop" />

        <section class="settings-section">
          <h2>Install with one command</h2>
          <p class="section-description">
            Install ActivityWatch first, then paste this into a terminal on the computer to track. It installs
            the push agent and sends app usage here every 5 minutes.
          </p>
          <ActivityWatchInstall manualHref="#manual-setup" />
        </section>

        <section class="settings-section" id="manual-setup">
          <h2>Manual setup</h2>
          <div class="setup-instructions">
            <ol>
              <li>Install ActivityWatch on your computer from the ActivityWatch website.</li>
              <li>Generate an API token below.</li>
              <li>
                Set up the push agent script to sync data to Aurboda. See the setup guide for detailed
                instructions.
              </li>
            </ol>
          </div>
          <p class="section-description">
            The push agent needs your Aurboda API token. Generate one and paste it into the agent config.
          </p>
          <div class="activitywatch-token-section">
            <button
              type="button"
              class="connect-button"
              onClick={handleGenerateToken}
              disabled={tokenStatus === 'loading'}
            >
              {tokenStatus === 'loading' ? 'Generating...' : 'Generate API Token'}
            </button>
            {activityWatchToken && <NewApiToken token={activityWatchToken} />}
            {tokenStatus === 'error' && (
              <p class="field-description warning">The token could not be created. Try again.</p>
            )}
            <p class="field-description">
              The token is named ActivityWatch and has full access to your data.{' '}
              <a href="/settings#api-tokens">Revoke it in Settings</a> when you no longer use it.
            </p>
          </div>
        </section>
      </div>

      <section class="settings-section">
        <a href="/screentime-categories" class="manage-link">
          Manage screentime categories
        </a>
      </section>
    </div>
  )
}
