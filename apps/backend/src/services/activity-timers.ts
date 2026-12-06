import type {
  ActivityConflictError,
  Activity as ApiActivity,
  UpdateActivityResponse,
} from '@aurboda/api-spec'

import type { Activity } from '../db/types.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { getActivityById, getRunningActivities } from '../db/index.ts'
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
> & { start_time?: Date }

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

/** Adds the activity running: no end, `data.in_progress` true, from `start_time` or now. */
export const startActivity = (
  user: string,
  input: StartActivityInput,
  onMutated?: ActivityNotifier,
  now: Date = new Date(),
): Promise<AddActivityResult> =>
  addActivity(
    user,
    { ...input, data: { ...input.data, in_progress: true }, start_time: input.start_time ?? now },
    onMutated,
  )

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
