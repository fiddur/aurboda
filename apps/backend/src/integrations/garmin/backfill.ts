/**
 * History for Connect with Garmin (#1786). Garmin's backfill endpoints ask Garmin to push older
 * summaries through the ordinary push URL; the answer itself carries no data. One step per user
 * per scheduler tick walks every permitted type back from the connection, newest 30-day window
 * first, at most three requests a minute across all users, who take turns, and never asks for a
 * window twice.
 *
 * The request names and status codes come from secondary sources, not Garmin's reference, so
 * every answer that is not understood ends that type's walk rather than looping, and Garmin's
 * answers are written to the audit log.
 */

import type { AxiosInstance } from 'axios'

import { isAxiosError } from 'axios'

import type { OAuthToken, SyncState } from '../../db/types.ts'
import type { auditInfo, auditWarn } from '../../services/audit-log.ts'
import type { Notifier, RaiseNotificationInput } from '../../services/notifications.ts'

import {
  GARMIN_BACKFILL_CONTROL,
  GARMIN_BACKFILL_VERSION,
  type GarminBackfillEndReason,
  type GarminBackfillType,
  garminBackfillEndMessage,
  garminBackfillTypes,
  type GarminHistoryOutcome,
  garminHistoryOutcome,
  garminHistoryOutcomeSettled,
  isGarminBackfillFinished,
  garminPermittedBackfillTypes,
  garminHistoryNotShared,
} from './backfill-status.ts'
import { GarminOAuthNotConnectedError, GarminOAuthRefusedError, redactAll } from './oauth-client.ts'
import { GARMIN_BACKFILL_PROVIDER, GARMIN_OAUTH_PROVIDER, isGarminOAuthConnected } from './oauth-status.ts'

const BACKFILL_URL = 'https://apis.garmin.com/wellness-api/rest/backfill'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

export const GARMIN_BACKFILL_WINDOW_DAYS = 30
export const GARMIN_BACKFILL_REACH_DAYS = 5 * 365
export const GARMIN_BACKFILL_REQUESTS_PER_CALL = 3
const GARMIN_BACKFILL_REQUESTS_PER_MINUTE = 3
export const GARMIN_BACKFILL_RETRY_MS = HOUR_MS
const GARMIN_BACKFILL_MAX_RETRY_MS = 24 * HOUR_MS
export const GARMIN_BACKFILL_GIVE_UP_MS = 14 * DAY_MS
export const GARMIN_BACKFILL_SETTLE_MS = 24 * HOUR_MS
/** A record older than this before the connection shows that history arrived; a walk that Garmin ended sooner is not checked. */
const GARMIN_BACKFILL_ARRIVED_DAYS = 45
const DETAIL_MAX_LENGTH = 300
const LIMITER_WINDOW_MS = 60 * 1000
const PAUSE_BETWEEN_REQUESTS_MS = 1000
/** Three scheduler ticks: a user who finished, disconnected or was paused must not hold the line. */
const WAITING_FORGET_MS = 15 * 60 * 1000

const DATA_EXPORT_LINK = '/data-sources/import/garmin'

export interface GarminBackfillDeps {
  getOAuthToken: (user: string, provider: string) => Promise<OAuthToken | null>
  getAccessToken: (user: string) => Promise<string>
  getAllSyncStates: (user: string, provider: string) => Promise<SyncState[]>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  setSyncHistory: (
    user: string,
    provider: string,
    dataType: string,
    history: { version: number | null; cursor: Date | null },
  ) => Promise<void>
  getEarliestRawRecordTime: (user: string, source: string) => Promise<Date | null>
  raiseBestEffort: Notifier['raiseBestEffort']
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  http: Pick<AxiosInstance, 'get'>
  now: () => Date
  wait: (ms: number) => Promise<void>
}

type Answer = { status: number | null; detail: string; retryAfterSeconds: number | null }

interface Candidate {
  type: GarminBackfillType
  order: number
  state: SyncState | undefined
  start: Date
  end: Date
  reachesFloor: boolean
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const isoDate = (date: Date): string => date.toISOString().slice(0, 10)

const errorBodyText = (data: unknown): string => {
  if (typeof data === 'string') return data.trim()
  if (typeof data !== 'object' || data === null) return ''
  const fields = data as { errorMessage?: unknown; error?: unknown; error_description?: unknown }
  return [fields.errorMessage, fields.error, fields.error_description]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(': ')
}

/**
 * A short text from Garmin's error body (`{ errorMessage }`, `{ error, error_description }` or text), the
 * secrets redacted before it is cut, so no part of one survives the cut.
 */
export const garminErrorDetail = (data: unknown, secrets: string[] = []): string =>
  redactAll(errorBodyText(data), secrets).slice(0, DETAIL_MAX_LENGTH)

const retryAfterSeconds = (headers: unknown): number | null => {
  if (typeof headers !== 'object' || headers === null) return null
  const value = (headers as Record<string, unknown>)['retry-after']
  const seconds = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null
}

export const garminBackfillUrl = (type: string, start: Date, end: Date): string => {
  const url = new URL(`${BACKFILL_URL}/${type}`)
  url.searchParams.append('summaryStartTimeInSeconds', String(Math.floor(start.getTime() / 1000)))
  url.searchParams.append('summaryEndTimeInSeconds', String(Math.floor(end.getTime() / 1000)))
  return url.toString()
}

const historyNotification = (
  outcome: Exclude<GarminHistoryOutcome, 'not_started' | 'requesting' | 'complete'>,
  anchor: Date,
  requestedBackTo: string | null,
  earliest: Date | null,
): RaiseNotificationInput => {
  const base = {
    data: { outcome, requested_back_to: requestedBackTo },
    dedupe_key: `garmin_history:${anchor.toISOString()}:${outcome}`,
    type: 'garmin_history' as const,
  }
  switch (outcome) {
    case 'not_shared':
      return {
        ...base,
        body: 'Sharing historical data was off when you connected. To get your earlier data, disconnect and connect with Garmin again with that option on, or import your Garmin data export.',
        link: '/data-sources/garmin',
        title: 'Garmin is not sharing your history',
      }
    case 'unavailable':
      return {
        ...base,
        body: 'Garmin refused the request for data from before you connected. Import your Garmin data export to get it in.',
        link: DATA_EXPORT_LINK,
        title: 'Garmin did not send your history',
      }
    case 'partial':
      return {
        ...base,
        body: `Garmin accepted requests back to ${requestedBackTo?.slice(0, 10) ?? 'an earlier date'}, and not for every kind of data. Import your Garmin data export for the rest.`,
        link: DATA_EXPORT_LINK,
        title: 'Garmin sent only part of your history',
      }
    case 'nothing_arrived':
      return {
        ...base,
        body: `Garmin accepted the requests, but nothing from before ${earliest ? isoDate(earliest) : 'you connected'} has arrived. If you have older Garmin data, import your Garmin data export.`,
        link: DATA_EXPORT_LINK,
        title: 'No Garmin history has arrived',
      }
  }
}

export const garminBackfill = (deps: GarminBackfillDeps) => {
  let requestTimes: number[] = []
  let pausedUntil: Date | null = null
  /**
   * Users that had a window to ask for but did not get to send, in arrival order, with when each
   * was last seen. One who cannot send (no window left, no usable token) leaves at once.
   */
  const waiting = new Map<string, number>()

  /** Keeps a waiting user's place: `Map.set` on a present key does not move it. */
  const queue = (user: string, now: Date): void => {
    waiting.set(user, now.getTime())
  }

  const mustWaitTurn = (user: string, now: Date): boolean => {
    for (const [other, seen] of waiting) {
      if (now.getTime() - seen > WAITING_FORGET_MS) waiting.delete(other)
    }
    const first = waiting.keys().next().value
    if (first === undefined || first === user) return false
    queue(user, now)
    return true
  }

  const limiterHasRoom = (now: Date): boolean => {
    requestTimes = requestTimes.filter((time) => now.getTime() - time < LIMITER_WINDOW_MS)
    return requestTimes.length < GARMIN_BACKFILL_REQUESTS_PER_MINUTE
  }

  const isPaused = (now: Date): boolean => pausedUntil !== null && pausedUntil.getTime() > now.getTime()

  const request = async (url: string, accessToken: string): Promise<Answer> => {
    try {
      const response = await deps.http.get<unknown>(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      return { detail: '', retryAfterSeconds: null, status: response.status }
    } catch (error) {
      if (isAxiosError(error) && error.response) {
        return {
          detail: garminErrorDetail(error.response.data, [accessToken]),
          retryAfterSeconds: retryAfterSeconds(error.response.headers),
          status: error.response.status,
        }
      }
      const reason = isAxiosError(error) ? (error.code ?? 'no answer') : errorText(error)
      return {
        detail: redactAll(reason, [accessToken]).slice(0, DETAIL_MAX_LENGTH),
        retryAfterSeconds: null,
        status: null,
      }
    }
  }

  const candidatesFor = (token: OAuthToken, states: SyncState[], anchor: Date, now: Date): Candidate[] => {
    const floor = new Date(anchor.getTime() - GARMIN_BACKFILL_REACH_DAYS * DAY_MS)
    const byType = new Map(states.map((state) => [state.data_type, state]))
    const permitted = new Set<string>(garminPermittedBackfillTypes(token))
    return garminBackfillTypes
      .flatMap(({ type }, order): Candidate[] => {
        if (!permitted.has(type)) return []
        const state = byType.get(type)
        if (isGarminBackfillFinished(state)) return []
        if (state?.retry_after && state.retry_after.getTime() > now.getTime()) return []
        const end = state?.history_cursor ?? anchor
        const windowStart = end.getTime() - GARMIN_BACKFILL_WINDOW_DAYS * DAY_MS
        const start = new Date(Math.max(windowStart, floor.getTime()))
        return [{ end, order, reachesFloor: start.getTime() <= floor.getTime(), start, state, type }]
      })
      .sort((a, b) => b.end.getTime() - a.end.getTime() || a.order - b.order)
  }

  const finish = async (
    user: string,
    candidate: Candidate,
    reason: GarminBackfillEndReason,
    answer: Answer,
  ): Promise<void> => {
    const message = garminBackfillEndMessage(reason, answer.status, answer.detail)
    await deps.upsertSyncState(user, {
      data_type: candidate.type,
      error_message: message,
      provider: GARMIN_BACKFILL_PROVIDER,
      status: 'error',
    })
    await deps.setSyncHistory(user, GARMIN_BACKFILL_PROVIDER, candidate.type, {
      cursor: candidate.state?.history_cursor ?? null,
      version: GARMIN_BACKFILL_VERSION,
    })
    await deps.auditWarn(user, 'sync', `Garmin history: stopped asking for ${candidate.type}`, {
      detail: answer.detail,
      reason,
      status: answer.status,
    })
  }

  const answered = async (user: string, candidate: Candidate, status: number, now: Date): Promise<void> => {
    await deps.upsertSyncState(user, {
      data_type: candidate.type,
      last_sync_time: now,
      provider: GARMIN_BACKFILL_PROVIDER,
      status: 'idle',
    })
    await deps.setSyncHistory(user, GARMIN_BACKFILL_PROVIDER, candidate.type, {
      cursor: candidate.start,
      version: candidate.reachesFloor ? GARMIN_BACKFILL_VERSION : null,
    })
    if (status === 409) {
      await deps.auditInfo(user, 'sync', `Garmin history: ${candidate.type} was already requested`, {
        from: candidate.start.toISOString(),
        to: candidate.end.toISOString(),
      })
    }
    if (candidate.reachesFloor) {
      await deps.auditInfo(user, 'sync', `Garmin history: asked for all of ${candidate.type}`, {
        back_to: candidate.start.toISOString(),
      })
    }
  }

  /** A failure that may pass: pause the type an hour, or end it once Garmin has not answered for two weeks. */
  const pauseOrGiveUp = async (
    user: string,
    candidate: Candidate,
    anchor: Date,
    answer: Answer,
    now: Date,
  ): Promise<void> => {
    const lastAnswer = candidate.state?.last_sync_time ?? anchor
    if (now.getTime() - lastAnswer.getTime() > GARMIN_BACKFILL_GIVE_UP_MS) {
      await finish(user, candidate, 'gave up', answer)
      return
    }
    await deps.upsertSyncState(user, {
      data_type: candidate.type,
      error_message: `${answer.status ?? 'no answer'}${answer.detail ? ` ${answer.detail}` : ''}`,
      provider: GARMIN_BACKFILL_PROVIDER,
      retry_after: new Date(now.getTime() + GARMIN_BACKFILL_RETRY_MS),
      status: 'error',
    })
    await deps.auditWarn(
      user,
      'sync',
      `Garmin history: could not ask for ${candidate.type}; trying again later`,
      {
        detail: answer.detail,
        status: answer.status,
      },
    )
  }

  const slowDown = async (user: string, candidate: Candidate, answer: Answer, now: Date): Promise<void> => {
    const askedMs = (answer.retryAfterSeconds ?? 0) * 1000
    const waitMs = Math.min(Math.max(GARMIN_BACKFILL_RETRY_MS, askedMs), GARMIN_BACKFILL_MAX_RETRY_MS)
    const until = new Date(now.getTime() + waitMs)
    pausedUntil = until
    await deps.upsertSyncState(user, {
      data_type: candidate.type,
      error_message: `429${answer.detail ? ` ${answer.detail}` : ''}`,
      provider: GARMIN_BACKFILL_PROVIDER,
      retry_after: until,
      status: 'error',
    })
    await deps.auditWarn(user, 'sync', 'Garmin history: Garmin asked to slow down', {
      detail: answer.detail,
      until: until.toISOString(),
    })
  }

  /** Stores what Garmin answered for the window. Resolves to whether the call may go on to the next type. */
  const handleAnswer = async (
    user: string,
    candidate: Candidate,
    anchor: Date,
    answer: Answer,
  ): Promise<boolean> => {
    const now = deps.now()
    const { status } = answer
    if (status !== null && ((status >= 200 && status < 300) || status === 409)) {
      await answered(user, candidate, status, now)
      return true
    }
    if (status === 404) {
      await finish(user, candidate, 'unsupported', answer)
      return true
    }
    if (status === 429) {
      await slowDown(user, candidate, answer, now)
      return false
    }
    if (status === null || status === 401 || status >= 500) {
      await pauseOrGiveUp(user, candidate, anchor, answer, now)
      return false
    }
    await finish(user, candidate, 'refused', answer)
    return true
  }

  /** The access token, or what to do instead: `gone` stops the walk, `paused` ends this call. */
  const accessTokenFor = async (
    user: string,
    candidate: Candidate,
    anchor: Date,
  ): Promise<string | 'gone' | 'paused'> => {
    try {
      return await deps.getAccessToken(user)
    } catch (error) {
      if (error instanceof GarminOAuthNotConnectedError || error instanceof GarminOAuthRefusedError) {
        return 'gone'
      }
      const detail = errorText(error).slice(0, DETAIL_MAX_LENGTH)
      await pauseOrGiveUp(
        user,
        candidate,
        anchor,
        { detail, retryAfterSeconds: null, status: null },
        deps.now(),
      )
      return 'paused'
    }
  }

  /** Resolves to false when the grant turned out gone, so the walk stops. */
  const requestWindows = async (
    user: string,
    token: OAuthToken,
    states: SyncState[],
    anchor: Date,
  ): Promise<boolean> => {
    const candidates = candidatesFor(token, states, anchor, deps.now()).slice(
      0,
      GARMIN_BACKFILL_REQUESTS_PER_CALL,
    )
    if (candidates.length === 0) {
      waiting.delete(user)
      return true
    }
    if (mustWaitTurn(user, deps.now())) return true
    let sent = 0
    for (const candidate of candidates) {
      if (isPaused(deps.now()) || !limiterHasRoom(deps.now())) {
        if (sent === 0) queue(user, deps.now())
        return true
      }
      const accessToken = await accessTokenFor(user, candidate, anchor)
      if (accessToken === 'gone' || accessToken === 'paused') {
        waiting.delete(user)
        return accessToken === 'paused'
      }
      if (sent > 0) await deps.wait(PAUSE_BETWEEN_REQUESTS_MS)
      else waiting.delete(user)
      requestTimes.push(deps.now().getTime())
      sent += 1
      const url = garminBackfillUrl(candidate.type, candidate.start, candidate.end)
      const goOn = await handleAnswer(user, candidate, anchor, await request(url, accessToken))
      if (!goOn) return true
    }
    return true
  }

  const notify = async (user: string, token: OAuthToken, control: SyncState, anchor: Date): Promise<void> => {
    const states = await deps.getAllSyncStates(user, GARMIN_BACKFILL_PROVIDER)
    const outcome = garminHistoryOutcome(token, states)
    if (outcome.status === 'not_started' || outcome.status === 'requesting') return
    const recorded = control.error_message ?? undefined
    if (recorded === outcome.status) return

    let notified: GarminHistoryOutcome = outcome.status
    let earliest: Date | null = null
    if (outcome.status === 'complete' || outcome.status === 'partial') {
      if (garminHistoryOutcomeSettled(control)) return
      const answeredAt = states.flatMap((state) =>
        state.data_type !== GARMIN_BACKFILL_CONTROL && state.last_sync_time
          ? [state.last_sync_time.getTime()]
          : [],
      )
      const newest = answeredAt.length > 0 ? Math.max(...answeredAt) : anchor.getTime()
      if (deps.now().getTime() - newest < GARMIN_BACKFILL_SETTLE_MS) return
      const arrivedBefore = anchor.getTime() - GARMIN_BACKFILL_ARRIVED_DAYS * DAY_MS
      const askedBeyond =
        outcome.requested_back_to !== null && Date.parse(outcome.requested_back_to) < arrivedBefore
      if (askedBeyond) {
        earliest = await deps.getEarliestRawRecordTime(user, 'garmin')
        if (earliest === null || earliest.getTime() > arrivedBefore) notified = 'nothing_arrived'
      }
    }

    await deps.upsertSyncState(user, {
      data_type: GARMIN_BACKFILL_CONTROL,
      error_message: notified,
      provider: GARMIN_BACKFILL_PROVIDER,
      status: 'idle',
    })
    await deps.auditInfo(user, 'sync', 'Garmin history: requests settled', {
      outcome: notified,
      requested_back_to: outcome.requested_back_to,
    })
    if (notified === 'complete') return
    await deps.raiseBestEffort(
      user,
      historyNotification(notified, anchor, outcome.requested_back_to, earliest),
    )
  }

  const run = async (user: string): Promise<void> => {
    const token = await deps.getOAuthToken(user, GARMIN_OAUTH_PROVIDER)
    if (!isGarminOAuthConnected(token) || token.refused_at !== undefined) return

    const states = await deps.getAllSyncStates(user, GARMIN_BACKFILL_PROVIDER)
    let control = states.find((state) => state.data_type === GARMIN_BACKFILL_CONTROL)
    if (!control) {
      const now = deps.now()
      control = {
        data_type: GARMIN_BACKFILL_CONTROL,
        provider: GARMIN_BACKFILL_PROVIDER,
        status: 'idle',
        sync_start_date: now,
      }
      await deps.upsertSyncState(user, control)
      // `sync_start_date` is a DATE and would read back as midnight; the anchor keeps its time here.
      await deps.setSyncHistory(user, GARMIN_BACKFILL_PROVIDER, GARMIN_BACKFILL_CONTROL, {
        cursor: now,
        version: null,
      })
      control = { ...control, history_cursor: now }
      if (!garminHistoryNotShared(token)) {
        await deps.auditInfo(
          user,
          'sync',
          'Garmin history: asking Garmin for the data from before the connection',
          {
            from: now.toISOString(),
          },
        )
      }
    }
    const anchor = control.history_cursor ?? control.sync_start_date ?? deps.now()

    if (!garminHistoryNotShared(token)) {
      const stillConnected = await requestWindows(user, token, states, anchor)
      if (!stillConnected) return
    }
    await notify(user, token, control, anchor)
  }

  return {
    /** One step of the user's history walk. Never throws. */
    async step(user: string): Promise<void> {
      try {
        await run(user)
      } catch (error) {
        await deps
          .auditWarn(user, 'sync', 'Garmin history: the step failed', { error: errorText(error) })
          .catch(() => {})
      }
    },
  }
}

export type GarminBackfill = ReturnType<typeof garminBackfill>
