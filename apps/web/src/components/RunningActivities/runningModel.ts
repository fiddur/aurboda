import { format, isSameDay } from 'date-fns'

import { STRENGTH_TYPE, sessionUrl } from '../../pages/Strength/constants'
import { formatClock } from '../../pages/Strength/restTimer'

export const RUNNING_QUERY_KEY = ['running-activities'] as const

/** A discard of a run longer than this asks first. */
export const DISCARD_CONFIRM_MS = 30 * 60 * 1000

interface RunningLike {
  activity_type: string
  data?: Record<string, unknown>
  end_time?: Date
  id?: string
}

/** The server's running marker: `data.in_progress` true and no end yet. */
export const isRunningActivity = (activity: Pick<RunningLike, 'data' | 'end_time'>): boolean =>
  activity.data?.in_progress === true && !activity.end_time

/**
 * Where a running activity's metric window ends: now, floored to the minute so the page's
 * queries change key once a minute rather than on every render, and never before `start`.
 */
export const runningWindowEnd = (start: Date, now: number): Date =>
  new Date(Math.max(start.getTime(), Math.floor(now / 60_000) * 60_000))

/** `H:MM:SS`, or `M:SS` under an hour, since `start`. */
export const elapsedLabel = (start: Date, now: number): string => formatClock((now - start.getTime()) / 1000)

/** `since HH:mm`, with the day when it started on another one. */
export const sinceLabel = (start: Date, now: Date): string =>
  isSameDay(start, now) ? `since ${format(start, 'HH:mm')}` : `since ${format(start, 'EEE d MMM HH:mm')}`

export type RunningAction = { href: string; kind: 'continue' } | { kind: 'stop' }

/** A strength session is finished on its live page; any other timer is stopped or discarded in place. */
export const runningAction = (activity: Pick<RunningLike, 'activity_type' | 'id'>): RunningAction =>
  activity.activity_type === STRENGTH_TYPE && activity.id
    ? { href: sessionUrl(activity.id), kind: 'continue' }
    : { kind: 'stop' }

export const discardNeedsConfirm = (start: Date, now: number): boolean =>
  now - start.getTime() > DISCARD_CONFIRM_MS

/**
 * Where the page's timer run stands against the running list: `own` while its start is on the way (its own
 * row), `listed` once the list has it, and `gone` when its started activity has left the list after being in it
 * (`seen`): stopped or discarded elsewhere, so the run is released.
 */
export const runListState = (
  run: { activity_id: string; started: boolean } | null,
  listedIds: (string | undefined)[],
  seen: boolean,
): 'gone' | 'listed' | 'none' | 'own' => {
  if (!run) return 'none'
  if (listedIds.includes(run.activity_id)) return 'listed'
  return run.started && seen ? 'gone' : 'own'
}
