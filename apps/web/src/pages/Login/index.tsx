import type { OidcPublicProvider } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { OidcButtons } from '../../components/OidcButtons'
import { apiErrorMessage, fetchLoginNext, fetchOidcProviders, startOidcLogin } from '../../state/api'
import {
  auth,
  emailEnabled,
  ensureStatusLoaded,
  login,
  loginWithPasskey,
  signupAllowed,
} from '../../state/auth'
import {
  afterPasswordLogin,
  loginNextAction,
  NO_PASSWORD_MESSAGE,
  NO_PROVIDER_MESSAGE,
} from '../../utils/login'
import { authPageHref, nextFromQuery, oidcErrorMessage, rememberLoginNext } from '../../utils/oidc'
import { usePasskeyAutofill } from './usePasskeyAutofill'
import './style.css'

type Step =
  | { kind: 'identify' }
  | { kind: 'password'; identifier: string; providers: OidcPublicProvider[] }
  | { kind: 'choose'; identifier: string; providers: OidcPublicProvider[]; loginHint?: string }
  | { kind: 'redirecting'; provider: OidcPublicProvider }

function SigningInAs({ identifier, onChange }: { identifier: string; onChange: () => void }) {
  return (
    <p class="signing-in-as">
      Signing in as <strong>{identifier}</strong>{' '}
      <a
        href="#"
        onClick={(e) => {
          e.preventDefault()
          onChange()
        }}
      >
        Change
      </a>
    </p>
  )
}

function IdentifierStep({
  initial,
  busy,
  disabled,
  message,
  error,
  onContinue,
}: {
  initial: string
  busy: boolean
  disabled: boolean
  message: string | null
  error: string | null
  onContinue: (identifier: string) => void
}) {
  const [identifier, setIdentifier] = useState(initial)
  return (
    <form
      class="login-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (identifier.trim()) onContinue(identifier.trim())
      }}
    >
      <div class="form-field">
        <label for="identifier">Username or email</label>
        <input
          id="identifier"
          name="username"
          type="text"
          required
          autoFocus
          autoCapitalize="none"
          autoComplete="username webauthn"
          value={identifier}
          onInput={(e) => setIdentifier((e.target as HTMLInputElement).value)}
        />
      </div>
      {message && <p class="login-message">{message}</p>}
      {error && <p class="error">{error}</p>}
      <button type="submit" class="primary" disabled={busy || disabled}>
        {busy ? 'Checking…' : 'Continue'}
      </button>
    </form>
  )
}

function PasswordStep({
  identifier,
  providers,
  disabled,
  next,
  onChange,
  onSignedIn,
}: {
  identifier: string
  providers: OidcPublicProvider[]
  disabled: boolean
  next: string
  onChange: () => void
  onSignedIn: (addLoginMethod: boolean) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const onSubmit = async (e: Event) => {
    e.preventDefault()
    if (!(e.currentTarget instanceof HTMLFormElement)) return
    setError(null)
    setLoading(true)
    const result = await login(identifier, new FormData(e.currentTarget).get('password') as string)
    setLoading(false)
    if (result.success) onSignedIn(result.addLoginMethod === true)
    else setError(result.error ?? 'Login failed')
  }

  return (
    <>
      <form onSubmit={onSubmit} class="login-form">
        <SigningInAs identifier={identifier} onChange={onChange} />
        <input
          class="login-username-for-managers"
          name="username"
          type="text"
          autoComplete="username"
          value={identifier}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
        <div class="form-field">
          <label for="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoFocus
            autoComplete="current-password"
          />
        </div>
        {error && <p class="error">{error}</p>}
        <button type="submit" class="primary" disabled={loading || disabled}>
          {loading ? 'Logging in...' : 'Log in'}
        </button>
      </form>
      <OidcButtons
        providers={providers}
        start={(id) => {
          rememberLoginNext(next)
          return startOidcLogin(id)
        }}
      />
    </>
  )
}

function LoginLinks({ next }: { next: string }) {
  return (
    <>
      {emailEnabled.value && (
        <p class="signup-link">
          <a href="/recover-request">Forgot your password or lost your passkey?</a>
        </p>
      )}

      {signupAllowed.value && (
        <p class="signup-link">
          Don't have an account? <a href={authPageHref('/signup', next)}>Sign up</a>
        </p>
      )}
    </>
  )
}

function ProviderChoice({
  step,
  error,
  next,
  onChange,
}: {
  step: Extract<Step, { kind: 'choose' }>
  error: string | null
  next: string
  onChange: () => void
}) {
  return (
    <div class="login-form">
      <SigningInAs identifier={step.identifier} onChange={onChange} />
      {error && <p class="error">{error}</p>}
      <OidcButtons
        className="oidc-buttons login-providers"
        providers={step.providers}
        start={(id) => {
          rememberLoginNext(next)
          return startOidcLogin(id, undefined, step.loginHint)
        }}
      />
    </div>
  )
}

function LoginNotices({ oidcError, signedOut }: { oidcError: string | null; signedOut: boolean }) {
  return (
    <>
      {oidcError && <p class="error oidc-error">{oidcError}</p>}
      {signedOut && (
        <p class="error oidc-error">
          You were signed out. This happens after 30 days without a visit, after &quot;Sign out
          everywhere&quot;, or when the account&apos;s password is changed, reset or removed. Sign in again.
          If you were just setting a new password here, try that one first.
        </p>
      )}
    </>
  )
}

export function Login() {
  const { route, query } = useLocation()
  const [step, setStep] = useState<Step>({ kind: 'identify' })
  const [identifier, setIdentifier] = useState('')
  const [continuing, setContinuing] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [passkeyLoading, setPasskeyLoading] = useState(false)
  const { data: providers = [] } = useQuery({
    queryFn: fetchOidcProviders,
    queryKey: ['oidcProviders'],
    retry: false,
  })
  const oidcError = oidcErrorMessage(typeof query.oidc_error === 'string' ? query.oidc_error : undefined)

  const next = nextFromQuery(query.next)
  const signedIn = () => route(next)
  const destination = useRef<string | null>(null)

  useEffect(() => {
    ensureStatusLoaded()
  }, [])

  const autofill = usePasskeyAutofill(step.kind === 'identify' && !auth.value.token, {
    onError: setError,
    onSignedIn: signedIn,
  })

  if (auth.value.token) {
    // Going there changes the query, and with it `next`, before this page is gone.
    destination.current ??= next
    route(destination.current)
    return null
  }

  const backToStart = () => {
    setStep({ kind: 'identify' })
    setMessage(null)
    setError(null)
  }

  const startProvider = async (provider: OidcPublicProvider, loginHint?: string) => {
    setStep({ kind: 'redirecting', provider })
    try {
      rememberLoginNext(next)
      window.location.assign(await startOidcLogin(provider.id, undefined, loginHint))
    } catch (err) {
      setStep({ kind: 'identify' })
      setError(apiErrorMessage(err, 'The sign-in could not be started'))
    }
  }

  const onContinue = async (typed: string) => {
    setIdentifier(typed)
    setMessage(null)
    setError(null)
    setContinuing(true)
    try {
      const action = loginNextAction(await fetchLoginNext(typed))
      if (action.kind === 'password') {
        setStep({ identifier: typed, kind: 'password', providers: action.providers })
      } else if (action.kind === 'choose_provider') {
        setStep({
          identifier: typed,
          kind: 'choose',
          loginHint: action.login_hint,
          providers: action.providers,
        })
      } else if (action.kind === 'start_provider') {
        await startProvider(action.provider, action.login_hint)
      } else if (action.kind === 'no_password') {
        setMessage(NO_PASSWORD_MESSAGE)
      } else {
        setMessage(NO_PROVIDER_MESSAGE)
      }
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not continue; try again'))
    }
    setContinuing(false)
  }

  const onPasskey = async () => {
    setError(null)
    setPasskeyLoading(true)
    const result = await loginWithPasskey()
    setPasskeyLoading(false)
    if (result.success) {
      signedIn()
      return
    }
    setError(result.error ?? 'Passkey login failed')
    autofill.restart()
  }

  const busy = passkeyLoading || continuing || step.kind === 'redirecting'

  return (
    <div class="login-page">
      <h1>Log in</h1>

      <LoginNotices oidcError={oidcError} signedOut={query.signed_out === '1'} />

      <button type="button" class="primary" onClick={onPasskey} disabled={busy}>
        {passkeyLoading ? 'Waiting for passkey…' : 'Sign in with passkey'}
      </button>

      {step.kind === 'identify' && (
        <>
          <OidcButtons
            className="oidc-buttons login-providers"
            providers={providers}
            start={(id) => {
              rememberLoginNext(next)
              return startOidcLogin(id)
            }}
          />
          <p class="login-divider">
            <span>or</span>
          </p>
          <IdentifierStep
            initial={identifier}
            busy={continuing}
            disabled={busy}
            message={message}
            error={error}
            onContinue={(typed) => void onContinue(typed)}
          />
        </>
      )}

      {step.kind === 'password' && (
        <>
          {error && <p class="error">{error}</p>}
          <PasswordStep
            identifier={step.identifier}
            providers={step.providers}
            disabled={busy}
            next={next}
            onChange={backToStart}
            onSignedIn={(addLoginMethod) => {
              destination.current = afterPasswordLogin(next, addLoginMethod)
              route(destination.current)
            }}
          />
        </>
      )}

      {step.kind === 'choose' && (
        <ProviderChoice step={step} error={error} next={next} onChange={backToStart} />
      )}

      {step.kind === 'redirecting' && (
        <p class="login-message">Taking you to {step.provider.display_name}…</p>
      )}

      <LoginLinks next={next} />
    </div>
  )
}
