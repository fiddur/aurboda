import { STRENGTH_SCORE_WINDOW_DAYS, type StrengthScore, type StrengthScoreHistory } from '@aurboda/api-spec'

import type { ItemValueResult } from '../item-value-aliases.ts'

import { getLatestMetricSampleTimeBefore, getTimeSeries, getUserSettings } from '../../db/index.ts'
import { loadStrengthReferences, type StrengthReferences } from '../strength-references.ts'
import {
  bodyweightLookup,
  type ScoredSet,
  scoredSets,
  strengthScoreAt,
  strengthScoreHistory,
  type StrengthScoreSubject,
} from '../strength-score.ts'
import { loadSessions, type Period } from './muscle-group-history.ts'

const WINDOW_MS = STRENGTH_SCORE_WINDOW_DAYS * 86_400_000

export interface StrengthScoreDeps {
  getLatestMetricSampleTimeBefore: typeof getLatestMetricSampleTimeBefore
  getTimeSeries: typeof getTimeSeries
  getUserSettings: typeof getUserSettings
  loadSessions: typeof loadSessions
  loadStrengthReferences: () => StrengthReferences
}

export const defaultStrengthScoreDeps = (): StrengthScoreDeps => ({
  getLatestMetricSampleTimeBefore,
  getTimeSeries,
  getUserSettings,
  loadSessions,
  loadStrengthReferences,
})

export interface LoadedScoredSets {
  references: StrengthReferences
  sets: ScoredSet[]
  subject: StrengthScoreSubject
}

/** The scored sets of sessions starting within `period`, and what the user has given for a score. */
export const loadScoredSets = async (
  user: string,
  activityType: string,
  path: string,
  period: Period,
  deps: StrengthScoreDeps,
): Promise<ItemValueResult<LoadedScoredSets>> => {
  const loaded = await deps.loadSessions(user, activityType, path, period)
  if (!loaded.success) return loaded
  const [before, settings] = await Promise.all([
    deps.getLatestMetricSampleTimeBefore(user, 'weight', period.start),
    deps.getUserSettings(user),
  ])
  const weights = await deps.getTimeSeries(user, 'weight', before ?? period.start, period.end)
  const references = deps.loadStrengthReferences()
  const { key, resolverOf, sessions } = loaded.data
  return {
    data: {
      references,
      sets: scoredSets(sessions, key, resolverOf, references, bodyweightLookup(weights)),
      subject: { has_bodyweight: weights.length > 0, sex: settings?.sex ?? undefined },
    },
    success: true,
  }
}

export const queryStrengthScore = async (
  user: string,
  activityType: string,
  path: string,
  at: Date,
  deps: StrengthScoreDeps = defaultStrengthScoreDeps(),
): Promise<ItemValueResult<StrengthScore>> => {
  const period = { end: at, start: new Date(at.getTime() - WINDOW_MS) }
  const loaded = await loadScoredSets(user, activityType, path, period, deps)
  if (!loaded.success) return loaded
  const { references, sets, subject } = loaded.data
  return { data: strengthScoreAt(sets, references, subject, at, path), success: true }
}

export const queryStrengthScoreHistory = async (
  user: string,
  activityType: string,
  path: string,
  period: { end: Date; start: Date; step_days: number },
  deps: StrengthScoreDeps = defaultStrengthScoreDeps(),
): Promise<ItemValueResult<StrengthScoreHistory>> => {
  const window = { end: period.end, start: new Date(period.start.getTime() - WINDOW_MS) }
  const loaded = await loadScoredSets(user, activityType, path, window, deps)
  if (!loaded.success) return loaded
  const { references, sets, subject } = loaded.data
  return { data: strengthScoreHistory(sets, references, subject, period, path), success: true }
}
