/**
 * Uses custom GET requests for endpoints not covered by the library.
 *
 * Auth is via username/password login → OAuth tokens persisted as a serialized
 * blob in oauth_tokens. Credentials are never stored.
 */

import type { IGarminTokens } from '@fiddur/garmin-connect'

import garminConnectPkg from '@fiddur/garmin-connect'
const { GarminConnect } = garminConnectPkg

import { getOAuthToken, markOAuthTokenRefused, upsertOAuthToken } from '../../db/index.ts'
import { auditError, auditInfo } from '../../services/audit-log.ts'

export const redactSecret = (message: string, secret: string): string => {
  if (!secret) return message
  const forms = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]
  return forms.reduce((acc, form) => (form ? acc.split(form).join('[REDACTED]') : acc), message)
}

const errorStatus = (error: unknown): number | undefined => {
  if (error === null || typeof error !== 'object') return undefined
  const { response, status } = error as { response?: { status?: unknown }; status?: unknown }
  const candidate = typeof status === 'number' ? status : response?.status
  if (typeof candidate === 'number') return candidate
  const fromMessage = error instanceof Error ? /^ERROR: \((\d{3})\)/.exec(error.message) : null
  return fromMessage ? Number(fromMessage[1]) : undefined
}

/**
 * The garmin-connect fork's login errors can embed the submitted request
 * (including the password), so none of the original message is kept.
 */
export const sanitizeGarminLoginError = (error: unknown): Error => {
  const status = errorStatus(error)
  return new Error(status ? `Garmin SSO login failed (${status})` : 'Garmin SSO login failed')
}

/** Daily stress response from /wellness-service/wellness/dailyStress/{date} */
export interface GarminStressData {
  calendarDate: string
  overallStressLevel: number
  restStressDuration: number
  activityStressDuration: number
  uncategorizedStressDuration: number
  totalStressDuration: number
  lowStressDuration: number
  mediumStressDuration: number
  highStressDuration: number
  stressValuesArray: [number, number][] | null // [timestamp, stressLevel]
}

/** Body battery daily report from /wellness-service/wellness/bodyBattery/reports/daily */
export interface GarminBodyBatteryData {
  date: string
  charged: number
  drained: number
  startTimestampGMT: number | null
  endTimestampGMT: number | null
  startTimestampLocal: number | null
  endTimestampLocal: number | null
  bodyBatteryValuesArray: [number, number][] | null // [timestamp, value]
}

/** Daily respiration from /wellness-service/wellness/daily/respiration/{date} */
export interface GarminRespirationData {
  calendarDate: string
  avgWakingRespirationValue: number
  highestRespirationValue: number
  lowestRespirationValue: number
  latestRespirationValue: number
}

/** Daily SpO2 from /wellness-service/wellness/daily/spo2/{date} */
export interface GarminSpo2Data {
  calendarDate: string
  averageSpO2: number
  lowestSpO2: number
  latestSpO2: number
  latestSpO2ReadingTimeLocal: string | null
}

/**
 * HRV from /hrv-service/hrv/{date}. Garmin nests the day under `hrvSummary`;
 * the top-level fields are the shape older code assumed, still read as a fallback.
 */
export interface GarminHrvData {
  hrvSummary?: GarminHrvSummary | null
  hrvReadings?: unknown[] | null
  calendarDate?: string
  weeklyAvg?: number
  lastNightAvg?: number
  lastNight5MinHigh?: number
  status?: string
  startTimestampGMT?: number | string | null
  endTimestampGMT?: number | string | null
}

export interface GarminHrvSummary {
  calendarDate: string
  weeklyAvg?: number | null
  lastNightAvg?: number | null
  lastNight5MinHigh?: number | null
  status?: string | null
  createTimeStamp?: string | number | null
}

/** Activity detail from /activity-service/activity/{id}/details */
export interface GarminActivityDetailResponse {
  activityId: number
  metricDescriptors: Array<{
    metricsIndex: number
    key: string
    unit: { key: string }
  }>
  activityDetailMetrics: Array<{
    metrics: unknown[]
  }>
  geoPolylineDTO?: {
    polyline: Array<{
      lat: number
      lon: number
      altitude?: number | null
      timestampGMT?: number | null
    }>
  } | null
}

/**
 * Exercise sets from /activity-service/activity/{id}/exerciseSets, checked against real answers
 * (December 2026) except `weight`'s unit: only `null` or `0` has been seen, so grams is unconfirmed.
 */
export interface GarminExerciseSet {
  exercises?: Array<{ category?: string | null; name?: string | null; probability?: number | null }> | null
  duration?: number | null
  repetitionCount?: number | null
  weight?: number | null
  setType?: string | null
  startTime?: string | null
}

export interface GarminExerciseSetsResponse {
  activityId?: number
  exerciseSets?: GarminExerciseSet[] | null
}

/**
 * One training readiness entry from /metrics-service/metrics/trainingreadiness/{date}.
 * No real answer has been seen yet: other clients describe an array of these with
 * `score`, older code assumed one object with `overallScore`, so both are read.
 */
export interface GarminTrainingReadinessEntry {
  calendarDate?: string | null
  timestamp?: string | null
  score?: number | null
  overallScore?: number | null
  level?: string | null
}

export type GarminTrainingReadiness = GarminTrainingReadinessEntry | GarminTrainingReadinessEntry[]

/**
 * Daily intensity minutes from /wellness-service/wellness/daily/im/{date}, which sends
 * `moderateMinutes`/`vigorousMinutes`/`weekGoal`; the `*IntensityMinutes` names are the
 * daily summary's, which the Personal API path maps from.
 */
export interface GarminIntensityMinutes {
  calendarDate: string
  moderateMinutes?: number | null
  vigorousMinutes?: number | null
  weekGoal?: number | null
  moderateIntensityMinutes?: number | null
  vigorousIntensityMinutes?: number | null
  weeklyGoal?: number | null
}

/** Daily user summary from /usersummary-service/usersummary/daily/{displayName} */
export interface GarminDailySummary {
  calendarDate: string
  /** Garmin's start of the day as an ISO instant; the push's `startTimeInSeconds`. */
  startTimeGmt?: string
  /** Garmin Connect's start of the day in UTC, without a zone (`2024-01-01T23:00:00.0`). */
  wellnessStartTimeGmt?: string
  totalSteps: number
  totalDistanceMeters: number
  floorsAscended: number
  activeKilocalories: number
  totalKilocalories: number
  restingHeartRate: number
  minHeartRate: number
  maxHeartRate: number
  averageStressLevel: number
  maxStressLevel: number
  bodyBatteryHighestValue: number
  bodyBatteryLowestValue: number
  bodyBatteryMostRecentValue: number
  moderateIntensityMinutes: number
  vigorousIntensityMinutes: number
  measurableAwakeDuration: number
  measurableAsleepDuration: number
  averageSpo2: number
  lowestSpo2: number
}

export interface GarminLoginSuccess {
  success: true
  tokens: IGarminTokens
}

export interface GarminMfaRequired {
  mfa_required: true
}

export type LoginResult = GarminLoginSuccess | GarminMfaRequired

export interface GarminClientDeps {
  getOAuthToken: typeof getOAuthToken
  markOAuthTokenRefused: typeof markOAuthTokenRefused
  upsertOAuthToken: typeof upsertOAuthToken
}

const defaultDeps: GarminClientDeps = { getOAuthToken, markOAuthTokenRefused, upsertOAuthToken }

/**
 * Garmin turned the login session down: an axios 401, or the `ERROR: (401), …` message that
 * `@fiddur/garmin-connect` throws. A 403 is left out, since Garmin's is commonly a Cloudflare block.
 */
export const isGarminSessionAuthError = (error: unknown): boolean =>
  (error as { response?: { status?: unknown } } | null)?.response?.status === 401 ||
  (error instanceof Error && /\(401\)/.test(error.message))

/** Garmin answered 404: the library's `ERROR: (404), …` message or an axios-style status. */
export const isGarminNotFound = (error: unknown): boolean => errorStatus(error) === 404

/**
 * Pending MFA sessions, keyed by user.
 * Holds a live GarminConnect instance between login() and verifyMfa().
 * Entries are cleaned up on completion, timeout, or disconnect.
 */
const pendingMfaSessions = new Map<string, { gc: InstanceType<typeof GarminConnect>; createdAt: number }>()
const MFA_SESSION_TTL_MS = 5 * 60 * 1000

/** Base URL for Garmin Connect API — gc.get() needs full URLs, not relative paths. */
const GC_API = 'https://connectapi.garmin.com'

/** Requires no server-side credentials, unlike Oura which needs a client id/secret. */
export const garminClient = (deps: GarminClientDeps = defaultDeps) => {
  const displayNames = new Map<string, string>()

  const displayName = async (user: string, gc: InstanceType<typeof GarminConnect>): Promise<string> => {
    const cached = displayNames.get(user)
    if (cached) return cached
    const profile = await gc.getUserProfile()
    if (!profile?.displayName) throw new Error('Could not retrieve Garmin user profile')
    displayNames.set(user, profile.displayName)
    return profile.displayName
  }

  /**
   * Restore a GarminConnect instance from stored tokens for a user.
   * Throws if no tokens are stored.
   */
  const restoreSession = async (user: string): Promise<InstanceType<typeof GarminConnect>> => {
    const stored = await deps.getOAuthToken(user, 'garmin')
    if (!stored || !stored.access_token) {
      throw new Error('User has no Garmin session. Please connect Garmin first.')
    }

    const tokens: IGarminTokens = JSON.parse(stored.access_token)
    const gc = new GarminConnect({ username: '', password: '' })
    gc.loadToken(tokens.oauth1, tokens.oauth2)
    return gc
  }

  const saveSession = async (user: string, gc: InstanceType<typeof GarminConnect>): Promise<void> => {
    const tokens = gc.exportToken()
    await deps.upsertOAuthToken(user, {
      access_token: JSON.stringify(tokens),
      provider: 'garmin',
    })
  }

  const withSession = async <T>(
    user: string,
    run: (gc: InstanceType<typeof GarminConnect>) => Promise<T>,
  ) => {
    const gc = await restoreSession(user)
    let result: T
    try {
      result = await run(gc)
    } catch (error) {
      if (isGarminSessionAuthError(error)) {
        await deps.markOAuthTokenRefused(user, 'garmin').catch((markError: unknown) => {
          console.error('Failed to mark the Garmin session refused:', markError)
        })
      }
      throw error
    }
    await saveSession(user, gc)
    return result
  }

  /** Helper to format a Date as YYYY-MM-DD. */
  const fmt = (d: Date): string => d.toISOString().slice(0, 10)

  return {
    async disconnect(user: string): Promise<void> {
      displayNames.delete(user)
      // We just remove the OAuth token; there's no server-side session to revoke
      // since we're scraping rather than using an official OAuth flow.
      await deps.upsertOAuthToken(user, {
        access_token: '',
        provider: 'garmin',
      })
    },
    async getActivityDetail(user: string, activityId: number): Promise<GarminActivityDetailResponse> {
      return withSession(user, (gc) =>
        gc.get<GarminActivityDetailResponse>(
          `${GC_API}/activity-service/activity/${activityId}/details?maxChartSize=10000&maxPolylineSize=4000`,
        ),
      )
    },

    async getActivityExerciseSets(user: string, activityId: number): Promise<GarminExerciseSetsResponse> {
      return withSession(user, (gc) =>
        gc.get<GarminExerciseSetsResponse>(`${GC_API}/activity-service/activity/${activityId}/exerciseSets`),
      )
    },

    async getActivities(user: string, start: number, limit: number): Promise<unknown[]> {
      return withSession(user, (gc) => gc.getActivities(start, limit))
    },

    async getBodyBattery(user: string, startDate: Date, endDate: Date): Promise<GarminBodyBatteryData[]> {
      return withSession(user, (gc) =>
        gc.get<GarminBodyBatteryData[]>(
          `${GC_API}/wellness-service/wellness/bodyBattery/reports/daily?startDate=${fmt(startDate)}&endDate=${fmt(endDate)}`,
        ),
      )
    },

    async getDailySummary(user: string, date: Date): Promise<GarminDailySummary> {
      return withSession(user, async (gc) =>
        gc.get<GarminDailySummary>(
          `${GC_API}/usersummary-service/usersummary/daily/${await displayName(user, gc)}?calendarDate=${fmt(date)}`,
        ),
      )
    },

    async getHeartRate(user: string, date: Date): Promise<unknown> {
      return withSession(user, (gc) => gc.getHeartRate(date))
    },

    async getHrv(user: string, date: Date): Promise<GarminHrvData> {
      return withSession(user, (gc) => gc.get<GarminHrvData>(`${GC_API}/hrv-service/hrv/${fmt(date)}`))
    },

    async getIntensityMinutes(user: string, date: Date): Promise<GarminIntensityMinutes> {
      return withSession(user, (gc) =>
        gc.get<GarminIntensityMinutes>(`${GC_API}/wellness-service/wellness/daily/im/${fmt(date)}`),
      )
    },

    async getRespiration(user: string, date: Date): Promise<GarminRespirationData> {
      return withSession(user, (gc) =>
        gc.get<GarminRespirationData>(`${GC_API}/wellness-service/wellness/daily/respiration/${fmt(date)}`),
      )
    },

    async getSleep(user: string, date: Date): Promise<unknown> {
      // Call the endpoint directly (instead of gc.getSleepData) so we can pass
      // nonSleepBufferMinutes=60, which ensures daytime naps are included in
      // dailyNapDTOS, and so network/HTTP errors surface with their actual
      // message instead of being wrapped as "Invalid or empty sleep data".
      return withSession(user, (gc) =>
        gc.get<unknown>(
          `${GC_API}/sleep-service/sleep/dailySleepData?date=${fmt(date)}&nonSleepBufferMinutes=60`,
        ),
      )
    },

    async getSpo2(user: string, date: Date): Promise<GarminSpo2Data> {
      return withSession(user, (gc) =>
        gc.get<GarminSpo2Data>(`${GC_API}/wellness-service/wellness/daily/spo2/${fmt(date)}`),
      )
    },

    async getStress(user: string, date: Date): Promise<GarminStressData> {
      return withSession(user, (gc) =>
        gc.get<GarminStressData>(`${GC_API}/wellness-service/wellness/dailyStress/${fmt(date)}`),
      )
    },

    async getTrainingReadiness(user: string, date: Date): Promise<GarminTrainingReadiness> {
      return withSession(user, (gc) =>
        gc.get<GarminTrainingReadiness>(`${GC_API}/metrics-service/metrics/trainingreadiness/${fmt(date)}`),
      )
    },
    /**
     * Credentials are used only for this call and never stored.
     *
     * When MFA is required, the GarminConnect instance is kept alive in
     * `pendingMfaSessions` so that `verifyMfa()` can complete the flow.
     */
    async login(user: string, email: string, password: string): Promise<LoginResult> {
      pendingMfaSessions.delete(user)
      displayNames.delete(user)

      auditInfo(user, 'auth', 'Garmin login attempt')
      const gc = new GarminConnect({ password, username: email })

      let result
      try {
        result = await gc.login()
      } catch (error) {
        const sanitized = sanitizeGarminLoginError(error)
        auditError(user, 'auth', 'Garmin login failed', { error: sanitized.message })
        throw sanitized
      }

      auditInfo(user, 'auth', `Garmin login result: ${result.type}`)

      if (result.type === 'success') {
        const tokens = gc.exportToken()
        await saveSession(user, gc)
        return { success: true, tokens }
      }

      pendingMfaSessions.set(user, { gc, createdAt: Date.now() })

      // Schedule cleanup so we don't leak memory if verifyMfa() is never called
      setTimeout(() => {
        const entry = pendingMfaSessions.get(user)
        if (entry && entry.createdAt <= Date.now() - MFA_SESSION_TTL_MS) {
          pendingMfaSessions.delete(user)
        }
      }, MFA_SESSION_TTL_MS + 1000)

      return { mfa_required: true }
    },

    /**
     * Complete MFA verification after login() returned { mfa_required: true }.
     */
    async verifyMfa(user: string, mfaCode: string): Promise<GarminLoginSuccess> {
      auditInfo(user, 'auth', 'Garmin MFA verify')
      const entry = pendingMfaSessions.get(user)
      if (!entry) {
        auditError(user, 'auth', 'Garmin MFA: no pending session')
        throw new Error('No pending MFA session. Please start login again.')
      }

      if (Date.now() - entry.createdAt > MFA_SESSION_TTL_MS) {
        pendingMfaSessions.delete(user)
        auditError(user, 'auth', 'Garmin MFA: session expired')
        throw new Error('MFA session expired. Please start login again.')
      }

      const { gc } = entry

      await gc.verifyMfa(mfaCode)
      auditInfo(user, 'auth', 'Garmin MFA verification succeeded')
      pendingMfaSessions.delete(user)

      const tokens = gc.exportToken()
      await saveSession(user, gc)
      return { success: true, tokens }
    },
  }
}

export type GarminSessionClient = ReturnType<typeof garminClient>
