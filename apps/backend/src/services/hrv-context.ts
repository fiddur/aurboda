/**
 * HRV (RMSSD) is fundamentally different depending on when it's measured:
 * - Sleep HRV (Oura): ~35-50 avg - the standard recovery/readiness indicator
 * - Daytime HRV: ~15-30 avg - reflects sympathetic activity, movement, stress
 *
 * This service filters HRV samples by context:
 * - hrv_sleep: HRV during detected sleep windows
 * - hrv_activity: HRV during exercise/activity sessions
 * - hrv_awake: Everything else (resting but awake)
 */

import type { MetricType } from '../schema.ts'

import { type Activity, getSleepSessions, getTimeSeries, type TimeSeriesPoint } from '../db/index.ts'
import { getWorkoutActivities } from './workout-activities.ts'

export type HrvContext = 'sleep' | 'activity' | 'awake'

interface TimeWindow {
  start: Date
  end: Date
}

/** Whether a time is in any of `windows`, by binary search: years of samples meet thousands of windows. */
const windowTest = (windows: TimeWindow[]): ((time: Date) => boolean) => {
  const merged: { end: number; start: number }[] = []
  for (const window of windows.toSorted((a, b) => a.start.getTime() - b.start.getTime())) {
    const [start, end] = [window.start.getTime(), window.end.getTime()]
    const last = merged.at(-1)
    if (last && start <= last.end) last.end = Math.max(last.end, end)
    else merged.push({ end, start })
  }
  return (time) => {
    const t = time.getTime()
    let [low, high] = [0, merged.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (merged[middle].start <= t) low = middle + 1
      else high = middle
    }
    return low > 0 && t <= merged[low - 1].end
  }
}

const activitiesToWindows = (activities: Activity[]): TimeWindow[] =>
  activities
    .filter((a) => a.end_time !== undefined)
    .map((a) => ({
      end: a.end_time!,
      start: a.start_time,
    }))

export const classifyHrvByContext = (
  hrvData: [Date, number][],
  sleepWindows: TimeWindow[],
  activityWindows: TimeWindow[],
): Record<HrvContext, [Date, number][]> => {
  const result: Record<HrvContext, [Date, number][]> = {
    activity: [],
    awake: [],
    sleep: [],
  }

  const isSleep = windowTest(sleepWindows)
  const isActivity = windowTest(activityWindows)
  for (const [time, value] of hrvData) {
    if (isSleep(time)) {
      result.sleep.push([time, value])
    } else if (isActivity(time)) {
      result.activity.push([time, value])
    } else {
      result.awake.push([time, value])
    }
  }

  return result
}

export const getHrvContextWindows = async (
  user: string,
  start: Date,
  end: Date,
): Promise<{ sleepWindows: TimeWindow[]; activityWindows: TimeWindow[] }> => {
  const [sleepSessions, exerciseActivities] = await Promise.all([
    getSleepSessions(user, start, end),
    getWorkoutActivities(user, start, end),
  ])

  return {
    activityWindows: activitiesToWindows(exerciseActivities),
    sleepWindows: activitiesToWindows(sleepSessions),
  }
}

export const getContextualHrv = async (
  user: string,
  context: HrvContext,
  start: Date,
  end: Date,
): Promise<[Date, number][]> => {
  const [hrvData, { sleepWindows, activityWindows }] = await Promise.all([
    getTimeSeries(user, 'hrv_rmssd', start, end),
    getHrvContextWindows(user, start, end),
  ])

  const classified = classifyHrvByContext(hrvData, sleepWindows, activityWindows)
  return classified[context]
}

export const contextualHrvMetricToContext: Record<string, HrvContext> = {
  hrv_activity: 'activity',
  hrv_awake: 'awake',
  hrv_sleep: 'sleep',
}

export const getHrvContextForMetric = (metric: MetricType): HrvContext | null =>
  contextualHrvMetricToContext[metric] ?? null

/**
 * Note: Contextual HRV is computed, not stored - this is for consistency.
 */
export const hrvDataToTimeSeriesPoints = (
  data: [Date, number][],
  metric: MetricType,
): Omit<TimeSeriesPoint, 'source'>[] =>
  data.map(([time, value]) => ({
    metric,
    time,
    value,
  }))
