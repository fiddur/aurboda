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

type StampInputDeps = Pick<
  FitnessScoreMetricDeps,
  'catalogVersion' | 'expandActivityTypes' | 'getMetricChangeAggregates' | 'getStrengthScoreInputAggregates'
>

const recordInputs = async (
  user: string,
  deps: StampInputDeps,
): Promise<FitnessScoreStampInputs['records']> => {
  const activityTypes = await deps.expandActivityTypes(user, [STRENGTH_SCORE_ACTIVITY_TYPE])
  return {
    activity_types: activityTypes,
    aggregates: await deps.getStrengthScoreInputAggregates(user, activityTypes),
    catalog_version: deps.catalogVersion(),
  }
}

/** When what the areas' rows read last changed, from a few aggregates instead of the data itself. */
export const readStampInputs = async (
  user: string,
  areas: ScorecardRecord['areas'],
  deps: StampInputDeps,
): Promise<Pick<FitnessScoreStampInputs, 'metrics' | 'records'>> => {
  const needed = neededInputs(areas)
  const metrics = new Set([
    ...needed.metrics,
    ...(needed.height ? ['height'] : []),
    ...(needed.bodyweight ? ['weight'] : []),
  ])
  const [aggregates, records] = await Promise.all([
    deps.getMetricChangeAggregates(user, [...metrics]),
    needed.exercises.size > 0 ? recordInputs(user, deps) : Promise.resolve(undefined),
  ])
  return { metrics: aggregates, ...(records && { records }) }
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
  const inputs = scorecard ? await readStampInputs(user, scorecard.areas, deps) : { metrics: {} }
  const stamp = fitnessScoreStamp({
    ...inputs,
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
