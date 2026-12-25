/**
 * All API methods return { data, headers } so the queue processor can
 * read rate limit headers (X-ReadRateLimit-Usage).
 */

import type { Request, Response } from 'express'

import axios, { type AxiosResponse } from 'axios'
import { addSeconds, isFuture } from 'date-fns'

import type { OAuthToken } from '../../db/types.ts'
import type {
  StravaAthleteProfile,
  StravaDetailedActivity,
  StravaRateLimitInfo,
  StravaStreamsResponse,
  StravaSummaryActivity,
  StravaTokenResponse,
} from './types.ts'

import {
  getOAuthToken,
  initializeSchema,
  markOAuthTokenRefused,
  schemaInitialized,
  upsertOAuthToken,
} from '../../db/index.ts'
import { auditWarn } from '../../services/audit-log.ts'
import { handOverOAuthCallback, type OAuthCompletion } from '../../services/oauth-completion.ts'
import { redactSecret } from '../../services/redact.ts'
import { signOAuthState, verifyOAuthState } from '../../services/signed-oauth-state.ts'
import { parseStravaJson, stravaIdOf } from './ids.ts'
import { parseRateLimitHeaders } from './types.ts'

const STRAVA_AUTH_URL = 'https://www.strava.com/oauth/authorize'
const STRAVA_TOKEN_URL = 'https://www.strava.com/oauth/token'
const STRAVA_DEAUTHORIZE_URL = 'https://www.strava.com/oauth/deauthorize'
const STRAVA_API_BASE = 'https://www.strava.com/api/v3'
const STRAVA_SCOPES = 'activity:read_all,profile:read_all,read'

export interface StravaClientOptions {
  onUserAuthenticated?: (stravaAthleteId: string, username: string) => Promise<void>
  now?: () => Date
  auditWarn?: typeof auditWarn
}

export type StravaCredentialGetter = () => Promise<{ clientId: string; clientSecret: string }>

export interface StravaApiResponse<T> {
  data: T
  rateLimit: StravaRateLimitInfo
}

/** Parses Strava JSON without rounding 64-bit ids; a body that is not JSON passes through as axios's default does. */
export const stravaResponseTransform = (data: unknown): unknown => {
  if (typeof data !== 'string' || data === '') return data
  try {
    return parseStravaJson(data)
  } catch {
    return data
  }
}

/** Strava turned the refresh token down: its error list names the `RefreshToken` resource or `refresh_token` field. */
const isRefreshTokenRejected = (error: unknown): boolean => {
  const data = (error as { response?: { data?: { errors?: unknown } } } | null)?.response?.data
  const errors = Array.isArray(data?.errors) ? (data.errors as { resource?: unknown; field?: unknown }[]) : []
  return errors.some((entry) => entry?.resource === 'RefreshToken' || entry?.field === 'refresh_token')
}

/** Not expired, with a 100 second buffer. */
const isStillValid = (token: OAuthToken): boolean =>
  token.expires_at !== undefined && isFuture(addSeconds(token.expires_at, -100))

export const stravaClient = (
  getCredentials: StravaCredentialGetter,
  apiBaseUrl: string,
  options?: StravaClientOptions,
) => {
  const redirectUri = `${apiBaseUrl}/auth/stravacb`
  const now = options?.now ?? (() => new Date())
  const audit = options?.auditWarn ?? auditWarn
  const refreshing = new Map<string, Promise<string>>()

  const readCredentials = async () => {
    try {
      return await getCredentials()
    } catch {
      return null
    }
  }

  const apiGet = async <T>(path: string, token: string): Promise<StravaApiResponse<T>> => {
    const response: AxiosResponse<T> = await axios.get(`${STRAVA_API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      transformResponse: stravaResponseTransform,
    })
    return {
      data: response.data,
      rateLimit: parseRateLimitHeaders(response.headers as Record<string, unknown>),
    }
  }

  const refresh = async (user: string, token: OAuthToken): Promise<string> => {
    const { clientId, clientSecret } = await getCredentials()
    let response: AxiosResponse<StravaTokenResponse>
    try {
      response = await axios.post(
        STRAVA_TOKEN_URL,
        {
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'refresh_token',
          refresh_token: token.refresh_token,
        },
        { transformResponse: stravaResponseTransform },
      )
    } catch (error) {
      if (!isRefreshTokenRejected(error)) throw error
      // Another process, or a refresh that landed after our read, may have used this refresh token first.
      const stored = await getOAuthToken(user, 'strava')
      if (stored && stored.refresh_token !== token.refresh_token && isStillValid(stored)) {
        return stored.access_token
      }
      await markOAuthTokenRefused(user, 'strava', token.refresh_token)
      throw error
    }

    const { access_token, refresh_token, expires_at } = response.data

    await upsertOAuthToken(user, {
      access_token,
      expires_at: new Date(expires_at * 1000),
      provider: 'strava',
      refresh_token,
    })

    return access_token
  }

  const getAccessToken = async (user: string): Promise<string> => {
    const token = await getOAuthToken(user, 'strava')
    if (!token) throw new Error('User has no Strava OAuth token')
    if (isStillValid(token)) return token.access_token

    const inFlight = refreshing.get(user)
    if (inFlight) return inFlight
    const pending = refresh(user, token).finally(() => refreshing.delete(user))
    refreshing.set(user, pending)
    return pending
  }

  /**
   * Audits a failed connection and, when the exchange already granted a token, revokes it (and
   * clears it if stored) so no grant is left at Strava; the revoke's outcome is audited too.
   */
  const failConnection = async (
    user: string,
    failure: unknown,
    secrets: string[],
    grant: { token: unknown; stored: boolean },
  ): Promise<OAuthCompletion> => {
    const token = typeof grant.token === 'string' ? grant.token : ''
    const redact = (text: string) =>
      [...secrets, token].reduce((acc, secret) => redactSecret(acc, secret), text)
    const messageOf = (error: unknown) => redact(error instanceof Error ? error.message : String(error))
    await audit(user, 'auth', 'Strava OAuth connection failed', { error: messageOf(failure) })
    if (token) {
      try {
        await axios.post(STRAVA_DEAUTHORIZE_URL, undefined, { params: { access_token: token } })
        if (grant.stored) await upsertOAuthToken(user, { access_token: '', provider: 'strava' })
        await audit(user, 'auth', 'Strava grant revoked after the connection failed')
      } catch (revokeFailure) {
        await audit(user, 'auth', 'Strava grant could not be revoked after the connection failed', {
          error: messageOf(revokeFailure),
        })
      }
    }
    return { ok: false, reason: 'auth_failed' }
  }

  return {
    /**
     * Strava's redirect carries no Aurboda login, so it only hands the code and state to the
     * signed-in page, which finishes through `complete`.
     */
    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, 'strava', async (state) => {
        const credentials = await readCredentials()
        if (!credentials) return 'not_configured'
        return verifyOAuthState(state, { provider: 'strava' }, credentials.clientSecret, now())
          ? null
          : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the Strava athlete to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await readCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }
      const { clientId, clientSecret } = credentials

      const stateUser = verifyOAuthState(state, { provider: 'strava' }, clientSecret, now())
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await audit(user, 'auth', 'Strava sign-in started by another account was refused')
        return { ok: false, reason: 'wrong_user' }
      }

      if (!(await schemaInitialized(user))) {
        await initializeSchema(user)
      }

      const grant: { token: unknown; stored: boolean } = { stored: false, token: null }
      try {
        const response = await axios.post<StravaTokenResponse>(
          STRAVA_TOKEN_URL,
          {
            client_id: clientId,
            client_secret: clientSecret,
            code,
            grant_type: 'authorization_code',
          },
          { transformResponse: stravaResponseTransform },
        )

        const { access_token, refresh_token, expires_at, athlete } = response.data
        grant.token = access_token
        const onUserAuthenticated = options?.onUserAuthenticated
        // Before the token is stored, so a sign-in that cannot be linked leaves no grant behind.
        if (onUserAuthenticated && !athlete) throw new Error('Strava token response has no athlete')
        const athleteId = onUserAuthenticated && athlete ? stravaIdOf(athlete) : null

        await upsertOAuthToken(user, {
          access_token,
          expires_at: new Date(expires_at * 1000),
          provider: 'strava',
          refresh_token,
          scopes: STRAVA_SCOPES.split(','),
        })
        grant.stored = true

        if (onUserAuthenticated && athleteId !== null) {
          await onUserAuthenticated(athleteId, user)
        }

        return { ok: true }
      } catch (failure) {
        return failConnection(user, failure, [clientSecret, code], grant)
      }
    },

    getAccessToken,

    /** Revoke the app's access at Strava and clear the stored grant. Does nothing without a grant. */
    async deauthorize(user: string): Promise<void> {
      const token = await getOAuthToken(user, 'strava')
      if (!token?.access_token) return
      const accessToken = await getAccessToken(user)
      await axios.post(STRAVA_DEAUTHORIZE_URL, undefined, { params: { access_token: accessToken } })
      await upsertOAuthToken(user, { access_token: '', provider: 'strava' })
    },

    async getActivity(token: string, activityId: string): Promise<StravaApiResponse<StravaDetailedActivity>> {
      return apiGet(`/activities/${activityId}`, token)
    },

    async getActivityStreams(
      token: string,
      activityId: string,
    ): Promise<StravaApiResponse<StravaStreamsResponse>> {
      return apiGet(
        `/activities/${activityId}/streams?keys=heartrate,latlng,altitude,time,distance,velocity_smooth,cadence,watts,temp&key_by_type=true`,
        token,
      )
    },

    async getAthleteProfile(token: string): Promise<StravaApiResponse<StravaAthleteProfile>> {
      return apiGet('/athlete', token)
    },

    async getAuthorizeUrl(req: Request, res: Response) {
      const user = req.user
      if (!user) {
        res.status(401).json({ error: 'Not authenticated', success: false })
        return
      }

      let clientId: string
      let clientSecret: string
      try {
        ;({ clientId, clientSecret } = await getCredentials())
      } catch {
        res
          .status(400)
          .json({ error: 'Strava not configured — set credentials in Admin Settings', success: false })
        return
      }

      const state = signOAuthState({ provider: 'strava', user }, clientSecret, now())

      const location = new URL(STRAVA_AUTH_URL)
      location.searchParams.append('client_id', clientId)
      location.searchParams.append('redirect_uri', redirectUri)
      location.searchParams.append('response_type', 'code')
      location.searchParams.append('scope', STRAVA_SCOPES)
      location.searchParams.append('state', state)
      location.searchParams.append('approval_prompt', 'auto')

      res.json({ success: true, url: location.toString() })
    },

    async listActivities(
      token: string,
      params: { before?: number; after?: number; page?: number; per_page?: number },
    ): Promise<StravaApiResponse<StravaSummaryActivity[]>> {
      const searchParams = new URLSearchParams()
      if (params.before) searchParams.append('before', String(params.before))
      if (params.after) searchParams.append('after', String(params.after))
      if (params.page) searchParams.append('page', String(params.page))
      searchParams.append('per_page', String(params.per_page ?? 200))

      const qs = searchParams.toString()
      return apiGet(`/athlete/activities${qs ? `?${qs}` : ''}`, token)
    },
  }
}

export type StravaClient = ReturnType<typeof stravaClient>
