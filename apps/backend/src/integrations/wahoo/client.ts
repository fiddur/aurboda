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
import { readAtMost } from '../../services/read-at-most.ts'
import { redactSecrets } from '../../services/redact.ts'

export const WAHOO_PROVIDER = 'wahoo'
const API_BASE = 'https://api.wahooligan.com'
const AUTHORIZE_URL = `${API_BASE}/oauth/authorize`
const TOKEN_URL = `${API_BASE}/oauth/token`
const REQUEST_TIMEOUT_MS = 30_000
/** Up to the 256 MB an activity file may have. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
const MAX_ERROR_SUMMARY_LENGTH = 200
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

const REDIRECT_REFUSED = 'WahooRedirectRefusedError'

/** A file download that was answered with a redirect it was told not to follow. */
export const isRedirectRefused = (error: unknown): boolean =>
  error instanceof Error && error.name === REDIRECT_REFUSED

const redirectRefused = (status: number): Error =>
  Object.assign(new Error(`Wahoo's file server answered ${status}, a redirect that is not followed`), {
    name: REDIRECT_REFUSED,
  })

/** The numbers of a comma-separated header, each at its own position; a part that is no number is undefined. */
const headerNumbers = (headers: Headers, name: string): (number | undefined)[] =>
  (headers.get(name) ?? '').split(',').map((part) => {
    const parsed = part.trim() === '' ? Number.NaN : Number(part)
    return Number.isFinite(parsed) ? parsed : undefined
  })

const lowestPosition = (values: (number | undefined)[]): number =>
  values.reduce<number>(
    (lowest, value, index) =>
      value !== undefined && value < (values[lowest] ?? Number.POSITIVE_INFINITY) ? index : lowest,
    0,
  )

/**
 * Wahoo counts calls per day, hour and five minutes, and names the three in one header, in that order
 * (`X-RateLimit-Remaining: 4800, 800, 0`). The window with the fewest calls left is the one that stops
 * a pass, so that is the one answered. `X-RateLimit-Reset` is documented as the seconds left; a large
 * value is read as a Unix time.
 */
export const parseWahooRateLimit = (headers: Headers, now: Date): WahooRateLimit => {
  const remaining = headerNumbers(headers, 'X-RateLimit-Remaining')
  const resets = headerNumbers(headers, 'X-RateLimit-Reset')
  const window = lowestPosition(remaining)
  const reset = resets.length > 1 ? resets[window] : resets[0]
  return {
    limit: headerNumbers(headers, 'X-RateLimit-Limit')[window],
    remaining: remaining[window],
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

const errorTextOf = async (response: globalThis.Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown }
    if (typeof body.error === 'string') return body.error
    if (typeof body.message === 'string') return body.message
  } catch {
    // Not JSON: the text itself is the best summary there is.
  }
  return text
}

/** Wahoo's error text, fit for a log: an answer may echo the request, so `secrets` are taken out before the cut. */
const errorSummaryOf = async (response: globalThis.Response, secrets: string[]): Promise<string> =>
  redactSecrets(await errorTextOf(response), secrets)
    .replaceAll(/\p{Cc}/gu, ' ')
    .slice(0, MAX_ERROR_SUMMARY_LENGTH)

const TOKEN_FORM_SECRETS = ['client_secret', 'refresh_token', 'code']

export const wahooRedirectUri = (apiBaseUrl: string): string => oauthRedirectUri(apiBaseUrl, WAHOO_PROVIDER)
export const wahooWebhookUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/wahoo`

export const wahooClient = (
  getCredentials: WahooCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<WahooClientDeps> = {},
) => {
  const deps: WahooClientDeps = { ...defaultOAuth2ClientDeps(), ...overrides }

  const fetchWithTimeout =
    (timeoutMs: number): typeof fetch =>
    (input, init) =>
      deps.fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  const request = fetchWithTimeout(REQUEST_TIMEOUT_MS)
  const requestFile = fetchWithTimeout(DOWNLOAD_TIMEOUT_MS)

  const api = async <T>(method: 'GET' | 'DELETE', path: string, token: string): Promise<WahooAnswer<T>> => {
    const response = await request(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      method,
    })
    const rateLimit = parseWahooRateLimit(response.headers, deps.now())
    if (!response.ok) {
      throw wahooApiError(response.status, await errorSummaryOf(response, [token]), rateLimit)
    }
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
        postTokenForm(request, TOKEN_URL, form, async (response) =>
          wahooApiError(
            response.status,
            await errorSummaryOf(
              response,
              TOKEN_FORM_SECRETS.map((name) => form[name] ?? ''),
            ),
          ),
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

    /**
     * Downloads a workout file from Wahoo's CDN: no token, and not counted against the rate limit. Fails
     * once more than `maxBytes` have arrived, and on a redirect unless `followRedirects`.
     */
    async downloadFile(
      url: string,
      maxBytes: number,
      { followRedirects }: { followRedirects: boolean },
    ): Promise<Uint8Array> {
      if (new URL(url).protocol !== 'https:') throw new Error('Wahoo named a workout file that is not https')
      const response = await requestFile(url, {
        method: 'GET',
        redirect: followRedirects ? 'follow' : 'manual',
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        const isRedirect = response.status >= 300 && response.status < 400
        throw isRedirect && !followRedirects
          ? redirectRefused(response.status)
          : new Error(`Wahoo's file server answered ${response.status}`)
      }
      const oversized = () => new Error(`The workout file is more than the ${maxBytes} bytes an import takes`)
      if (Number(response.headers.get('Content-Length')) > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw oversized()
      }
      return readAtMost(response, maxBytes, oversized)
    },
  }
}

export type WahooClient = ReturnType<typeof wahooClient>
