/**
 * Wahoo Cloud API: OAuth with the three scopes a workout import needs, and the calls a sync pass
 * makes. Every API answer carries Wahoo's per-app rate limit, which the pass reads to stop in time.
 * See docs/wahoo.md.
 */
import { addSeconds, isAfter } from 'date-fns'

import {
  createOAuth2Client,
  defaultOAuth2ClientDeps,
  type OAuth2ClientDeps,
  type OAuth2CredentialGetter,
  oauthRedirectUri,
  postTokenForm,
} from '../../services/oauth2-client.ts'

export const WAHOO_PROVIDER = 'wahoo'
const API_BASE = 'https://api.wahooligan.com'
const AUTHORIZE_URL = `${API_BASE}/oauth/authorize`
const TOKEN_URL = `${API_BASE}/oauth/token`
export const WAHOO_SCOPES = ['user_read', 'workouts_read', 'offline_data'] as const

/** When a 429 carries no reset header: Wahoo's shortest window is five minutes. */
const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5 * 60

/** The admin-configured Wahoo app, or null when the server has none. */
export type WahooCredentialGetter = OAuth2CredentialGetter

export interface WahooRateLimit {
  limit?: number
  remaining?: number
  resetAt?: Date
}

export interface WahooWorkout {
  id: number
  name?: string | null
  starts?: string | null
  workout_type_id?: number | null
  created_at?: string | null
  updated_at?: string | null
  workout_summary?: { file?: { url?: string | null } | null } | null
}

export interface WahooUser {
  id: number
}

export interface WahooWorkoutPage {
  workouts: WahooWorkout[]
  total?: number
  page?: number
  per_page?: number
}

export interface WahooAnswer<T> {
  body: T
  rateLimit: WahooRateLimit
}

export interface WahooApiError extends Error {
  status: number
  /** The OAuth `error` code or the error text Wahoo answered with. */
  summary: string
  rateLimit: WahooRateLimit
}

export const isWahooApiError = (error: unknown): error is WahooApiError =>
  error instanceof Error && error.name === 'WahooApiError'

const wahooApiError = (status: number, summary: string, rateLimit: WahooRateLimit = {}): WahooApiError =>
  Object.assign(new Error(`Wahoo API ${status}${summary ? ` — ${summary}` : ''}`), {
    name: 'WahooApiError',
    rateLimit,
    status,
    summary,
  })

const headerNumber = (headers: Headers, name: string): number | undefined => {
  const value = headers.get(name)
  if (value === null || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * `X-RateLimit-Reset` read either way Wahoo may send it: a large value is a Unix time in seconds,
 * a small one the seconds left in the window.
 */
export const parseWahooRateLimit = (headers: Headers, now: Date): WahooRateLimit => {
  const reset = headerNumber(headers, 'X-RateLimit-Reset')
  return {
    limit: headerNumber(headers, 'X-RateLimit-Limit'),
    remaining: headerNumber(headers, 'X-RateLimit-Remaining'),
    resetAt: reset === undefined ? undefined : reset > 1e9 ? new Date(reset * 1000) : addSeconds(now, reset),
  }
}

/** When to try again after a 429: the reset Wahoo named, else its shortest window from now. */
export const wahooRetryAt = (rateLimit: WahooRateLimit, now: Date): Date =>
  rateLimit.resetAt && isAfter(rateLimit.resetAt, now)
    ? rateLimit.resetAt
    : addSeconds(now, DEFAULT_RATE_LIMIT_WAIT_SECONDS)

export interface WahooClientDeps extends OAuth2ClientDeps {
  /** Links the Wahoo user id to the Aurboda user, so webhook events find them; called when a connection completes. */
  onUserAuthenticated?: (wahooUserId: string, username: string) => Promise<void>
}

const errorSummaryOf = async (response: globalThis.Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown }
    if (typeof body.error === 'string') return body.error
    if (typeof body.message === 'string') return body.message
  } catch {
    // Not JSON: the text itself is the best summary there is.
  }
  return text.slice(0, 200)
}

export const wahooRedirectUri = (apiBaseUrl: string): string => oauthRedirectUri(apiBaseUrl, WAHOO_PROVIDER)
export const wahooWebhookUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/wahoo`

export const wahooClient = (
  getCredentials: WahooCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<WahooClientDeps> = {},
) => {
  const deps: WahooClientDeps = { ...defaultOAuth2ClientDeps(), ...overrides }

  const api = async <T>(method: 'GET' | 'DELETE', path: string, token: string): Promise<WahooAnswer<T>> => {
    const response = await deps.fetch(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      method,
    })
    const rateLimit = parseWahooRateLimit(response.headers, deps.now())
    if (!response.ok) throw wahooApiError(response.status, await errorSummaryOf(response), rateLimit)
    const text = await response.text()
    return { body: (text ? JSON.parse(text) : null) as T, rateLimit }
  }

  const getUser = (token: string): Promise<WahooAnswer<WahooUser>> => api('GET', '/v1/user', token)
  const onUserAuthenticated = deps.onUserAuthenticated

  // Wahoo allows ten live tokens per user and app, so the stored one is used until it expires.
  const oauth = createOAuth2Client(
    {
      authorizeUrl: AUTHORIZE_URL,
      isRefusal: (error) => isWahooApiError(error) && error.summary === 'invalid_grant',
      label: 'Wahoo',
      linkAccount: onUserAuthenticated && {
        externalId: async (token) => String((await getUser(token.access_token)).body.id),
        save: onUserAuthenticated,
      },
      provider: WAHOO_PROVIDER,
      revoke: async (token) => {
        await api('DELETE', '/v1/permissions', token)
      },
      scopeSeparator: ' ',
      scopes: WAHOO_SCOPES,
      tokenRequest: (form) =>
        postTokenForm(deps.fetch, TOKEN_URL, form, async (response) =>
          wahooApiError(response.status, await errorSummaryOf(response)),
        ),
    },
    getCredentials,
    apiBaseUrl,
    deps,
  )

  return {
    ...oauth,

    /** The Wahoo user the token belongs to. */
    getUser,

    /** One page of the user's workouts, newest first. */
    listWorkouts(token: string, page: number, perPage: number): Promise<WahooAnswer<WahooWorkoutPage>> {
      return api(
        'GET',
        `/v1/workouts?${new URLSearchParams({ page: String(page), per_page: String(perPage) })}`,
        token,
      )
    },

    /** A workout with its summary, whose `file.url` is the FIT file once Wahoo has processed the ride. */
    getWorkout(token: string, workoutId: number): Promise<WahooAnswer<WahooWorkout>> {
      return api('GET', `/v1/workouts/${encodeURIComponent(String(workoutId))}`, token)
    },

    /** Downloads a workout file from Wahoo's CDN: no token, and not counted against the rate limit. */
    async downloadFile(url: string, maxBytes: number): Promise<Uint8Array> {
      if (new URL(url).protocol !== 'https:') throw new Error('Wahoo named a workout file that is not https')
      const response = await deps.fetch(url, { method: 'GET' })
      if (!response.ok) throw wahooApiError(response.status, await errorSummaryOf(response))
      const declared = Number(response.headers.get('Content-Length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`The workout file is ${declared} bytes, more than the ${maxBytes} an import takes`)
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > maxBytes) {
        throw new Error(
          `The workout file is ${bytes.byteLength} bytes, more than the ${maxBytes} an import takes`,
        )
      }
      return bytes
    },
  }
}

export type WahooClient = ReturnType<typeof wahooClient>
