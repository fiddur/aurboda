import type { WorkoutEffortsDeps } from './refresh.ts'

import {
  adoptCatalogMetric,
  getCustomMetricDefinitions,
  getDensestSourceBucketedAvgForWindows,
  getDerivedMetricStamp,
  mutateDerivedMetricStamp,
  reconcileTimeSeries,
} from '../../db/index.ts'
import { getSettings, hrZonesFromSettings } from '../settings.ts'
import { getEarliestWorkoutStart, getWorkoutActivities } from '../workout-activities.ts'
import { BIN_INTERVAL } from './efforts.ts'

export const defaultWorkoutEffortsDeps = (): WorkoutEffortsDeps => ({
  adoptCatalogMetric: (user, definition) => adoptCatalogMetric(user, definition),
  getCustomMetricDefinitions,
  getDerivedMetricStamp,
  getEarliestWorkoutStart: (user) => getEarliestWorkoutStart(user),
  getHeartRateBins: (user, windows) =>
    getDensestSourceBucketedAvgForWindows(user, 'heart_rate', windows, BIN_INTERVAL),
  getHrZones: async (user) => hrZonesFromSettings(await getSettings(user)).zones,
  getWorkoutActivities: (user, start, end) => getWorkoutActivities(user, start, end),
  mutateDerivedMetricStamp,
  reconcileTimeSeries,
})
