import type { ServerStatusResponse, SignupProfile } from '@aurboda/api-spec'
import type { AxiosError } from 'axios'

import { signal } from '@preact/signals'
import axios from 'axios'

import { API_URL } from '../config'
import { initialAuth, isEmbedded, NATIVE_AUTH_EVENT, readNativeAuth } from '../embed'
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

type AuthState = { user?: string; token?: string; is_admin?: boolean }

const withNativeAuth = (fallback: AuthState): AuthState => readNativeAuth() ?? fallback

const embedded = isEmbedded()
export const auth = signal<AuthState>(initialAuth(embedded, readNativeAuth(), localStorage.getItem('auth')))
auth.subscribe((value) => {
  if (!embedded) localStorage.setItem('auth', JSON.stringify(value))
})

/**
 * Re-reads the native bridge whenever the app says its payload changed (`is_admin` learnt after the
 * page loaded), applied as at startup; no bridge or a malformed payload changes nothing.
 */
export const listenForNativeAuth = (target: Pick<EventTarget, 'addEventListener'>) =>
  target.addEventListener(NATIVE_AUTH_EVENT, () => {
    const next = withNativeAuth(auth.value)
    if (next !== auth.value) auth.value = next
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
/** Whether the server sends email: the login page offers account recovery only then. */
export const emailEnabled = signal(false)
/** Whether sign-in may go through a provider found from the email the user types (`POST /auth/oidc/discover`). */
export const oidcDynamicRegistration = signal(false)
/** The last /status request failed: the signup mode is unknown, so say nothing about signing up. */
export const statusFailed = signal(false)

let statusFetchPromise: Promise<void> | null = null

export const fetchStatus = async () => {
  if (signupMode.value !== undefined) return
  if (statusFetchPromise) return statusFetchPromise

  statusFetchPromise = (async () => {
    try {
      const response = await axios.get<ServerStatusResponse>(`${API_URL}/status`)
      const {
        billing_enabled,
        contact_fediverse,
        contact_reddit,
        email_enabled,
        official_feed,
        oidc_dynamic_registration,
        price_text,
        public_tag_pages,
        signup_allowed,
        signup_mode,
        trial_days,
        version,
      } = response.data
      signupAllowed.value = signup_allowed
      signupMode.value = signup_mode
      officialFeedEnabled.value = official_feed === true
      publicTagPages.value = public_tag_pages ?? []
      contactFediverse.value = contact_fediverse || null
      contactReddit.value = contact_reddit || null
      emailEnabled.value = email_enabled === true
      oidcDynamicRegistration.value = oidc_dynamic_registration === true
      serverBilling.value = { billing_enabled, price_text, trial_days }
      serverVersion.value = version || null
      statusFailed.value = false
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

export const login = async (user: string, pass: string): Promise<{ success: boolean; error?: string }> => {
  try {
    const response = await axios.post<{ token: string; is_admin?: boolean }>(`${API_URL}/login`, {
      password: pass,
      username: user,
    })

    if (response.data.token) {
      auth.value = { is_admin: response.data.is_admin, token: response.data.token, user }
      return { success: true }
    }
    return { error: 'No token received', success: false }
  } catch (error) {
    const axiosError = error as AxiosError<{ error?: string }>
    const message = axiosError.response?.data?.error ?? 'Login failed'
    logAuthFailure('Login failed', error)
    return { error: message, success: false }
  }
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

export const logout = () => {
  const token = auth.value.token
  if (token) {
    import('./push-signout').then(({ forgetBrowserPush }) => forgetBrowserPush(token)).catch(() => undefined)
  }
  clearCachedDashboards(() => localStorage)
  clearPeriodData(() => sessionStorage)
  auth.value = {}
}

/**
 * Map browser WebAuthn errors to user-friendly strings. The raw DOMException
 * messages ("The operation either timed out or was not allowed.") confuse
 * users — the underlying causes are usually cancellation or no matching
 * credential.
 */
const friendlyWebAuthnError = (error: unknown, fallback: string): string => {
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
    const { startRegistration } = await import('@simplewebauthn/browser')

    const optionsResp = await axios.post<{ options_json: string; success: boolean; error?: string }>(
      `${API_URL}/webauthn/signup/options`,
      { invitation, username: user },
    )
    const optionsJSON = JSON.parse(optionsResp.data.options_json) as Parameters<
      typeof startRegistration
    >[0]['optionsJSON']
    const attestation = await startRegistration({ optionsJSON })

    const verifyResp = await axios.post<{
      token?: string
      is_admin?: boolean
      username?: string
      verified: boolean
      error?: string
    }>(`${API_URL}/webauthn/signup/verify`, {
      ...profile,
      response_json: JSON.stringify(attestation),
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

export const loginWithPasskey = async (): Promise<{ success: boolean; error?: string }> => {
  try {
    // Lazy-import to keep the WebAuthn dep out of the bundle for users who never use passkeys.
    const { startAuthentication } = await import('@simplewebauthn/browser')

    const optionsResp = await axios.post<{ options_json: string; success: boolean; error?: string }>(
      `${API_URL}/webauthn/auth/options`,
      {},
    )
    const optionsJSON = JSON.parse(optionsResp.data.options_json) as Parameters<
      typeof startAuthentication
    >[0]['optionsJSON']
    const assertion = await startAuthentication({ optionsJSON })

    const verifyResp = await axios.post<{
      token?: string
      is_admin?: boolean
      username?: string
      verified: boolean
      error?: string
    }>(`${API_URL}/webauthn/auth/verify`, { response_json: JSON.stringify(assertion) })

    if (verifyResp.data.verified && verifyResp.data.token && verifyResp.data.username) {
      auth.value = {
        is_admin: verifyResp.data.is_admin,
        token: verifyResp.data.token,
        user: verifyResp.data.username,
      }
      return { success: true }
    }
    return { error: verifyResp.data.error ?? 'Verification failed', success: false }
  } catch (error) {
    const axiosError = error as AxiosError<{ error?: string }>
    const apiError = axiosError.response?.data?.error
    const message = apiError ?? friendlyWebAuthnError(error, 'Passkey login failed')
    logAuthFailure('Passkey login failed', error)
    return { error: message, success: false }
  }
}
