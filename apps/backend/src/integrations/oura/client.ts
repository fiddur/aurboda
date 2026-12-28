import type { Request, Response } from 'express'

import axios, { type AxiosResponse } from 'axios'
import { addDays, addSeconds, formatISO, isAfter, isBefore, isFuture, min } from 'date-fns'

import type { OAuthToken } from '../../db/types.ts'
import type { OuraDataType } from './process.ts'

import {
  deleteOAuthToken,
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
import {
  HEART_RATE_WINDOW_DAYS,
  type OuraSession,
  ouraSessionRecord,
  type OuraTag,
  ouraTagWithComment,
} from './records.ts'
import { ouraUserAgent } from './user-agent.ts'

/** Oura tag record used during sync processing (mapped to activities). */
export interface OuraTagWithComment {
  source: 'oura'
  external_id: string
  tag: string
  tag_key?: string
  /** The name is the bare `tag_key`: no mapping of the user's own and no custom name. */
  tag_from_code?: boolean
  start_time: Date
  end_time?: Date
  comment?: string
}

/** A sampled series as Oura answers it (`PublicSample`): `timestamp` is when the first item was recorded. */
export type OuraSample = { interval: number; items: (number | null)[]; timestamp?: string }

/** Raw Oura sleep period record from /v2/usercollection/sleep */
export type OuraSleepPeriodRaw = {
  id: string
  type: string // 'long_sleep' | 'sleep' | 'late_nap' | 'rest' | 'deleted'
  bedtime_start: string
  bedtime_end: string
  sleep_phase_5_min: string | null
  heart_rate: OuraSample | null
  hrv?: OuraSample | null
  /** Not in Oura's sleep model; read only from records stored in an older shape. */
  heart_rate_variability?: OuraSample | null
  average_hrv: number | null
  lowest_heart_rate: number | null
  average_heart_rate: number | null
  readiness_score_delta: number | null
  day: string
}

/** Oura turned the refresh token down; `invalid_client` and other errors are the server's, not the user's. */
const isRefreshTokenRejected = (error: unknown): boolean => {
  const response = (error as { response?: { status?: number; data?: { error?: unknown } } } | null)?.response
  return (response?.status === 400 || response?.status === 401) && response.data?.error === 'invalid_grant'
}

/** Not expired, with a 100 second buffer. */
const isStillValid = (token: OAuthToken): boolean =>
  token.expires_at !== undefined && isFuture(addSeconds(token.expires_at, -100))

const OURA_REVOKE_URL = 'https://api.ouraring.com/oauth/revoke'
const OURA_COLLECTION_URL = 'https://api.ouraring.com/v2/usercollection'

export const ouraHeaders = (token?: string): Record<string, string> => ({
  'User-Agent': ouraUserAgent(),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
})

export type OuraPageHandler = (records: unknown[]) => Promise<void>

/** The Oura data types read by date range, as opposed to heart rate, which is read by date-time windows. */
export type OuraDocumentDataType = Exclude<OuraDataType, 'heartRate'>

const dateParam = (date: Date) => formatISO(date, { representation: 'date' })

const withinTimes =
  (field: string) =>
  (records: unknown[], start: Date, end: Date): unknown[] =>
    (records as Record<string, string>[]).filter(
      (record) => isBefore(record[field], end) && isAfter(record[field], start),
    )

/** Records that have only a `day`, kept when the day is one of the range's days. */
const withinDays = (records: unknown[], start: Date, end: Date): unknown[] => {
  const first = dateParam(start)
  const last = dateParam(end)
  return (records as { day?: unknown }[]).filter(
    ({ day }) => typeof day === 'string' && day >= first && day <= last,
  )
}

const sessionsWithin = (records: unknown[], start: Date, end: Date): unknown[] =>
  (records as OuraSession[])
    .map(ouraSessionRecord)
    .filter(({ startTime, endTime }) => isBefore(startTime, end) && isAfter(endTime, start))

const sleepsWithin = (records: unknown[], start: Date, end: Date): unknown[] =>
  (records as OuraSleepPeriodRaw[]).filter(
    ({ bedtime_start, bedtime_end }) => isBefore(bedtime_start, end) && isAfter(bedtime_end, start),
  )

const workoutsWithin = (records: unknown[], start: Date, end: Date): unknown[] =>
  (records as { start_datetime: string; end_datetime: string }[]).filter(
    ({ start_datetime, end_datetime }) => isBefore(start_datetime, end) && isAfter(end_datetime, start),
  )

const tagsWithin =
  (tagMappings?: Record<string, string>) =>
  (records: unknown[], start: Date, end: Date): OuraTagWithComment[] =>
    (records as OuraTag[])
      .map((tag) => ouraTagWithComment(tag, tagMappings))
      .filter(
        ({ start_time, end_time }) => isBefore(start_time, end) && (!end_time || isAfter(end_time, start)),
      )

type Selector = (records: unknown[], start: Date, end: Date) => unknown[]

const documentTypes: Record<Exclude<OuraDocumentDataType, 'tags'>, { path: string; select: Selector }> = {
  dailyActivity: { path: 'daily_activity', select: withinDays },
  dailyCardiovascularAge: { path: 'daily_cardiovascular_age', select: withinDays },
  dailyReadiness: { path: 'daily_readiness', select: withinTimes('timestamp') },
  dailyResilience: { path: 'daily_resilience', select: withinDays },
  dailySleep: { path: 'daily_sleep', select: withinTimes('timestamp') },
  dailySpo2: { path: 'daily_spo2', select: withinDays },
  dailyStress: { path: 'daily_stress', select: withinDays },
  sessions: { path: 'session', select: sessionsWithin },
  sleep: { path: 'sleep', select: sleepsWithin },
  workouts: { path: 'workout', select: workoutsWithin },
}

/** Every page of a collection, following `next_token` until Oura gives none. */
const eachPage = async (
  path: string,
  params: Record<string, string>,
  token: string,
  onPage: OuraPageHandler,
): Promise<void> => {
  let nextToken: string | undefined
  do {
    const response = await axios.get(`${OURA_COLLECTION_URL}/${path}`, {
      headers: ouraHeaders(token),
      params: nextToken ? { ...params, next_token: nextToken } : params,
    })
    await onPage((response.data?.data as unknown[] | undefined) ?? [])
    nextToken = (response.data?.next_token as string | null | undefined) || undefined
  } while (nextToken)
}

const statusOf = (error: unknown): number | undefined =>
  (error as { response?: { status?: number } })?.response?.status

/** `[start, end)` cut into windows of at most `HEART_RATE_WINDOW_DAYS`, oldest first. */
export const heartRateWindows = (start: Date, end: Date): { start: Date; end: Date }[] => {
  const windows: { start: Date; end: Date }[] = []
  for (let from = start; isBefore(from, end); from = addDays(from, HEART_RATE_WINDOW_DAYS)) {
    windows.push({ end: min([addDays(from, HEART_RATE_WINDOW_DAYS), end]), start: from })
  }
  return windows
}

const heartRateWindow = async (
  start: Date,
  end: Date,
  token: string,
  onPage: OuraPageHandler,
  halved = false,
): Promise<void> => {
  try {
    await eachPage(
      'heartrate',
      { end_datetime: end.toISOString(), start_datetime: start.toISOString() },
      token,
      onPage,
    )
  } catch (error) {
    if (halved || statusOf(error) !== 400) throw error
    const middle = new Date((start.getTime() + end.getTime()) / 2)
    await heartRateWindow(start, middle, token, onPage, true)
    await heartRateWindow(middle, end, token, onPage, true)
  }
}

export interface OuraClientOptions {
  onUserAuthenticated?: (ouraUserId: string, username: string) => Promise<void>
  now?: () => Date
  auditWarn?: typeof auditWarn
}

/** Credentials about to be stored, read in place of the stored ones; null clears one. */
export interface OuraCredentialChange {
  oura_client_id?: string | null
  oura_client_secret?: string | null
}

export type OuraCredentialGetter = (
  change?: OuraCredentialChange,
) => Promise<{ clientId: string; clientSecret: string }>

export const ouraClient = (
  getCredentials: OuraCredentialGetter,
  apiBaseUrl: string,
  options?: OuraClientOptions,
) => {
  const redirectUri = `${apiBaseUrl}/auth/ouracb`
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

  const refresh = async (user: string, token: OAuthToken): Promise<string> => {
    const { clientId, clientSecret } = await getCredentials()
    const tokenUrl = new URL('https://cloud.ouraring.com/oauth/token')
    tokenUrl.searchParams.append('grant_type', 'refresh_token')
    tokenUrl.searchParams.append('refresh_token', token.refresh_token!)
    tokenUrl.searchParams.append('client_id', clientId)
    tokenUrl.searchParams.append('client_secret', clientSecret)

    let response: AxiosResponse<{ access_token: string; refresh_token: string; expires_in: number }>
    try {
      response = await axios.post(tokenUrl.toString(), undefined, { headers: ouraHeaders() })
    } catch (error) {
      if (!isRefreshTokenRejected(error)) throw error
      // Another process, or a refresh that landed after our read, may have used this refresh token first.
      const stored = await getOAuthToken(user, 'oura')
      if (stored && stored.refresh_token !== token.refresh_token && isStillValid(stored)) {
        return stored.access_token
      }
      await markOAuthTokenRefused(user, 'oura', token.refresh_token)
      throw error
    }
    const { access_token, refresh_token, expires_in } = response.data

    await upsertOAuthToken(user, {
      access_token,
      expires_at: addSeconds(new Date(), expires_in),
      provider: 'oura',
      refresh_token,
    })

    return access_token
  }

  const getAccessToken = async (user: string): Promise<string> => {
    const token = await getOAuthToken(user, 'oura')
    if (!token) throw new Error('User has no Oura OAuth token')
    if (isStillValid(token)) return token.access_token

    const inFlight = refreshing.get(user)
    if (inFlight) return inFlight
    const pending = refresh(user, token).finally(() => refreshing.delete(user))
    refreshing.set(user, pending)
    return pending
  }

  /**
   * The records of `dataType` in the range, a page at a time: as the sync's processing takes them (sessions and tags
   * mapped), and only those in the range.
   */
  const forEachPage = async (
    dataType: OuraDocumentDataType,
    start: Date,
    end: Date,
    token: string,
    onPage: OuraPageHandler,
    { tagMappings }: { tagMappings?: Record<string, string> } = {},
  ): Promise<void> => {
    const { path, select } =
      dataType === 'tags'
        ? { path: 'enhanced_tag', select: tagsWithin(tagMappings) }
        : documentTypes[dataType]
    await eachPage(
      path,
      { end_date: dateParam(addDays(end, 1)), start_date: dateParam(start) },
      token,
      async (records) => {
        const selected = select(records, start, end)
        if (selected.length > 0) await onPage(selected)
      },
    )
  }

  /** Heart rate rows of `[start, end)`, a page at a time, asked for in windows of at most 30 days. */
  const forEachHeartRatePage = async (
    start: Date,
    end: Date,
    token: string,
    onPage: OuraPageHandler,
  ): Promise<void> => {
    for (const window of heartRateWindows(start, end)) {
      await heartRateWindow(window.start, window.end, token, async (records) => {
        if (records.length > 0) await onPage(records)
      })
    }
  }

  const collect = async (fetch: (onPage: OuraPageHandler) => Promise<void>): Promise<unknown[]> => {
    const all: unknown[] = []
    await fetch(async (records) => {
      all.push(...records)
    })
    return all
  }

  const getAll = (dataType: OuraDocumentDataType, start: Date, end: Date, token: string) =>
    collect((onPage) => forEachPage(dataType, start, end, token, onPage))

  const getPersonalInfo = async (accessToken: string): Promise<{ id: string } | null> => {
    try {
      const response = await axios.get(`${OURA_COLLECTION_URL}/personal_info`, {
        headers: ouraHeaders(accessToken),
      })
      return response.data
    } catch (error) {
      console.error('Failed to fetch Oura personal info:', error instanceof Error ? error.message : error)
      return null
    }
  }

  /**
   * Audits a failed connection and, when the exchange already granted a token, revokes it (and
   * clears it if stored) so no grant is left at Oura; the revoke's outcome is audited too.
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
    await audit(user, 'auth', 'Oura OAuth connection failed', { error: messageOf(failure) })
    if (token) {
      try {
        await axios.post(OURA_REVOKE_URL, undefined, {
          headers: ouraHeaders(),
          params: { access_token: token },
        })
        if (grant.stored) await deleteOAuthToken(user, 'oura')
        await audit(user, 'auth', 'Oura grant revoked after the connection failed')
      } catch (revokeFailure) {
        await audit(user, 'auth', 'Oura grant could not be revoked after the connection failed', {
          error: messageOf(revokeFailure),
        })
      }
    }
    return { ok: false, reason: 'auth_failed' }
  }

  return {
    /**
     * Oura's redirect carries no Aurboda login, so it only hands the code and state to the
     * signed-in page, which finishes through `complete`.
     */
    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, 'oura', async (state) => {
        const credentials = await readCredentials()
        if (!credentials) return 'not_configured'
        return verifyOAuthState(state, { provider: 'oura' }, credentials.clientSecret, now())
          ? null
          : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the Oura account to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await readCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }
      const { clientId, clientSecret } = credentials

      const stateUser = verifyOAuthState(state, { provider: 'oura' }, clientSecret, now())
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await audit(user, 'auth', 'Oura sign-in started by another account was refused')
        return { ok: false, reason: 'wrong_user' }
      }

      if (!(await schemaInitialized(user))) {
        await initializeSchema(user)
      }

      const grant: { token: unknown; stored: boolean } = { stored: false, token: null }
      try {
        const tokenUrl = new URL('https://cloud.ouraring.com/oauth/token')
        tokenUrl.searchParams.append('grant_type', 'authorization_code')
        tokenUrl.searchParams.append('client_id', clientId)
        tokenUrl.searchParams.append('client_secret', clientSecret)
        tokenUrl.searchParams.append('code', code)
        tokenUrl.searchParams.append('redirect_uri', redirectUri)

        const response = await axios.post(tokenUrl.toString(), undefined, { headers: ouraHeaders() })
        const { access_token, refresh_token, expires_in, scope } = response.data
        grant.token = access_token

        await upsertOAuthToken(user, {
          access_token,
          expires_at: addSeconds(now(), expires_in),
          provider: 'oura',
          refresh_token,
          scopes: typeof scope === 'string' && scope !== '' ? scope.split(' ') : undefined,
        })
        grant.stored = true

        // The Oura user id mapping routes webhook notifications to this user.
        if (options?.onUserAuthenticated) {
          const personalInfo = await getPersonalInfo(access_token)
          if (personalInfo?.id) {
            await options.onUserAuthenticated(personalInfo.id, user)
          }
        }
        return { ok: true }
      } catch (failure) {
        return failConnection(user, failure, [clientSecret, code], grant)
      }
    },

    async disconnect(user: string): Promise<void> {
      const token = await getOAuthToken(user, 'oura')
      if (!token) return

      if (token.access_token) {
        // A lapsed subscription answers 403 here; the local grant must go regardless.
        try {
          await axios.post(OURA_REVOKE_URL, undefined, {
            headers: ouraHeaders(),
            params: { access_token: token.access_token },
          })
        } catch (error) {
          console.warn(
            `Oura token revoke failed for ${user}, deleting local grant anyway:`,
            redactSecret(error instanceof Error ? error.message : String(error), token.access_token),
          )
        }
      }

      await deleteOAuthToken(user, 'oura')
    },

    forEachHeartRatePage,
    forEachPage,

    getAccessToken,

    getDailyActivity: (start: Date, end: Date, token: string) => getAll('dailyActivity', start, end, token),

    getDailyCardiovascularAge: (start: Date, end: Date, token: string) =>
      getAll('dailyCardiovascularAge', start, end, token),

    getDailyReadiness: (start: Date, end: Date, token: string) => getAll('dailyReadiness', start, end, token),

    getDailyResilience: (start: Date, end: Date, token: string) =>
      getAll('dailyResilience', start, end, token),

    getDailySleep: (start: Date, end: Date, token: string) => getAll('dailySleep', start, end, token),

    getDailySpo2: (start: Date, end: Date, token: string) => getAll('dailySpo2', start, end, token),

    getDailyStress: (start: Date, end: Date, token: string) => getAll('dailyStress', start, end, token),

    getHeartRate: (start: Date, end: Date, token: string) =>
      collect((onPage) => forEachHeartRatePage(start, end, token, onPage)),

    getSessions: async (start: Date, end: Date, token: string) =>
      (await getAll('sessions', start, end, token)) as ReturnType<typeof ouraSessionRecord>[],

    getSleep: async (start: Date, end: Date, token: string): Promise<OuraSleepPeriodRaw[]> =>
      (await getAll('sleep', start, end, token)) as OuraSleepPeriodRaw[],

    getTags: async (
      start: Date,
      end: Date,
      token: string,
      tagMappings?: Record<string, string>,
    ): Promise<OuraTagWithComment[]> =>
      (await collect((onPage) =>
        forEachPage('tags', start, end, token, onPage, { tagMappings }),
      )) as OuraTagWithComment[],

    getWorkouts: (start: Date, end: Date, token: string) => getAll('workouts', start, end, token),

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
          .json({ error: 'Oura not configured — set credentials in Admin Settings', success: false })
        return
      }

      const location = new URL('https://cloud.ouraring.com/oauth/authorize')
      location.searchParams.append('response_type', 'code')
      location.searchParams.append('client_id', clientId)
      location.searchParams.append('redirect_uri', redirectUri)
      location.searchParams.append('state', signOAuthState({ provider: 'oura', user }, clientSecret, now()))
      res.json({ success: true, url: location.toString() })
    },
  }
}
