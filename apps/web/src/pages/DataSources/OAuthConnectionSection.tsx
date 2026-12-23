import type { ComponentChildren } from 'preact'

import { OAuthFinishLines } from './shared'
import { type OAuthConnectionOptions, useOAuthConnection } from './useOAuthSource'

/** The "Connection" section of an OAuth source: connect, disconnect, or why it cannot connect yet. */
export function OAuthConnectionSection({
  isConnected,
  isConfigured,
  connectedText = 'Connected',
  connectedActions,
  connectDescription,
  notConfiguredText,
  children,
  ...options
}: OAuthConnectionOptions & {
  isConnected: boolean
  isConfigured: boolean
  connectedText?: string
  /** Buttons shown before Disconnect while connected. */
  connectedActions?: ComponentChildren
  connectDescription: ComponentChildren
  notConfiguredText: ComponentChildren
  /** Shown below the connection lines while connected. */
  children?: ComponentChildren
}) {
  const { connect, disconnect, disconnecting, error, finishing } = useOAuthConnection(options)
  const { providerName } = options

  return (
    <section class="settings-section">
      <h2>Connection</h2>
      {isConnected ? (
        <div class="garmin-connected-actions">
          <p class="connected-status">{connectedText}</p>
          <div class="garmin-button-row">
            {connectedActions}
            <button
              type="button"
              class="connect-button disconnect-button"
              disabled={disconnecting}
              onClick={disconnect}
            >
              {disconnecting ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </div>
          {children}
        </div>
      ) : !isConfigured ? (
        <>
          <button type="button" class="connect-button" disabled>
            Connect {providerName}
          </button>
          <p class="field-description warning">{notConfiguredText}</p>
        </>
      ) : (
        <>
          <button type="button" class="connect-button" onClick={connect}>
            Connect {providerName}
          </button>
          <p class="field-description">{connectDescription}</p>
        </>
      )}
      <OAuthFinishLines error={error} finishing={finishing} providerName={providerName} />
    </section>
  )
}
