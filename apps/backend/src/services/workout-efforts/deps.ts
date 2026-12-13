import type { WorkoutEffortsDeps } from './refresh.ts'

import {
  adoptCatalogMetric,
  getCustomMetricDefinitions,
  getDensestSourceBucketedAvgForWindows,
  getActivityTypeDefinitions,
  getDerivedMetricStamp,
  mutateDerivedMetricStamp,
  reconcileTimeSeries,
} from '../../db/index.ts'
import { getSettings, hrZonesFromSettings } from '../settings.ts'
import { getEarliestWorkoutStart, getWorkoutActivities } from '../workout-activities.ts'
import { enduranceWorkoutTypeNames } from '../workout-types.ts'
import { BIN_INTERVAL } from './efforts.ts'

export const defaultWorkoutEffortsDeps = (): WorkoutEffortsDeps => ({
  adoptCatalogMetric: (user, definition) => adoptCatalogMetric(user, definition),
  getCustomMetricDefinitions,
  getDerivedMetricStamp,
  getEarliestWorkoutStart: (user) => getEarliestWorkoutStart(user),
  getHeartRateBins: (user, windows) =>
    getDensestSourceBucketedAvgForWindows(user, 'heart_rate', windows, BIN_INTERVAL),
  getHrZones: async (user) => hrZonesFromSettings(await getSettings(user)).zones,
  getWorkoutActivities: async (user, start, end) => {
    const definitions = await getActivityTypeDefinitions(user)
    const endurance = new Set(enduranceWorkoutTypeNames(definitions))
    return (await getWorkoutActivities(user, start, end, definitions)).map((a) => ({
      end_time: a.end_time,
      endurance: endurance.has(a.activity_type),
      start_time: a.start_time,
    }))
  },
  mutateDerivedMetricStamp,
  reconcileTimeSeries,
})
