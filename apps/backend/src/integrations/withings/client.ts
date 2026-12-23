/**
 * Withings OAuth2 grant, measurements and data notifications. Every answer is HTTP 200 with a `status` code, so
 * failures are read from the body. Access tokens live 3 h; refresh tokens rotate on every refresh and the old one
 * dies 8 h later, so each refresh stores the new one at once.
 *
 * Notification subscriptions are per user: made after `complete`, re-made by `subscribePush`, and checked at most
 * daily by `ensurePush`. Their state is a sync-state row of its own (`withings_push`), which no sync writes.
 */

import type { WithingsPushStatus } from '@aurboda/api-spec'

import axios, { type AxiosInstance, isAxiosError } from 'axios'
import { isAfter, subHours } from 'date-fns'
import { createHmac } from 'node:crypto'

import type { SyncState } from '../../db/types.ts'
import type {
  WithingsAnswer,
  WithingsMeasureBody,
  WithingsMeasureGroup,
  WithingsMeasureQuery,
  WithingsNotifyListBody,
  WithingsTokenBody,
} from './types.ts'

import { getSyncState, resetSyncState, upsertSyncState } from '../../db/index.ts'
import { auditInfo } from '../../services/audit-log.ts'
import { getCentralDb } from '../../services/central-db.ts'
import { constantTimeEqual } from '../../services/constant-time.ts'
import {
  createOAuth2Client,
  defaultOAuth2ClientDeps,
  type OAuth2ClientDeps,
  type OAuth2CredentialGetter,
  oauthRedirectUri,
} from '../../services/oauth2-client.ts'
import { redactSecrets } from '../../services/redact.ts'

export const WITHINGS_PROVIDER = 'withings'
export const WITHINGS_PUSH_PROVIDER = 'withings_push'
const WITHINGS_PUSH_DATA_TYPE = 'notify'

const WITHINGS_AUTH_URL = 'https://account.withings.com/oauth2_user/authorize2'
export const WITHINGS_API_BASE = 'https://wbsapi.withings.net'
const WITHINGS_TOKEN_URL = `${WITHINGS_API_BASE}/v2/oauth2`
const WITHINGS_MEASURE_URL = `${WITHINGS_API_BASE}/measure`
const WITHINGS_NOTIFY_URL = `${WITHINGS_API_BASE}/notify`

export const WITHINGS_SCOPES = ['user.metrics', 'user.info'] as const

/** Weight and body composition, temperature, blood pressure / heart rate / SpO2, and profile changes. */
export const WITHINGS_NOTIFY_APPLIS = [1, 2, 4, 46] as const

const NOTIFY_COMMENT = 'Aurboda'

/** How often a scheduled sync checks that the subscriptions still stand. */
const PUSH_CHECK_HOURS = 24

const NOTIFY_TOKEN_LENGTH = 32

const UNMAPPED_PUSH_TEXT =
  'Another Aurboda account connected this Withings account later and receives its notifications. This account syncs on the schedule; reconnect Withings here to move them.'

const MAX_MEASURE_PAGES = 500
const MAX_ERROR_TEXT_LENGTH = 200

/** Withings' own status codes for a refused token, and for too many requests. */
const AUTH_FAILURE_STATUSES = new Set([100, 101, 102, 200, 401])
export const WITHINGS_RATE_LIMIT_STATUS = 601

/** Resolves the admin-configured OAuth app, or `null` when the server has none. */
export type WithingsCredentialGetter = OAuth2CredentialGetter

export interface WithingsClientDeps extends Omit<OAuth2ClientDeps, 'fetch'> {
  auditInfo: typeof auditInfo
  deleteUserMappingByUsername: (username: string) => Promise<boolean>
  /** Null when another Aurboda user connected the same Withings account later. */
  getWithingsUserIdByUsername: (username: string) => Promise<string | null>
  getSyncState: (user: string, provider: string, dataType: string) => Promise<SyncState | null>
  resetSyncState: (user: string, provider: string, dataType?: string) => Promise<void>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  upsertUserMapping: (withingsUserId: string, username: string) => Promise<void>
  http: AxiosInstance
}

/** A Withings answer whose `status` is not 0, or an HTTP failure (`status` is then the HTTP status). */
export interface WithingsApiError extends Error {
  /** The HTTP status, or the `status` of Withings' JSON answer. */
  status: number
}

export const withingsApiError = (message: string, status: number): WithingsApiError =>
  Object.assign(new Error(message), { name: 'WithingsApiError', status })

export const isWithingsApiError = (error: unknown): error is WithingsApiError =>
  error instanceof Error && error.name === 'WithingsApiError'

export const isWithingsRateLimit = (error: unknown): error is WithingsApiError =>
  isWithingsApiError(error) && (error.status === WITHINGS_RATE_LIMIT_STATUS || error.status === 429)

export const isWithingsAuthFailure = (error: unknown): error is WithingsApiError =>
  isWithingsApiError(error) && AUTH_FAILURE_STATUSES.has(error.status)

/** Withings turned the refresh token down; a misconfigured app (wrong secret) is the server's, not the user's. */
const isRefreshRefused = (error: unknown): boolean =>
  isWithingsAuthFailure(error) || (isWithingsApiError(error) && /refresh.?token/i.test(error.message))

export const createWithingsHttp = (): AxiosInstance =>
  axios.create({
    headers: { Accept: 'application/json' },
    maxContentLength: 20 * 1024 * 1024,
    maxRedirects: 0,
    timeout: 30_000,
  })

const defaultDeps = (): WithingsClientDeps => ({
  ...defaultOAuth2ClientDeps(),
  auditInfo,
  deleteUserMappingByUsername: (username) => getCentralDb().deleteWithingsUserMappingByUsername(username),
  getSyncState,
  getWithingsUserIdByUsername: (username) => getCentralDb().getWithingsUserIdByUsername(username),
  http: createWithingsHttp(),
  resetSyncState,
  upsertSyncState,
  upsertUserMapping: (withingsUserId, username) =>
    getCentralDb().upsertWithingsUserMapping(withingsUserId, username),
})

/** The OAuth callback URL — also the callback URI the admin registers with Withings. */
export const withingsRedirectUri = (apiBaseUrl: string): string =>
  oauthRedirectUri(apiBaseUrl, WITHINGS_PROVIDER)

/** Where Withings sends data notifications; a subscription adds the user's token to it. */
export const withingsNotifyUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/withings`

/** Withings does not sign its notifications, so each user's callback URL carries this token, which the POST must bring. */
export const withingsNotifyToken = (clientSecret: string, username: string): string =>
  createHmac('sha256', clientSecret)
    .update(`withings-notify-v1\n${username}`)
    .digest('base64url')
    .slice(0, NOTIFY_TOKEN_LENGTH)

export const withingsUserNotifyUrl = (apiBaseUrl: string, clientSecret: string, username: string): string =>
  `${withingsNotifyUrl(apiBaseUrl)}?${new URLSearchParams({ token: withingsNotifyToken(clientSecret, username) })}`

const formOf = (fields: Record<string, string | number>): URLSearchParams =>
  new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value)]))

const secretsOf = (form: URLSearchParams, token: string | undefined): string[] => {
  const callbackUrl = form.get('callbackurl')
  return [
    token,
    form.get('client_secret'),
    form.get('refresh_token'),
    form.get('code'),
    callbackUrl,
    callbackUrl && URL.parse(callbackUrl)?.searchParams.get('token'),
  ].filter((secret): secret is string => !!secret)
}

/** Redacted before it is cut, so no part of a secret is left at the end. */
const errorTextOf = (error: unknown, secrets: readonly string[]): string =>
  redactSecrets(String(error), secrets)
    .replaceAll(/\p{Cc}/gu, ' ')
    .slice(0, MAX_ERROR_TEXT_LENGTH)

const pushStatusOf = (state: SyncState | null): WithingsPushStatus => {
  if (!state) return { checked_at: null, error: null, status: 'unknown' }
  return {
    checked_at: (state.updated_at ?? state.last_sync_time)?.toISOString() ?? null,
    error: state.status === 'error' ? (state.error_message ?? null) : null,
    status: state.status === 'error' ? 'failed' : 'subscribed',
  }
}

export const withingsClient = (
  getCredentials: WithingsCredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<WithingsClientDeps> = {},
) => {
  const deps: WithingsClientDeps = { ...defaultDeps(), ...overrides }
  const notifyUrl = withingsNotifyUrl(apiBaseUrl)

  const post = async <T>(url: string, form: URLSearchParams, token?: string): Promise<T> => {
    let answer: WithingsAnswer<T>
    try {
      const response = await deps.http.post<WithingsAnswer<T>>(url, form, {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      })
      answer = response.data
    } catch (error) {
      if (isAxiosError(error) && error.response) {
        throw withingsApiError(`Withings HTTP ${error.response.status}`, error.response.status)
      }
      throw error
    }
    if (answer?.status !== 0) {
      const status = typeof answer?.status === 'number' ? answer.status : -1
      const text = answer?.error ? ` — ${errorTextOf(answer.error, secretsOf(form, token))}` : ''
      throw withingsApiError(`Withings status ${status}${text}`, status)
    }
    return answer.body as T
  }

  const oauth = createOAuth2Client<WithingsTokenBody>(
    {
      authorizeUrl: WITHINGS_AUTH_URL,
      isRefusal: isRefreshRefused,
      label: 'Withings',
      linkAccount: {
        externalId: async (token) => String(token.userid),
        save: deps.upsertUserMapping,
      },
      onConnected: async (user) => {
        await subscribePush(user)
      },
      onDisconnected: async (user) => {
        await deps.deleteUserMappingByUsername(user)
        await deps.resetSyncState(user, WITHINGS_PUSH_PROVIDER)
      },
      provider: WITHINGS_PROVIDER,
      scopeSeparator: ',',
      scopes: WITHINGS_SCOPES,
      // A token request is an `action` in Withings' JSON envelope, not a plain OAuth2 token answer.
      tokenRequest: (fields) =>
        post<WithingsTokenBody>(WITHINGS_TOKEN_URL, formOf({ action: 'requesttoken', ...fields })),
    },
    getCredentials,
    apiBaseUrl,
    deps,
  )
  const { getAccessToken } = oauth

  const userNotifyUrl = async (user: string): Promise<string> => {
    const credentials = await getCredentials()
    if (!credentials) throw new Error('The server has no Withings app configured')
    return withingsUserNotifyUrl(apiBaseUrl, credentials.clientSecret, user)
  }

  const revokeNotification = async (token: string, appli: number, callbackurl: string): Promise<void> => {
    try {
      await post(WITHINGS_NOTIFY_URL, formOf({ action: 'revoke', appli, callbackurl }), token)
    } catch {
      // An appli never subscribed answers an error; the others must still be revoked.
    }
  }

  /** Ours, but not the one the user is subscribed with now; Withings' list is not trusted to hold a string. */
  const isStaleNotifyUrl = (url: unknown, current: string): url is string =>
    typeof url === 'string' && url !== current && (url === notifyUrl || url.startsWith(`${notifyUrl}?`))

  const recordPush = async (user: string, failures: string[]): Promise<WithingsPushStatus> => {
    const now = deps.now()
    await deps.upsertSyncState(user, {
      data_type: WITHINGS_PUSH_DATA_TYPE,
      error_message: failures.length > 0 ? failures.join('; ') : undefined,
      last_sync_time: failures.length > 0 ? undefined : now,
      provider: WITHINGS_PUSH_PROVIDER,
      status: failures.length > 0 ? 'error' : 'idle',
    })
    return pushStatusOf(await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE))
  }

  const receivesNotifications = async (user: string): Promise<boolean> =>
    (await deps.getWithingsUserIdByUsername(user)) !== null

  /**
   * Subscribes every appli; a refusal is recorded and audited, never thrown. A user another one took the Withings
   * account's mapping from is not subscribed, since their notifications would be ignored.
   */
  const subscribePush = async (user: string): Promise<WithingsPushStatus> => {
    const failures: string[] = []
    let token: string
    let callbackurl: string
    try {
      if (!(await receivesNotifications(user))) return await recordPush(user, [UNMAPPED_PUSH_TEXT])
      token = await getAccessToken(user)
      callbackurl = await userNotifyUrl(user)
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
      await deps.auditWarn(user, 'sync', 'Withings push subscription failed', { error: failures[0] })
      return recordPush(user, failures)
    }
    for (const appli of WITHINGS_NOTIFY_APPLIS) {
      try {
        await post(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'subscribe', appli, callbackurl, comment: NOTIFY_COMMENT }),
          token,
        )
      } catch (error) {
        failures.push(`appli ${appli}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (failures.length > 0) {
      await deps.auditWarn(user, 'sync', 'Withings push subscription failed', {
        callback_url: notifyUrl,
        error: failures.join('; '),
      })
    } else {
      await deps.auditInfo(user, 'sync', 'Withings push subscribed', { applis: [...WITHINGS_NOTIFY_APPLIS] })
    }
    return recordPush(user, failures)
  }

  return {
    ...oauth,
    notifyUrl,

    /**
     * Revokes the notifications (best effort), then drops the grant, the mapping and the push state. A grant
     * Withings no longer honours must not keep the local connection alive.
     */
    async disconnect(user: string): Promise<void> {
      if (await oauth.isConnected(user)) {
        try {
          const token = await getAccessToken(user)
          const callbackurl = await userNotifyUrl(user)
          for (const appli of WITHINGS_NOTIFY_APPLIS) await revokeNotification(token, appli, callbackurl)
        } catch (error) {
          await deps.auditWarn(user, 'auth', 'Withings notifications could not be revoked', {
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      await oauth.disconnect(user)
    },

    /**
     * Asks Withings for a new access token, which it refuses once the user unlinked Aurboda; the refusal marks
     * the grant as `getAccessToken` does. Answers whether the grant still stands.
     */
    async verifyGrant(user: string): Promise<'ok' | 'refused' | 'not_connected' | 'unavailable'> {
      const grant = await oauth.liveGrant(user)
      if (!grant?.refresh_token) return 'not_connected'
      try {
        await oauth.refreshGrant(user, grant.refresh_token)
        return 'ok'
      } catch (error) {
        return isRefreshRefused(error) ? 'refused' : 'unavailable'
      }
    },

    /** Every measure group the query matches, following `more`/`offset` until Withings has no more. */
    async getMeasureGroups(
      token: string,
      query: WithingsMeasureQuery,
      meastypes: readonly number[],
    ): Promise<WithingsMeasureGroup[]> {
      const groups: WithingsMeasureGroup[] = []
      let offset: number | undefined
      for (let page = 0; page < MAX_MEASURE_PAGES; page++) {
        const body = await post<WithingsMeasureBody>(
          WITHINGS_MEASURE_URL,
          formOf({
            action: 'getmeas',
            category: 1,
            meastypes: meastypes.join(','),
            ...query,
            ...(offset !== undefined ? { offset } : {}),
          }),
          token,
        )
        groups.push(...(body?.measuregrps ?? []))
        const more = body?.more === true || (typeof body?.more === 'number' && body.more > 0)
        if (!more || typeof body?.offset !== 'number' || body.offset === offset) return groups
        offset = body.offset
      }
      throw withingsApiError(`Withings kept paging past ${MAX_MEASURE_PAGES} pages`, -1)
    },

    subscribePush,

    /** Whether a notification's `token` is the one in the callback URL this server subscribed `user` with. */
    async isNotifyTokenValid(user: string, token: string | undefined): Promise<boolean> {
      if (typeof token !== 'string' || token.length !== NOTIFY_TOKEN_LENGTH) return false
      const credentials = await getCredentials()
      return (
        credentials !== null && constantTimeEqual(token, withingsNotifyToken(credentials.clientSecret, user))
      )
    },

    async getPushStatus(user: string): Promise<WithingsPushStatus> {
      return pushStatusOf(await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE))
    },

    /**
     * At most once a day: asks Withings which notifications stand and subscribes again when one of ours is
     * missing. A subscription refused while the notify URL was unreachable heals this way once it is reachable, and
     * one whose notifications are ignored, made under an earlier client secret or for an Aurboda user who
     * connected this Withings account before, is revoked.
     */
    async ensurePush(user: string): Promise<void> {
      const state = await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE)
      const checkedAt = state?.updated_at ?? state?.last_sync_time
      if (checkedAt && isAfter(checkedAt, subHours(deps.now(), PUSH_CHECK_HOURS))) return
      try {
        if (!(await receivesNotifications(user))) {
          await recordPush(user, [UNMAPPED_PUSH_TEXT])
          return
        }
        const token = await getAccessToken(user)
        const listed = await post<WithingsNotifyListBody>(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'list' }),
          token,
        )
        const current = await userNotifyUrl(user)
        const profiles = listed?.profiles ?? []
        for (const { appli, callbackurl } of profiles) {
          if (isStaleNotifyUrl(callbackurl, current)) await revokeNotification(token, appli, callbackurl)
        }
        const ours = new Set(profiles.filter((p) => p.callbackurl === current).map((p) => Number(p.appli)))
        if (WITHINGS_NOTIFY_APPLIS.every((appli) => ours.has(appli))) {
          await recordPush(user, [])
          return
        }
      } catch {
        // A failed list is no reason not to try subscribing, which records its own failure.
      }
      await subscribePush(user)
    },
  }
}

export type WithingsClient = ReturnType<typeof withingsClient>
