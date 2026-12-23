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
import {
  createOAuth2Client,
  defaultOAuth2ClientDeps,
  type OAuth2ClientDeps,
  type OAuth2CredentialGetter,
  oauthRedirectUri,
} from '../../services/oauth2-client.ts'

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

/** Withings' own status codes for a refused token, and for too many requests. */
const AUTH_FAILURE_STATUSES = new Set([100, 101, 102, 200, 401])
export const WITHINGS_RATE_LIMIT_STATUS = 601

/** Resolves the admin-configured OAuth app, or `null` when the server has none. */
export type WithingsCredentialGetter = OAuth2CredentialGetter

export interface WithingsClientDeps extends Omit<OAuth2ClientDeps, 'fetch'> {
  auditInfo: typeof auditInfo
  deleteUserMappingByUsername: (username: string) => Promise<boolean>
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

const defaultDeps = (): WithingsClientDeps => ({
  ...defaultOAuth2ClientDeps(),
  auditInfo,
  deleteUserMappingByUsername: (username) => getCentralDb().deleteWithingsUserMappingByUsername(username),
  getSyncState,
  http: axios.create({ headers: { Accept: 'application/json' } }),
  resetSyncState,
  upsertSyncState,
  upsertUserMapping: (withingsUserId, username) =>
    getCentralDb().upsertWithingsUserMapping(withingsUserId, username),
})

/** The OAuth callback URL — also the callback URI the admin registers with Withings. */
export const withingsRedirectUri = (apiBaseUrl: string): string =>
  oauthRedirectUri(apiBaseUrl, WITHINGS_PROVIDER)

/** Where Withings sends data notifications. */
export const withingsNotifyUrl = (apiBaseUrl: string): string => `${apiBaseUrl}/webhooks/withings`

const formOf = (fields: Record<string, string | number>): URLSearchParams =>
  new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value)]))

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
      throw withingsApiError(`Withings status ${status}${answer?.error ? ` — ${answer.error}` : ''}`, status)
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

  /** Subscribes every appli; a refusal is recorded and audited, never thrown. */
  const subscribePush = async (user: string): Promise<WithingsPushStatus> => {
    const failures: string[] = []
    let token: string
    try {
      token = await getAccessToken(user)
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
      await deps.auditWarn(user, 'sync', 'Withings push subscription failed', { error: failures[0] })
      return recordPush(user, failures)
    }
    for (const appli of WITHINGS_NOTIFY_APPLIS) {
      try {
        await post(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'subscribe', appli, callbackurl: notifyUrl, comment: NOTIFY_COMMENT }),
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
          for (const appli of WITHINGS_NOTIFY_APPLIS) {
            try {
              await post(
                WITHINGS_NOTIFY_URL,
                formOf({ action: 'revoke', appli, callbackurl: notifyUrl }),
                token,
              )
            } catch {
              // An appli never subscribed answers an error; the others must still be revoked.
            }
          }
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
      for (;;) {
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
    },

    subscribePush,

    async getPushStatus(user: string): Promise<WithingsPushStatus> {
      return pushStatusOf(await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE))
    },

    /**
     * At most once a day: asks Withings which notifications stand and subscribes again when one of ours is
     * missing. A subscription refused while the notify URL was unreachable heals this way once it is reachable.
     */
    async ensurePush(user: string): Promise<void> {
      const state = await deps.getSyncState(user, WITHINGS_PUSH_PROVIDER, WITHINGS_PUSH_DATA_TYPE)
      const checkedAt = state?.updated_at ?? state?.last_sync_time
      if (checkedAt && isAfter(checkedAt, subHours(deps.now(), PUSH_CHECK_HOURS))) return
      try {
        const token = await getAccessToken(user)
        const listed = await post<WithingsNotifyListBody>(
          WITHINGS_NOTIFY_URL,
          formOf({ action: 'list' }),
          token,
        )
        const ours = new Set(
          (listed?.profiles ?? []).filter((p) => p.callbackurl === notifyUrl).map((p) => Number(p.appli)),
        )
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
