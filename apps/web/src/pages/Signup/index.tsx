import type { RefObject } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import { OidcButtons } from '../../components/OidcButtons'
import { PasswordAdvice } from '../../components/PasswordAdvice'
import {
  canCreatePasskeyNatively,
  canStartNativeOidc,
  handBackAuthToNative,
  isEmbedded,
  isPlayStoreBuild,
  startNativeOidc,
} from '../../embed'
import { discoverOidcProvider, fetchOidcProviders, startOidcLogin } from '../../state/api'
import {
  auth,
  ensureStatusLoaded,
  oidcDynamicRegistration,
  passwordSignIn,
  serverBilling,
  signup,
  type SignupMode,
  signupMode,
  signupWithPasskey,
  statusFailed,
} from '../../state/auth'
import { invitationFromInput } from '../../utils/invitation'
import { SIGNUP_NEEDS_BROWSER_MESSAGE, signupNeedsBrowser, signupProviderForEmail } from '../../utils/login'
import { authPageHref, nextFromQuery, rememberLoginNext } from '../../utils/oidc'
import { signupBillingLine } from '../../utils/plan'
import { signupProfileFields } from '../../utils/profile'
import './style.css'

interface SignupUnavailable {
  reason: string
  askInvitation: boolean
}

/** Why this visitor cannot sign up here, or null when the form applies (also while the status loads). */
const signupUnavailableReason = (
  mode: SignupMode | undefined,
  failed: boolean,
  invitation: string | undefined,
): SignupUnavailable | null => {
  if (mode === undefined) {
    return failed ? { askInvitation: false, reason: "Couldn't reach the server, try again." } : null
  }
  if (mode === 'closed') return { askInvitation: false, reason: 'Signup is currently closed on this server.' }
  if (mode === 'invite_only' && !invitation) {
    return {
      askInvitation: true,
      reason:
        'This server requires an invitation to sign up. Please ask an administrator for an invitation link, then open it or paste it below.',
    }
  }
  return null
}

function InvitationForm({ next }: { next: string }) {
  const { route } = useLocation()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  const onSubmit = (e: Event) => {
    e.preventDefault()
    const token = invitationFromInput(value)
    if (!token) {
      setError('That is not an invitation link.')
      return
    }
    setError(null)
    route(
      '/signup?invite=' +
        encodeURIComponent(token) +
        (next === '/' ? '' : '&next=' + encodeURIComponent(next)),
    )
  }

  return (
    <form onSubmit={onSubmit} class="signup-form">
      <div class="form-field">
        <label for="invitation-link">Invitation link</label>
        <input
          id="invitation-link"
          name="invitation-link"
          type="text"
          autoComplete="off"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
        />
      </div>
      {error && <p class="error">{error}</p>}
      <button type="submit" class="primary" disabled={!value.trim()}>
        Continue
      </button>
    </form>
  )
}

function SignupUnavailableView({
  embedded,
  next,
  unavailable,
}: {
  embedded: boolean
  next: string
  unavailable: SignupUnavailable
}) {
  return (
    <div class="signup-page">
      <h1>Sign Up</h1>
      <p class="not-available">{unavailable.reason}</p>
      {unavailable.askInvitation && <InvitationForm next={next} />}
      {!embedded && (
        <p class="login-link">
          Already have an account? <a href={authPageHref('/login', next)}>Login</a>
        </p>
      )}
    </div>
  )
}

function PasswordSignupForm({
  canUsePasskey,
  error,
  loading,
  onSubmit,
  onUsePasskey,
  username,
}: {
  canUsePasskey: boolean
  error: string | null
  loading: boolean
  onSubmit: (e: Event) => void
  onUsePasskey: () => void
  username: string
}) {
  const [password, setPassword] = useState('')

  return (
    <form onSubmit={onSubmit} class="signup-form">
      <div class="form-field">
        <label for="pass">Password</label>
        <input
          id="pass"
          name="pass"
          type="password"
          required
          autoComplete="new-password"
          onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
        />
        <PasswordAdvice
          password={password}
          username={username}
          passkey={canUsePasskey ? 'offer' : 'unavailable'}
        />
      </div>

      <div class="form-field">
        <label for="confirmPass">Confirm Password</label>
        <input id="confirmPass" name="confirmPass" type="password" required autoComplete="new-password" />
      </div>

      {error && <p class="error">{error}</p>}

      <button type="submit" class="primary" disabled={loading || !username}>
        {loading ? 'Creating account...' : 'Sign Up'}
      </button>

      {canUsePasskey && (
        <p class="alt-mode-link">
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault()
              onUsePasskey()
            }}
          >
            Sign up with a passkey instead
          </a>
        </p>
      )}
    </form>
  )
}

/**
 * Sign up through a provider that allows it. Embedded, the app runs the sign-in itself (a browser
 * tab, and its own username step), so an app that cannot gets no buttons.
 */
function ProviderSignupButtons({
  embedded,
  invitation,
  next,
}: {
  embedded: boolean
  invitation: string | undefined
  next: string
}) {
  const inApp = embedded && canStartNativeOidc()
  const { data: providers = [] } = useQuery({
    enabled: !embedded || inApp,
    queryFn: fetchOidcProviders,
    queryKey: ['oidcProviders'],
    retry: false,
  })
  if (embedded && !inApp) return null

  const start = async (id: string): Promise<string | null> => {
    if (inApp) {
      if (!startNativeOidc({ action: 'signup', invitation, provider_id: id })) {
        throw new Error('The app could not start the sign-up')
      }
      return null
    }
    rememberLoginNext(next)
    return startOidcLogin(id, invitation)
  }

  return (
    <OidcButtons
      providers={providers.filter((provider) => provider.allow_signup)}
      start={start}
      verb="Sign up"
    />
  )
}

function SignupHeading({
  invitation,
  billingLine,
}: {
  invitation: string | undefined
  billingLine: string | null
}) {
  return (
    <>
      <h1>Sign Up</h1>
      {invitation && <p class="invitation-notice">You have been invited to create an account.</p>}
      {billingLine && <p class="billing-notice">{billingLine}</p>}
    </>
  )
}

function EmailStep({
  email,
  checking,
  error,
  onEmail,
  onContinue,
  onSkip,
  emailInput,
}: {
  email: string
  checking: boolean
  error: string | null
  onEmail: (email: string) => void
  onContinue: () => void
  onSkip: () => void
  emailInput: RefObject<HTMLInputElement>
}) {
  return (
    <form
      class="signup-form"
      onSubmit={(e) => {
        e.preventDefault()
        onContinue()
      }}
    >
      <div class="form-field">
        <label for="email">Email (optional)</label>
        <input
          ref={emailInput}
          id="email"
          name="email"
          type="email"
          autoFocus
          autoComplete="email"
          maxLength={254}
          value={email}
          onInput={(e) => onEmail((e.target as HTMLInputElement).value)}
        />
        <p class="field-hint">Private: only you and the server's admins see it.</p>
      </div>
      {error && <p class="error">{error}</p>}
      <button type="submit" class="primary" disabled={checking}>
        {checking ? 'Checking…' : 'Continue'}
      </button>
      <p class="alt-mode-link">
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault()
            onSkip()
          }}
        >
          Continue without email
        </a>
      </p>
    </form>
  )
}

/** Whether this browser or app can sign up here at all: with passwords off it takes a passkey or a provider. */
function useSignupNeedsBrowser(embedded: boolean, passkeyAvailable: boolean): boolean {
  const providerSignupPossible = !embedded || canStartNativeOidc()
  const { data: providers = [] } = useQuery({
    enabled: providerSignupPossible,
    queryFn: fetchOidcProviders,
    queryKey: ['oidcProviders'],
    retry: false,
  })
  return signupNeedsBrowser({
    passkeyAvailable,
    passwordsOn: passwordSignIn.value,
    providerAvailable: providerSignupPossible && providers.some((provider) => provider.allow_signup),
  })
}

function PasskeySignupChoice({
  error,
  loading,
  passwordsOn,
  username,
  onSignup,
  onUsePassword,
}: {
  error: string | null
  loading: boolean
  passwordsOn: boolean
  username: string
  onSignup: () => void
  onUsePassword: () => void
}) {
  return (
    <>
      <button type="button" class="primary" disabled={loading || !username} onClick={onSignup}>
        {loading ? 'Waiting for passkey…' : 'Sign up with passkey'}
      </button>

      {error && <p class="error">{error}</p>}

      {passwordsOn && (
        <p class="alt-mode-link">
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault()
              onUsePassword()
            }}
          >
            Use a password instead
          </a>
        </p>
      )}
    </>
  )
}

export function Signup() {
  const { route, query } = useLocation()
  const embedded = isEmbedded()
  const passkeyAvailable = !embedded || canCreatePasskeyNatively()
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [passkeyLoading, setPasskeyLoading] = useState(false)
  const [usePassword, setUsePassword] = useState(!passkeyAvailable)
  const [handedBack, setHandedBack] = useState(false)
  const signingUp = useRef(false)
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const emailInput = useRef<HTMLInputElement>(null)
  const [stage, setStage] = useState<'email' | 'details'>('email')
  const [checking, setChecking] = useState(false)
  const needsBrowser = useSignupNeedsBrowser(embedded, passkeyAvailable)

  const invitation = useMemo(() => {
    const params = new URLSearchParams(query)
    return params.get('invite') ?? undefined
  }, [query])
  // Read once: going there changes the query before this page is gone.
  const [next] = useState(() => nextFromQuery(query.next))

  useEffect(() => {
    ensureStatusLoaded()
  }, [])

  if (handedBack) {
    return (
      <div class="signup-page">
        <h1>Sign Up</h1>
        <p class="success">Account created. Signing you in…</p>
      </div>
    )
  }

  // While a signup is being finished, the new token is already set: the submit handler decides
  // where to go (in the app it hands the token back instead of leaving the page).
  if (auth.value.token && !signingUp.current) {
    route(next)
    return null
  }

  const billingLine = signupBillingLine(serverBilling.value, isPlayStoreBuild())

  const unavailable = signupUnavailableReason(signupMode.value, statusFailed.value, invitation)
  if (unavailable) return <SignupUnavailableView unavailable={unavailable} embedded={embedded} next={next} />

  const passwordsOn = passwordSignIn.value
  if (needsBrowser) {
    return (
      <SignupUnavailableView
        unavailable={{ askInvitation: false, reason: SIGNUP_NEEDS_BROWSER_MESSAGE }}
        embedded={embedded}
        next={next}
      />
    )
  }

  const toDetails = () => {
    setError(null)
    setStage('details')
  }

  const startProviderSignup = async (providerId: string, loginHint: string): Promise<boolean> => {
    if (embedded) {
      return (
        canStartNativeOidc() &&
        startNativeOidc({ action: 'signup', invitation, login_hint: loginHint, provider_id: providerId })
      )
    }
    rememberLoginNext(next)
    window.location.assign(await startOidcLogin(providerId, invitation, loginHint))
    return true
  }

  const onEmailContinue = async () => {
    setError(null)
    const typed = email.trim()
    if (!typed) return toDetails()
    if (emailInput.current && !emailInput.current.reportValidity()) return
    if (!oidcDynamicRegistration.value) return toDetails()
    setChecking(true)
    try {
      const provider = signupProviderForEmail(await discoverOidcProvider(typed))
      if (provider && (await startProviderSignup(provider.id, typed))) return
    } catch {
      // Any failure to find or start a provider leaves the sign-up to the form.
    } finally {
      setChecking(false)
    }
    toDetails()
  }

  const onPasskeySignup = async () => {
    setError(null)
    if (!username) {
      setError('Please enter a username')
      return
    }
    // The email field sits outside any form, so nothing checks it before the passkey prompt; a bad
    // one would be refused only after a passkey was already made for the account.
    if (emailInput.current && !emailInput.current.reportValidity()) return
    setPasskeyLoading(true)
    signingUp.current = true
    const result = await signupWithPasskey(username, invitation, signupProfileFields({ displayName, email }))
    setPasskeyLoading(false)
    if (result.success) {
      const token = auth.value.token
      if (embedded && token && handBackAuthToNative(token)) {
        setHandedBack(true)
      } else {
        signingUp.current = false
        route(next)
      }
    } else {
      signingUp.current = false
      setError(result.error ?? 'Signup failed')
    }
  }

  const onPasswordSubmit = async (e: Event) => {
    e.preventDefault()
    setError(null)
    if (emailInput.current && !emailInput.current.reportValidity()) return
    setLoading(true)

    if (e.currentTarget instanceof HTMLFormElement) {
      const formData = new FormData(e.currentTarget)
      const password = formData.get('pass') as string
      const confirmPassword = formData.get('confirmPass') as string

      if (password !== confirmPassword) {
        setError('Passwords do not match')
        setLoading(false)
        return
      }

      signingUp.current = true
      const result = await signup(username, password, invitation, signupProfileFields({ displayName, email }))
      if (result.success) {
        const token = auth.value.token
        if (embedded && token && handBackAuthToNative(token)) {
          setHandedBack(true)
        } else {
          signingUp.current = false
          route(next)
        }
      } else {
        signingUp.current = false
        setError(result.error ?? 'Signup failed')
      }
    }
    setLoading(false)
  }

  // Keyed apart: a reused node could carry the Back link's click on to the router as another link.
  if (stage === 'email') {
    return (
      <div class="signup-page" key="email">
        <SignupHeading invitation={invitation} billingLine={billingLine} />

        <EmailStep
          email={email}
          checking={checking}
          error={error}
          emailInput={emailInput}
          onEmail={setEmail}
          onContinue={() => void onEmailContinue()}
          onSkip={() => {
            setEmail('')
            toDetails()
          }}
        />

        <ProviderSignupButtons embedded={embedded} invitation={invitation} next={next} />

        {!embedded && (
          <p class="login-link">
            Already have an account? <a href={authPageHref('/login', next)}>Login</a>
          </p>
        )}
      </div>
    )
  }

  return (
    <div class="signup-page" key="details">
      <SignupHeading invitation={invitation} billingLine={billingLine} />

      <p class="signup-back">
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault()
            setError(null)
            setStage('email')
          }}
        >
          Back
        </a>
      </p>

      <div class="form-field">
        <label for="user">Username</label>
        <input
          id="user"
          name="user"
          type="text"
          required
          autoFocus
          autoComplete="username webauthn"
          pattern="^[a-z][a-z0-9_]{2,30}$"
          value={username}
          onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
        />
        <p class="field-hint">
          3-31 characters, start with a letter, lowercase letters, numbers, and underscores only
        </p>
      </div>

      <div class="form-field">
        <label for="display-name">Display name (optional)</label>
        <input
          id="display-name"
          name="display-name"
          type="text"
          autoComplete="name"
          maxLength={100}
          value={displayName}
          onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
        />
        <p class="field-hint">Shown in the feed. You can change it later.</p>
      </div>

      <div class="form-field">
        <label for="email">Email (optional)</label>
        <input
          ref={emailInput}
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          value={email}
          onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
        />
        <p class="field-hint">Private: only you and the server's admins see it.</p>
      </div>

      {!passwordsOn && !passkeyAvailable ? (
        <p class="not-available">{SIGNUP_NEEDS_BROWSER_MESSAGE}</p>
      ) : !usePassword || !passwordsOn ? (
        <PasskeySignupChoice
          error={error}
          loading={passkeyLoading}
          passwordsOn={passwordsOn}
          username={username}
          onSignup={onPasskeySignup}
          onUsePassword={() => {
            setUsePassword(true)
            setError(null)
          }}
        />
      ) : (
        <PasswordSignupForm
          canUsePasskey={passkeyAvailable}
          error={error}
          loading={loading}
          username={username}
          onSubmit={onPasswordSubmit}
          onUsePasskey={() => {
            setUsePassword(false)
            setError(null)
          }}
        />
      )}

      {!embedded && (
        <p class="login-link">
          Already have an account? <a href={authPageHref('/login', next)}>Login</a>
        </p>
      )}
    </div>
  )
}
