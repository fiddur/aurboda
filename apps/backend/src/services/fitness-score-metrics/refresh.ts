import { fitnessScoreMetrics } from '@aurboda/api-spec'

import type {
  MetricChangeAggregate,
  ScorecardRecord,
  StrengthScoreInputAggregates,
  TimeSeriesPoint,
  UserSettings,
} from '../../db/index.ts'
import type { LoadedScorecard } from '../scorecard/load.ts'

import { dayKey } from '../day-keys.ts'
import { neededInputs } from '../scorecard/load.ts'
import { STRENGTH_SCORE_ACTIVITY_TYPE } from '../strength-score-metrics/refresh.ts'
import { fitnessScorePoints } from './series.ts'
import { type FitnessScoreStampInputs, fitnessScoreStamp } from './stamp.ts'

export const FITNESS_SCORE_STATE_NAME = 'fitness_score'

export interface FitnessScoreMetricDeps {
  catalogVersion: () => string
  expandActivityTypes: (user: string, types: string[]) => Promise<string[]>
  getDerivedMetricStamp: (user: string, name: string) => Promise<string | null>
  getMetricChangeAggregates: (
    user: string,
    metrics: readonly string[],
  ) => Promise<Record<string, MetricChangeAggregate>>
  getScorecard: (user: string) => Promise<ScorecardRecord | null>
  getStrengthScoreInputAggregates: (
    user: string,
    activityTypes: readonly string[],
  ) => Promise<StrengthScoreInputAggregates>
  getUserSettings: (user: string) => Promise<Pick<UserSettings, 'sex'> | null>
  getUserTimezone: (user: string) => Promise<string>
  load: (user: string, areas: ScorecardRecord['areas'], at: Date, now: Date) => Promise<LoadedScorecard>
  reconcileTimeSeries: (
    user: string,
    source: string,
    metrics: readonly string[],
    points: TimeSeriesPoint[],
  ) => Promise<{ removed: number; written: number }>
  setDerivedMetricStamp: (user: string, name: string, stamp: string) => Promise<void>
}

export type FitnessScoreRefreshResult =
  | { skipped: true }
  | { removed: number; skipped: false; written: number }

const recordInputs = async (
  user: string,
  deps: FitnessScoreMetricDeps,
): Promise<FitnessScoreStampInputs['records']> => {
  const activityTypes = await deps.expandActivityTypes(user, [STRENGTH_SCORE_ACTIVITY_TYPE])
  return {
    activity_types: activityTypes,
    aggregates: await deps.getStrengthScoreInputAggregates(user, activityTypes),
    catalog_version: deps.catalogVersion(),
  }
}

/**
 * Brings the user's stored fitness score up to date with their current scorecard applied to all of history, unless
 * nothing it follows from changed since the last run. Without a scorecard nothing is stored. The stamp is read before
 * the calculation, so a change landing meanwhile makes the next run differ and redo it.
 */
export const refreshFitnessScoreMetric = async (
  user: string,
  deps: FitnessScoreMetricDeps,
  now: Date = new Date(),
): Promise<FitnessScoreRefreshResult> => {
  const [scorecard, timezone, settings, stored] = await Promise.all([
    deps.getScorecard(user),
    deps.getUserTimezone(user),
    deps.getUserSettings(user),
    deps.getDerivedMetricStamp(user, FITNESS_SCORE_STATE_NAME),
  ])
  const needed = scorecard ? neededInputs(scorecard.areas) : undefined
  const metrics = needed
    ? [...needed.metrics, ...(needed.height ? ['height'] : []), ...(needed.bodyweight ? ['weight'] : [])]
    : []
  const [aggregates, records] = await Promise.all([
    needed ? deps.getMetricChangeAggregates(user, [...new Set(metrics)]) : Promise.resolve({}),
    needed && needed.exercises.size > 0 ? recordInputs(user, deps) : Promise.resolve(undefined),
  ])
  const stamp = fitnessScoreStamp({
    metrics: aggregates,
    ...(records && { records }),
    scorecard: scorecard && { id: scorecard.id, updated_at: scorecard.updated_at },
    sex: settings?.sex ?? null,
    timezone,
    today: dayKey(now, timezone),
  })
  if (stamp === stored) return { skipped: true }

  let points: TimeSeriesPoint[] = []
  if (scorecard) {
    const loaded = await deps.load(user, scorecard.areas, now, now)
    points = fitnessScorePoints(scorecard, loaded.inputs, loaded.subjectAt, now, timezone)
  }
  const { removed, written } = await deps.reconcileTimeSeries(user, 'aurboda', fitnessScoreMetrics, points)
  await deps.setDerivedMetricStamp(user, FITNESS_SCORE_STATE_NAME, stamp)
  return { removed, skipped: false, written }
}
