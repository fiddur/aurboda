import type { AndroidApp, LoginResponse, ServerStatusResponse, SignupProfile } from '@aurboda/api-spec'
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import type { AxiosError } from 'axios'

import { signal } from '@preact/signals'
import axios from 'axios'

import { API_URL } from '../config'
import { initialAuth, isEmbedded, isNativePasskeyError, NATIVE_AUTH_EVENT, readNativeAuth } from '../embed'
import { isAbortedCeremony } from '../utils/login'
import { createPasskey } from '../utils/passkeyCreate'
import { apiErrorText } from '../utils/profile'
import { clearCachedDashboards } from './dashboardCache'
import { clearPeriodData } from './periodDataCache'

/**
 * An axios error carries the request, password included, so only a fixed
 * message and the HTTP status reach the console.
 */
const logAuthFailure = (message: string, error: unknown) => {
  const status = (error as AxiosError | undefined)?.response?.status
  console.error(message, typeof status === 'number' ? status : 'network')
}

export type SignupMode = 'open' | 'invite_only' | 'closed'

export type AuthState = {
  user?: string
  token?: string
  is_admin?: boolean
  /** When the token was last renewed (epoch ms); without it the token is due (see session-renewal.ts). */
  token_renewed_at?: number
  /** The prompt whose own sign-in gave this session. It is part of the session, so that it ends with it. */
  confirmed_for?: string
  /** Kept in the place of a session that ended by itself: the browser's other tabs then come back after signing in. */
  session_ended?: true
}

/** A session a sign-in gave. */
export type NewSession = Pick<AuthState, 'confirmed_for' | 'is_admin'> & { token: string; user: string }

export interface SignInFailure {
  error: string
  /** The status the server answered with. */
  status?: number
  /** `no_answer`: nothing the server itself said. `passkey_unused`: the browser's passkey prompt was closed or timed out. */
  reason?: 'no_answer' | 'passkey_unused'
}

/** The session this browser has stored, which another tab may have changed. */
export const storedAuth = (): AuthState => {
  try {
    return JSON.parse(localStorage.getItem('auth') ?? '{}') ?? {}
  } catch {
    return {}
  }
}

const embedded = isEmbedded()
export const auth = signal<AuthState>(initialAuth(embedded, readNativeAuth(), localStorage.getItem('auth')))
let stores = !embedded
// Writing back what was only read, as every page would when it starts, could undo what another tab stores meanwhile.
auth.subscribe((value) => {
  const next = JSON.stringify(value)
  if (stores && next !== (localStorage.getItem('auth') ?? '{}')) localStorage.setItem('auth', next)
})

/**
 * Leaves this page without a session until it loads again, and what the browser has stored as it is: that may
 * be another account's by now, and nothing the page still had to save may go to that one.
 */
export const dropPageSession = (): void => {
  stores = false
  auth.value = {}
}

/**
 * Re-reads the native bridge whenever the app says its payload changed (a renewed token, `is_admin` learnt
 * after the page loaded). No bridge or a malformed payload changes nothing, nor does the app's account in a
 * page that is signed in to another, by a recovery link for example.
 */
export const listenForNativeAuth = (target: Pick<EventTarget, 'addEventListener'>) =>
  target.addEventListener(NATIVE_AUTH_EVENT, () => {
    const next = readNativeAuth()
    const { user } = auth.value
    if (next && (!user || next.user === user)) auth.value = next
  })

if (embedded) listenForNativeAuth(window)

// Keep signupAllowed for backwards compatibility
export const signupAllowed = signal<boolean | undefined>(undefined)
export const signupMode = signal<SignupMode | undefined>(undefined)
export const serverBilling = signal<
  Pick<ServerStatusResponse, 'billing_enabled' | 'trial_days' | 'price_text'>
>({})
/** Whether the instance has an official feed, its blog at `/blog`. */
export const officialFeedEnabled = signal(false)
/** The hashtags with a public page at `/tags/<tag>`. */
export const publicTagPages = signal<string[]>([])
/** The server admin's fediverse handle, `name@host`, or null when not set. */
export const contactFediverse = signal<string | null>(null)
/** The server admin's Reddit username, or null when not set. */
export const contactReddit = signal<string | null>(null)
/** What the server reports as its version: `1.0.<n>` for a release, else a commit sha or `dev`. */
export const serverVersion = signal<string | null>(null)
/** The Android app this server carries, or null when it carries none (or has not said yet). */
export const androidApp = signal<AndroidApp | null>(null)
/** Whether the server sends email: the login page offers account recovery only then. */
export const emailEnabled = signal(false)
/** Whether sign-in may go through a provider found from the email the user types (`POST /auth/oidc/discover`). */
export const oidcDynamicRegistration = signal(false)
/** False when the server takes no password signup or change; a password then signs in only an account with no other way in. */
export const passwordSignIn = signal(true)
/** The last /status request failed: the signup mode is unknown, so say nothing about signing up. */
export const statusFailed = signal(false)

type Ask<T> = () => Promise<T>
let keepStatus = (ask: Ask<ServerStatusResponse>): Promise<ServerStatusResponse> => ask()
let statusFetchPromise: Promise<void> | null = null

/** Has `/status` answered from a kept copy too, given here since what is kept knows whose it is from this file. */
export const setStatusKeeper = (keeper: typeof keepStatus): void => {
  keepStatus = keeper
}

const askForStatus = async (): Promise<ServerStatusResponse> =>
  (await axios.get<ServerStatusResponse>(`${API_URL}/status`)).data

const applyStatus = ({
  android_app,
  billing_enabled,
  contact_fediverse,
  contact_reddit,
  email_enabled,
  official_feed,
  oidc_dynamic_registration,
  password_sign_in,
  price_text,
  public_tag_pages,
  signup_allowed,
  signup_mode,
  trial_days,
  version,
}: ServerStatusResponse): void => {
  signupAllowed.value = signup_allowed
  signupMode.value = signup_mode
  officialFeedEnabled.value = official_feed === true
  publicTagPages.value = public_tag_pages ?? []
  contactFediverse.value = contact_fediverse || null
  contactReddit.value = contact_reddit || null
  emailEnabled.value = email_enabled === true
  oidcDynamicRegistration.value = oidc_dynamic_registration === true
  passwordSignIn.value = password_sign_in !== false
  serverBilling.value = { billing_enabled, price_text, trial_days }
  serverVersion.value = version || null
  androidApp.value = android_app ?? null
  statusFailed.value = false
}

/** Asks for the status again after an outage, which may have left the page with an old one or with none. */
export const refreshStatus = async (): Promise<void> => {
  if (signupMode.value === undefined && !statusFailed.value) return
  try {
    applyStatus(await keepStatus(askForStatus))
  } catch {
    // What the page has stays.
  }
}

export const fetchStatus = async () => {
  if (signupMode.value !== undefined) return
  if (statusFetchPromise) return statusFetchPromise

  statusFetchPromise = (async () => {
    try {
      applyStatus(await keepStatus(askForStatus))
    } catch (error) {
      logAuthFailure('Status fetch failed', error)
      signupAllowed.value = false
      statusFailed.value = true
      statusFetchPromise = null
    }
  })()

  return statusFetchPromise
}

export const ensureStatusLoaded = () => fetchStatus()

const signInFailure = (failure: unknown, error: string): SignInFailure => {
  if (!axios.isAxiosError<{ error?: string }>(failure)) {
    const unused = isAbortedCeremony(failure) || (failure as Error | undefined)?.name === 'NotAllowedError'
    return { error, ...(unused && { reason: 'passkey_unused' }) }
  }
  const { response } = failure
  return { error, status: response?.status, ...(!response?.data?.error && { reason: 'no_answer' }) }
}

/** Signs in without touching the session this browser has. */
export const requestPasswordSession = async (
  user: string,
  password: string,
): Promise<{ session: NewSession; addLoginMethod: boolean } | SignInFailure> => {
  try {
    const { data } = await axios.post<LoginResponse>(`${API_URL}/login`, { password, username: user })
    if (!data.token) return { error: 'No token received' }
    return {
      addLoginMethod: data.add_login_method === true,
      session: { is_admin: data.is_admin, token: data.token, user },
    }
  } catch (error) {
    logAuthFailure('Login failed', error)
    const axiosError = error as AxiosError<{ error?: string }>
    return signInFailure(error, axiosError.response?.data?.error ?? 'Login failed')
  }
}

export const login = async (
  user: string,
  pass: string,
): Promise<{ success: boolean; error?: string; addLoginMethod?: boolean }> => {
  const result = await requestPasswordSession(user, pass)
  if (!('session' in result)) return { error: result.error, success: false }
  auth.value = result.session
  return { addLoginMethod: result.addLoginMethod, success: true }
}

export const signup = async (
  user: string,
  pass: string,
  invitation?: string,
  profile: SignupProfile = {},
): Promise<{ success: boolean; error?: string }> => {
  try {
    const response = await axios.post<{ token: string; is_admin?: boolean }>(`${API_URL}/signup`, {
      ...profile,
      invitation,
      password: pass,
      username: user,
    })

    if (response.data.token) {
      auth.value = { is_admin: response.data.is_admin, token: response.data.token, user }
      return { success: true }
    }
    return { error: 'No token received', success: false }
  } catch (error) {
    const axiosError = error as AxiosError<{ error?: unknown }>
    const message = apiErrorText(axiosError.response?.data?.error, 'Signup failed')
    logAuthFailure('Signup failed', error)
    return { error: message, success: false }
  }
}

/** What the browser keeps of an account next to its session, except for unsaved drafts. */
export const clearKeptData = (): void => {
  clearCachedDashboards(() => localStorage)
  clearPeriodData(() => sessionStorage)
}

/**
 * Pages sign out with `signOut` (leave-session.ts), which also takes the browser off push and leaves the page.
 * `ended`: nobody asked to, the session ended by itself.
 */
export const logout = (ended = false): void => {
  clearKeptData()
  auth.value = ended ? { session_ended: true } : {}
}

/**
 * Map browser WebAuthn errors to user-friendly strings. The raw DOMException
 * messages ("The operation either timed out or was not allowed.") confuse
 * users — the underlying causes are usually cancellation or no matching
 * credential.
 */
const friendlyWebAuthnError = (error: unknown, fallback: string): string => {
  if (isNativePasskeyError(error)) return error.message
  const e = error as { name?: string; message?: string } | undefined
  if (!e) return fallback
  switch (e.name) {
    case 'NotAllowedError':
      return 'Passkey prompt was cancelled or timed out.'
    case 'InvalidStateError':
      return 'A passkey for this account is already registered on this device.'
    case 'NotSupportedError':
      return 'This browser or device does not support passkeys.'
    case 'SecurityError':
      return 'Passkeys are not available on this origin (server may be misconfigured).'
    case 'AbortError':
      return 'Passkey prompt was cancelled.'
    default:
      return e.message ?? fallback
  }
}

export const signupWithPasskey = async (
  user: string,
  invitation?: string,
  profile: SignupProfile = {},
): Promise<{ success: boolean; error?: string }> => {
  try {
    const optionsResp = await axios.post<{ options_json: string; success: boolean; error?: string }>(
      `${API_URL}/webauthn/signup/options`,
      { invitation, username: user },
    )
    const responseJson = await createPasskey(optionsResp.data.options_json)

    const verifyResp = await axios.post<{
      token?: string
      is_admin?: boolean
      username?: string
      verified: boolean
      error?: string
    }>(`${API_URL}/webauthn/signup/verify`, {
      ...profile,
      response_json: responseJson,
      username: user,
    })

    if (verifyResp.data.verified && verifyResp.data.token && verifyResp.data.username) {
      auth.value = {
        is_admin: verifyResp.data.is_admin,
        token: verifyResp.data.token,
        user: verifyResp.data.username,
      }
      return { success: true }
    }
    return { error: verifyResp.data.error ?? 'Signup failed', success: false }
  } catch (error) {
    const axiosError = error as AxiosError<{ error?: unknown }>
    const message = apiErrorText(
      axiosError.response?.data?.error,
      friendlyWebAuthnError(error, 'Passkey signup failed'),
    )
    logAuthFailure('Passkey signup failed', error)
    return { error: message, success: false }
  }
}

type PasskeyLoginResult = { success: boolean; error?: string }

const passkeyOptions = async () => {
  const optionsResp = await axios.post<{ options_json: string; success: boolean; error?: string }>(
    `${API_URL}/webauthn/auth/options`,
    {},
  )
  return JSON.parse(optionsResp.data.options_json) as PublicKeyCredentialRequestOptionsJSON
}

const verifyPasskey = async (
  assertion: AuthenticationResponseJSON,
): Promise<{ session: NewSession } | SignInFailure> => {
  const { data } = await axios.post<{
    token?: string
    is_admin?: boolean
    username?: string
    verified: boolean
    error?: string
  }>(`${API_URL}/webauthn/auth/verify`, { response_json: JSON.stringify(assertion) })

  if (data.verified && data.token && data.username) {
    return { session: { is_admin: data.is_admin, token: data.token, user: data.username } }
  }
  return { error: data.error ?? 'Verification failed' }
}

const passkeyLoginError = (error: unknown): string => {
  const axiosError = error as AxiosError<{ error?: string }>
  return axiosError.response?.data?.error ?? friendlyWebAuthnError(error, 'Passkey login failed')
}

/** Asks for a passkey without touching the session this browser has. `calledOff` ends it, or keeps it from starting. */
export const requestPasskeySession = async (
  calledOff?: AbortSignal,
): Promise<{ session: NewSession } | SignInFailure> => {
  try {
    // Lazy-import to keep the WebAuthn dep out of the bundle for users who never use passkeys.
    const { startAuthentication, WebAuthnAbortService } = await import('@simplewebauthn/browser')
    const optionsJSON = await passkeyOptions()
    calledOff?.throwIfAborted()
    calledOff?.addEventListener('abort', () => WebAuthnAbortService.cancelCeremony())
    return await verifyPasskey(await startAuthentication({ optionsJSON }))
  } catch (error) {
    logAuthFailure('Passkey login failed', error)
    return signInFailure(error, passkeyLoginError(error))
  }
}

export const loginWithPasskey = async (): Promise<PasskeyLoginResult> => {
  const result = await requestPasskeySession()
  if (!('session' in result)) return { error: result.error, success: false }
  auth.value = result.session
  return { success: true }
}

export type PasskeyAutofillResult =
  | { status: 'signed_in' }
  /** Ended by another ceremony or by the page: nothing to show. */
  | { status: 'aborted' }
  /** No autofill in this browser, no field to offer it on, or no options to start with: nothing to show. */
  | { status: 'unavailable' }
  /** The visitor chose a passkey and then cancelled the browser's prompt. */
  | { status: 'cancelled' }
  | { status: 'failed'; error: string }

const autofillAssertion = async (): Promise<
  AuthenticationResponseJSON | Exclude<PasskeyAutofillResult, { status: 'signed_in' | 'failed' }>
> => {
  try {
    const { browserSupportsWebAuthnAutofill, startAuthentication } = await import('@simplewebauthn/browser')
    if (!(await browserSupportsWebAuthnAutofill())) return { status: 'unavailable' }
    return await startAuthentication({ optionsJSON: await passkeyOptions(), useBrowserAutofill: true })
  } catch (error) {
    if (isAbortedCeremony(error)) return { status: 'aborted' }
    return (error as { name?: string } | undefined)?.name === 'NotAllowedError'
      ? { status: 'cancelled' }
      : { status: 'unavailable' }
  }
}

/**
 * Offers the browser's saved passkeys in the sign-in field's autofill (WebAuthn conditional
 * mediation), never as a pop-up. Resolves once a passkey was chosen and checked, or the offer ended.
 */
export const loginWithPasskeyAutofill = async (): Promise<PasskeyAutofillResult> => {
  const assertion = await autofillAssertion()
  if ('status' in assertion) return assertion
  try {
    const result = await verifyPasskey(assertion)
    if (!('session' in result)) return { error: result.error, status: 'failed' }
    auth.value = result.session
    return { status: 'signed_in' }
  } catch (error) {
    logAuthFailure('Passkey login failed', error)
    return { error: passkeyLoginError(error), status: 'failed' }
  }
}

/** Ends a pending passkey offer, as the login page closes. */
export const cancelPasskeyCeremony = async () => {
  const { WebAuthnAbortService } = await import('@simplewebauthn/browser')
  WebAuthnAbortService.cancelCeremony()
}
