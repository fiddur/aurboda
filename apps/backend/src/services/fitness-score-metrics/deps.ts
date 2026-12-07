import type { FitnessScoreMetricDeps } from './refresh.ts'

import {
  expandActivityTypes,
  getDerivedMetricStamp,
  getMetricChangeAggregates,
  getScorecard,
  getStrengthScoreInputAggregates,
  getUserSettings,
  reconcileTimeSeries,
  setDerivedMetricStamp,
} from '../../db/index.ts'
import { loadExerciseCatalog } from '../exercise-catalog.ts'
import { defaultScorecardLoadDeps } from '../scorecard/index.ts'
import { loadScorecardInputs } from '../scorecard/load.ts'
import { getUserTimezone } from '../settings.ts'

export const defaultFitnessScoreMetricDeps = (): FitnessScoreMetricDeps => {
  const loadDeps = defaultScorecardLoadDeps()
  return {
    catalogVersion: () => loadExerciseCatalog().version,
    expandActivityTypes,
    getDerivedMetricStamp,
    getMetricChangeAggregates,
    getScorecard,
    getStrengthScoreInputAggregates,
    getUserSettings,
    getUserTimezone,
    load: (user, areas, at, now) => loadScorecardInputs(user, areas, at, now, loadDeps),
    reconcileTimeSeries,
    setDerivedMetricStamp,
  }
}
