import { ffmiMetrics } from '@aurboda/api-spec'

import type { FfmiInputAggregates, TimeSeriesPoint, UserSettings } from '../../db/index.ts'

import { ffmiPoints, type SourcedSample } from './series.ts'
import { ffmiStamp } from './stamp.ts'

export const FFMI_STATE_NAME = 'ffmi'

export interface FfmiMetricsDeps {
  getDerivedMetricStamp: (user: string, name: string) => Promise<string | null>
  getInputAggregates: (user: string) => Promise<FfmiInputAggregates>
  getTimeSeries: (user: string, metric: string, start: Date, end: Date) => Promise<[Date, number][]>
  getTimeSeriesWithSource: (user: string, metric: string, start: Date, end: Date) => Promise<SourcedSample[]>
  getUserSettings: (user: string) => Promise<Pick<UserSettings, 'ffmi_ignored_sources'> | null>
  getUserTimezone: (user: string) => Promise<string>
  reconcileTimeSeries: (
    user: string,
    source: string,
    metrics: readonly string[],
    points: TimeSeriesPoint[],
  ) => Promise<{ removed: number; written: number }>
  setDerivedMetricStamp: (user: string, name: string, stamp: string) => Promise<void>
}

export type FfmiRefreshResult = { skipped: true } | { removed: number; skipped: false; written: number }

/**
 * Brings the user's stored fat-free mass index metrics up to date, unless none of their inputs or the ignored sources
 * changed since the last run. The stamp is read before the calculation, so a change landing meanwhile makes the next run differ and redo it.
 */
export const refreshFfmiMetrics = async (
  user: string,
  deps: FfmiMetricsDeps,
  now: Date = new Date(),
): Promise<FfmiRefreshResult> => {
  const [aggregates, settings, timezone, stored] = await Promise.all([
    deps.getInputAggregates(user),
    deps.getUserSettings(user),
    deps.getUserTimezone(user),
    deps.getDerivedMetricStamp(user, FFMI_STATE_NAME),
  ])
  const ignored = settings?.ffmi_ignored_sources ?? []
  const stamp = ffmiStamp({ aggregates, ignored_sources: ignored, timezone })
  if (stamp === stored) return { skipped: true }

  const start = new Date(0)
  const [body_fat, height, lean_body_mass, weight] = await Promise.all([
    deps.getTimeSeriesWithSource(user, 'body_fat', start, now),
    deps.getTimeSeries(user, 'height', start, now),
    deps.getTimeSeriesWithSource(user, 'lean_body_mass', start, now),
    deps.getTimeSeries(user, 'weight', start, now),
  ])
  const points = ffmiPoints({ body_fat, height, lean_body_mass, weight }, timezone, ignored)
  const { removed, written } = await deps.reconcileTimeSeries(user, 'aurboda', ffmiMetrics, points)
  await deps.setDerivedMetricStamp(user, FFMI_STATE_NAME, stamp)
  return { removed, skipped: false, written }
}
