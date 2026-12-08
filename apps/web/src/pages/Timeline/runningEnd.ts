import type { Activity } from '../../state/api'

import { isRunningActivity } from '../../components/RunningActivities/runningModel'

/** A running activity ends, for drawing, now (never before its start); any other is returned as it is. */
export const withRunningEnd = (activity: Activity, now: number): Activity =>
  isRunningActivity(activity)
    ? { ...activity, end_time: new Date(Math.max(now, activity.start_time.getTime())), running: true }
    : activity
