import type {
  ActivityConflictError,
  Activity as ApiActivity,
  UpdateActivityResponse,
} from '@aurboda/api-spec'

import { overdueStopTime, timerActivityData } from '@aurboda/api-spec'

import type { Activity } from '../db/types.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { getActivityById, getActivityTypeDefinition, getRunningActivities } from '../db/index.ts'
import {
  type AddActivityInput,
  type AddActivityResult,
  addActivity,
  isInProgress,
  updateActivity,
} from './mutations.ts'

export type StartActivityInput = Omit<
  AddActivityInput,
  'end_time' | 'external_id' | 'merge_span' | 'source' | 'start_time'
> & { start_time?: Date; timer_id?: string }

export interface StopActivityInput {
  end_time?: Date
  data?: Record<string, unknown>
}

export type StoppedActivity = NonNullable<UpdateActivityResponse['data']>

export type StopActivityResult =
  | { activity: StoppedActivity; success: true }
  | {
      error: string
      error_code?: Extract<ActivityConflictError['error_code'], 'not_running'>
      status: 400 | 404 | 409
      success: false
    }

/** The facts of the type's timer `timerId` for the activity's data, or null when the type has no such timer. */
const timerData = async (
  user: string,
  activityType: string,
  timerId: string,
): Promise<Record<string, unknown> | null> => {
  const definition = await getActivityTypeDefinition(user, activityType)
  const timer = definition?.timers.find((t) => t.id.toLowerCase() === timerId.toLowerCase())
  return timer ? { ...timerActivityData(timer) } : null
}

/**
 * Adds the activity running: no end, `data.in_progress` true, from `start_time` or now. With
 * `timer_id`, one of the type's timers, its facts (timer_id, planned_length_s, stops_at_length) are
 * written into the data.
 */
export const startActivity = async (
  user: string,
  { timer_id, ...input }: StartActivityInput,
  onMutated?: ActivityNotifier,
  now: Date = new Date(),
): Promise<AddActivityResult> => {
  const timer = timer_id ? await timerData(user, input.activity_type, timer_id) : {}
  if (!timer) {
    return { error: `Activity type "${input.activity_type}" has no timer ${timer_id}`, success: false }
  }
  return addActivity(
    user,
    { ...input, data: { ...input.data, ...timer, in_progress: true }, start_time: input.start_time ?? now },
    onMutated,
  )
}

const stoppedActivity = (activity: Activity): StoppedActivity => ({
  activity_type: activity.activity_type,
  end_time: activity.end_time?.toISOString(),
  id: activity.id!,
  start_time: activity.start_time.toISOString(),
  title: activity.title ?? undefined,
})

/**
 * Ends a running activity at `end_time` (now by default, never before its start) and clears
 * `in_progress`. Safe to retry: an activity already stopped is answered unchanged.
 */
export const stopActivity = async (
  user: string,
  id: string,
  input: StopActivityInput,
  onMutated?: ActivityNotifier,
  now: Date = new Date(),
): Promise<StopActivityResult> => {
  const activity = await getActivityById(user, id)
  if (!activity) return { error: 'Activity not found', status: 404, success: false }
  if (!isInProgress(activity.data)) {
    if (activity.end_time) return { activity: stoppedActivity(activity), success: true }
    return {
      error: 'The activity is a point in time, not a running timer',
      error_code: 'not_running',
      status: 409,
      success: false,
    }
  }

  const requested = input.end_time ?? now
  const endTime = requested < activity.start_time ? activity.start_time : requested
  const result = await updateActivity(
    user,
    id,
    { data: { ...input.data, in_progress: false }, end_time: endTime },
    onMutated,
  )
  if (!result.success) {
    const error = result.error ?? 'Failed to stop the activity'
    return { error, status: error === 'Activity not found' ? 404 : 400, success: false }
  }
  return {
    activity: {
      activity_type: result.activity_type!,
      end_time: result.end_time,
      id: result.id!,
      start_time: result.start_time!,
      title: result.title ?? undefined,
    },
    success: true,
  }
}

const serializeRunningActivity = (activity: Activity): ApiActivity => ({
  activity_type: activity.activity_type,
  data: activity.data,
  end_time: activity.end_time?.toISOString(),
  id: activity.id,
  source: activity.source,
  start_time: activity.start_time.toISOString(),
  title: activity.title ?? undefined,
})

/** The running activities, newest first, whatever their start. */
export const listRunningActivities = async (user: string): Promise<ApiActivity[]> =>
  (await getRunningActivities(user)).map(serializeRunningActivity)

/**
 * Stops each running activity started from a timer that stops at its length once that length has
 * passed, ending it at start + length: the safety net for a client that went away before it could.
 * Resolves to the ids stopped.
 */
export const stopOverdueTimers = async (
  user: string,
  onMutated?: ActivityNotifier,
  now: Date = new Date(),
): Promise<string[]> => {
  const overdue = (await getRunningActivities(user)).flatMap((activity) => {
    const end_time = activity.id ? overdueStopTime(activity.data, activity.start_time, now) : null
    return end_time ? [{ end_time, id: activity.id! }] : []
  })
  const stopped: string[] = []
  for (const { end_time, id } of overdue) {
    const result = await stopActivity(user, id, { end_time }, onMutated, now)
    if (result.success) stopped.push(id)
  }
  return stopped
}
