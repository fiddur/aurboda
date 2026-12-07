import type { FfmiMetricsDeps } from './refresh.ts'

import {
  getDerivedMetricStamp,
  getFfmiInputAggregates,
  getTimeSeries,
  getTimeSeriesWithSource,
  getUserSettings,
  reconcileTimeSeries,
  setDerivedMetricStamp,
} from '../../db/index.ts'
import { getUserTimezone } from '../settings.ts'

export const defaultFfmiMetricsDeps = (): FfmiMetricsDeps => ({
  getDerivedMetricStamp,
  getInputAggregates: getFfmiInputAggregates,
  getTimeSeries,
  getTimeSeriesWithSource,
  getUserSettings,
  getUserTimezone,
  reconcileTimeSeries,
  setDerivedMetricStamp,
})
