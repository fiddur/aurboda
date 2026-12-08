import type { GarminHistoryStatus } from '@aurboda/api-spec'

import type { OAuthToken, SyncState } from '../../db/types.ts'

export const GARMIN_BACKFILL_CONTROL = 'connection'
export const GARMIN_BACKFILL_VERSION = 1
export const GARMIN_HISTORICAL_PERMISSION = 'HISTORICAL_DATA_EXPORT'

export const garminBackfillTypes = [
  { permission: 'HEALTH_EXPORT', type: 'dailies' },
  { permission: 'HEALTH_EXPORT', type: 'epochs' },
  { permission: 'HEALTH_EXPORT', type: 'sleeps' },
  { permission: 'HEALTH_EXPORT', type: 'bodyComps' },
  { permission: 'HEALTH_EXPORT', type: 'stressDetails' },
  { permission: 'HEALTH_EXPORT', type: 'userMetrics' },
  { permission: 'HEALTH_EXPORT', type: 'pulseOx' },
  { permission: 'HEALTH_EXPORT', type: 'respiration' },
  { permission: 'HEALTH_EXPORT', type: 'healthSnapshot' },
  { permission: 'HEALTH_EXPORT', type: 'hrv' },
  { permission: 'HEALTH_EXPORT', type: 'bloodPressures' },
  { permission: 'HEALTH_EXPORT', type: 'skinTemp' },
  { permission: 'ACTIVITY_EXPORT', type: 'activities' },
  { permission: 'ACTIVITY_EXPORT', type: 'activityDetails' },
  { permission: 'ACTIVITY_EXPORT', type: 'moveiq' },
  { permission: 'MCT_EXPORT', type: 'mct' },
] as const

export type GarminBackfillType = (typeof garminBackfillTypes)[number]['type']

export type GarminHistoryOutcome = GarminHistoryStatus['status']

/** Why a type's walk ended before the five-year cap. */
export type GarminBackfillEndReason = 'refused' | 'unsupported' | 'gave up'

const END_REASONS: readonly GarminBackfillEndReason[] = ['refused', 'unsupported', 'gave up']

/** An ended type's `error_message`: the reason word first, then the HTTP status and Garmin's message. */
export const garminBackfillEndMessage = (
  reason: GarminBackfillEndReason,
  status: number | null,
  detail: string,
): string => `${reason}: ${status ?? 'no answer'}${detail ? ` ${detail}` : ''}`

export const isGarminBackfillFinished = (state: SyncState | undefined): boolean =>
  state?.history_version !== undefined && state.history_version >= GARMIN_BACKFILL_VERSION

/** The reason a finished type ended early, or null when it reached the cap (or is not finished). */
export const garminBackfillEndReason = (state: SyncState): GarminBackfillEndReason | null => {
  if (!isGarminBackfillFinished(state) || !state.error_message) return null
  const message = state.error_message
  return END_REASONS.find((reason) => message.startsWith(`${reason}:`)) ?? null
}

/** Whether the grant's permissions are known (non-empty) and lack historical data. */
export const garminHistoryNotShared = (token: OAuthToken | null): boolean => {
  const scopes = token?.scopes ?? []
  return scopes.length > 0 && !scopes.includes(GARMIN_HISTORICAL_PERMISSION)
}

/** The backfill types the grant permits; unknown (empty) permissions gate nothing. */
export const garminPermittedBackfillTypes = (token: OAuthToken | null): GarminBackfillType[] => {
  const scopes = token?.scopes ?? []
  return garminBackfillTypes
    .filter(({ permission }) => scopes.length === 0 || scopes.includes(permission))
    .map(({ type }) => type)
}

const recordedOutcomes = new Set<string>(['complete', 'partial', 'nothing_arrived'])

const oldestCursor = (states: SyncState[]): string | null => {
  const times = states.flatMap((state) => (state.history_cursor ? [state.history_cursor.getTime()] : []))
  return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null
}

/**
 * Where the history requests stand, from the grant and the `garmin_backfill` rows. A control row
 * that recorded `nothing_arrived` keeps that answer once every type has finished.
 */
export const garminHistoryOutcome = (token: OAuthToken | null, states: SyncState[]): GarminHistoryStatus => {
  const control = states.find((state) => state.data_type === GARMIN_BACKFILL_CONTROL)
  const typeRows = states.filter((state) => state.data_type !== GARMIN_BACKFILL_CONTROL)
  const requested_back_to = oldestCursor(typeRows)
  const result = (status: GarminHistoryOutcome): GarminHistoryStatus => ({ requested_back_to, status })

  if (!control) return result('not_started')
  if (garminHistoryNotShared(token)) return result('not_shared')
  const byType = new Map(typeRows.map((state) => [state.data_type, state]))
  if (garminPermittedBackfillTypes(token).some((type) => !isGarminBackfillFinished(byType.get(type)))) {
    return result('requesting')
  }
  if (control.error_message === 'nothing_arrived') return result('nothing_arrived')

  const counted = typeRows.filter(
    (state) => isGarminBackfillFinished(state) && garminBackfillEndReason(state) !== 'unsupported',
  )
  const anyAnswered = counted.some((state) => state.history_cursor !== undefined)
  if (!anyAnswered) return result('unavailable')
  if (counted.some((state) => garminBackfillEndReason(state) !== null)) return result('partial')
  return result('complete')
}

/** Whether the control row already holds an outcome that is not evaluated again. */
export const garminHistoryOutcomeSettled = (control: SyncState): boolean =>
  control.error_message !== undefined && recordedOutcomes.has(control.error_message)
