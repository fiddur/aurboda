import type { McpClientAccess, OAuthAuthorizationBody, OAuthClientInfoResponse } from '@aurboda/api-spec'

import axios from 'axios'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { useIsAdmin } from '../../components/useIsAdmin'
import { apiErrorMessage, authorizeOAuthClient, fetchOAuthClient } from '../../state/api'
import { auth } from '../../state/auth'
import { leaveEndedSession, signOut } from '../../state/leave-session'
import { isUnauthorized, loginReturningTo } from '../../utils/oidc'
import {
  cancelUrl,
  consentAccess,
  isRegisteredRedirect,
  parseAuthorizeRequest,
  redirectHost,
  websiteHost,
} from './request'
import '../Login/style.css'
import './style.css'

type Client = Required<Pick<OAuthClientInfoResponse, 'client_id' | 'client_name' | 'redirect_uris'>> &
  Pick<OAuthClientInfoResponse, 'last_access' | 'scopes' | 'website'>

const ErrorPanel = ({ message }: { message: string }) => (
  <div class="login-page oauth-consent">
    <h1>Connect an app</h1>
    <p class="oidc-error" role="alert">
      {message}
    </p>
  </div>
)

const isFramed = (): boolean => {
  try {
    return window.top !== window.self
  } catch {
    return true
  }
}

/**
 * `/oauth/authorize`: where `/authorize` sends an MCP client's or an app's sign-in. The user signs in the usual
 * way (passkey, password or a linked provider) and allows or cancels the connection here.
 */
export function OAuthAuthorize() {
  // A framed Allow button could be clicked through an overlay (clickjacking): the user is signed in,
  // so one click grants the client access.
  if (isFramed()) {
    return (
      <div class="login-page oauth-consent">
        <h1>Connect an app</h1>
        <p>
          <a href={window.location.href} target="_top" rel="noopener">
            Open this page in its own tab to continue
          </a>
        </p>
      </div>
    )
  }

  const request = parseAuthorizeRequest(window.location.search)
  if (!request) {
    return (
      <ErrorPanel message="This link is incomplete. Start the connection again from the app you are connecting." />
    )
  }
  return auth.value.token ? <Consent request={request} /> : <SignedOut />
}

/** Logs in first, and comes back here with the same request. */
function SignedOut() {
  const { route } = useLocation()
  useEffect(() => route(loginReturningTo(window.location), true), [])
  return null
}

function AppAccess({ client, labels, username }: { client: Client; labels: string[]; username: string }) {
  const host = websiteHost(client.website)
  return (
    <>
      <p>
        <strong>{client.client_name}</strong> wants to connect to your Aurboda account{' '}
        <strong>{username}</strong>. It will be able to:
      </p>
      <ul class="oauth-consent-scopes">
        {labels.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
      <p>It cannot read your health data, your activities or anything else in your account.</p>
      {host && (
        <p>
          Its website: <span class="oauth-consent-host">{host}</span>
        </p>
      )}
    </>
  )
}

const FULL_HELP =
  'It can read and change your data, but not change how you sign in, export all your data at once or delete your account.'

function McpAccess({
  access,
  client,
  disabled,
  onChange,
  username,
}: {
  access: McpClientAccess
  client: Client
  disabled: boolean
  onChange: (access: McpClientAccess) => void
  username: string
}) {
  const isAdmin = useIsAdmin()
  const choices = [
    {
      help: isAdmin ? `${FULL_HELP} It can also run this server.` : FULL_HELP,
      label: 'Full access',
      value: 'full',
    },
    {
      help: `It can read all your data, and change nothing.${client.last_access === 'read' ? ' You chose this the last time.' : ''}`,
      label: 'Read only',
      value: 'read',
    },
  ] as const
  return (
    <>
      <p>
        <strong>{client.client_name}</strong> wants to access your Aurboda account <strong>{username}</strong>
        .
      </p>
      <fieldset class="oauth-consent-access" disabled={disabled}>
        <legend>What may it do?</legend>
        {choices.map(({ help, label, value }) => (
          <div key={value} class="oauth-consent-choice">
            <input
              id={`access-${value}`}
              type="radio"
              name="access"
              aria-describedby={`access-${value}-help`}
              checked={access === value}
              onChange={() => onChange(value)}
            />
            <label for={`access-${value}`}>{label}</label>
            <p id={`access-${value}-help`}>{help}</p>
          </div>
        ))}
      </fieldset>
    </>
  )
}

function Consent({ request }: { request: OAuthAuthorizationBody }) {
  const [client, setClient] = useState<Client | null>(null)
  const [chosen, setChosen] = useState<McpClientAccess | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const username = auth.value.user ?? ''

  useEffect(() => {
    const { token } = auth.value
    fetchOAuthClient(request.client_id)
      .then((data) => {
        if (data.client_id && data.client_name !== undefined && data.redirect_uris) {
          setClient({
            client_id: data.client_id,
            client_name: data.client_name,
            last_access: data.last_access,
            redirect_uris: data.redirect_uris,
            scopes: data.scopes,
            website: data.website,
          })
        } else {
          setLoadError(data.error ?? 'The app asking to connect could not be loaded.')
        }
      })
      .catch((err: unknown) => {
        if (isUnauthorized(err)) {
          // A page without a session logs in and returns here.
          leaveEndedSession(token)
          return
        }
        setLoadError(
          axios.isAxiosError(err) && err.response?.status === 404
            ? 'The app asking to connect is not registered here. Start the connection again from the app.'
            : apiErrorMessage(err, 'The app asking to connect could not be loaded.'),
        )
      })
  }, [request.client_id])

  if (loadError) return <ErrorPanel message={loadError} />
  if (!client) {
    return (
      <div class="login-page oauth-consent">
        <h1>Connect an app</h1>
        <p class="signup-link">Loading…</p>
      </div>
    )
  }

  if (!isRegisteredRedirect(request, client.redirect_uris)) {
    return <ErrorPanel message="This connection request does not match the app that registered it." />
  }

  const access = consentAccess(request, client.scopes)
  if (access.kind === 'invalid') {
    return <ErrorPanel message="This connection request asks for more than the app registered." />
  }

  const isMcpClient = access.kind === 'account'
  const mcpAccess = chosen ?? client.last_access ?? 'full'

  const onAllow = async () => {
    setError(null)
    setBusy(true)
    const { token } = auth.value
    try {
      const data = await authorizeOAuthClient(isMcpClient ? { ...request, access: mcpAccess } : request)
      if (mcpAccess === 'read' && data.redirect_url && data.access !== 'read') {
        // An older server, while a deploy has both running, does not know the choice: its code is for full access.
        setError(
          'This server could not give read only access just now, so nothing was connected. Try again in a few minutes.',
        )
      } else if (data.redirect_url) {
        window.location.assign(data.redirect_url)
        return
      } else {
        setError(data.error ?? 'The connection could not be allowed.')
      }
    } catch (err) {
      if (isUnauthorized(err)) {
        leaveEndedSession(token)
        return
      }
      setError(apiErrorMessage(err, 'The connection could not be allowed.'))
    }
    setBusy(false)
  }

  const onCancel = () => window.location.assign(cancelUrl(request))

  return (
    <div class="login-page oauth-consent">
      <h1>Connect {client.client_name}?</h1>
      {access.kind === 'app' ? (
        <AppAccess client={client} labels={access.labels} username={username} />
      ) : (
        <McpAccess
          access={mcpAccess}
          client={client}
          disabled={busy}
          onChange={setChosen}
          username={username}
        />
      )}
      <p>
        You will be sent back to{' '}
        <strong class="oauth-consent-host">{redirectHost(request.redirect_uri)}</strong>.
      </p>

      {error && (
        <p class="oidc-error" role="alert">
          {error}
        </p>
      )}

      <div class="oauth-consent-actions">
        <button type="button" class="primary" onClick={onAllow} disabled={busy}>
          {busy ? 'Allowing…' : 'Allow'}
        </button>
        <button type="button" class="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>

      <p class="signup-link">
        Not {username}?{' '}
        <a
          href="/login"
          onClick={(e) => {
            e.preventDefault()
            void signOut(loginReturningTo(window.location))
          }}
        >
          Use another account
        </a>
      </p>
    </div>
  )
}
