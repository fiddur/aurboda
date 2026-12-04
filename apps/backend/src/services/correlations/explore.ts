/**
 * Top-level exploratory correlation services that wire selector resolution to
 * the event-outcome and continuous engines. These are the functions the REST
 * routes and MCP tools call.
 */

import type { FlaggedExclusion, UnknownPeopleError } from '@aurboda/api-spec'

import type { SyncProvider } from '../queries/index.ts'
import type { ContinuousResult } from './continuous.ts'
import type { Selector } from './selectors.ts'
import type { EventOutcomeConfig, EventOutcomeBlock, TriggerCondition } from './types.ts'

import { personReadError } from '../activity-people.ts'
import { type FlaggedWindow, flaggedDays, flaggedExclusion, loadFlaggedWindows } from '../flagged-windows.ts'
import { triggerCorrelationSyncs } from './background-sync.ts'
import { computeContinuous } from './continuous.ts'
import { compoundTriggerDays, computeEventOutcome } from './event-outcome.ts'
import { resolveSelector } from './selectors.ts'

/**
 * Resolve the analysis window from an explicit regime or a trailing N days.
 * All boundaries are UTC so they align with the engine's UTC day-bucketing
 * regardless of the server timezone.
 */
const resolveWindow = (params: {
  periodStart?: string
  periodEnd?: string
  periodDays?: number
}): { start: Date; end: Date } => {
  const endDay = params.periodEnd ?? new Date().toISOString().split('T')[0]
  const end = new Date(`${endDay}T23:59:59.999Z`)
  const start = params.periodStart
    ? new Date(`${params.periodStart}T00:00:00.000Z`)
    : new Date(Date.parse(`${endDay}T00:00:00.000Z`) - (params.periodDays ?? 90) * MS_PER_DAY)
  return { start, end }
}

export interface ContinuousParams {
  trigger: Selector
  outcome: Selector
  /** Days the outcome lags the trigger (default 0). */
  lagDays?: number
  periodStart?: string
  periodEnd?: string
  periodDays?: number
  /**
   * How to treat partially-logged nutrition days. 'all' (default) keeps every
   * known day; 'complete_only' drops days that lack real macros (flag-only),
   * which otherwise read as noisy zeros. n_complete is reported either way.
   */
  nutritionCompleteness?: 'all' | 'complete_only'
  /** Leave out the days that overlap an activity flagged exclude_from_baseline. */
  excludeFlagged?: boolean
}

export interface ContinuousCorrelation extends ContinuousResult {
  flagged_exclusion?: FlaggedExclusion
  trigger: Selector
  outcome: Selector
  period: { start: string; end: string; days: number }
}

/**
 * Why the selectors cannot be correlated, for a 400 before any work: a people selector's person must
 * be live, or merged into a live person, as for a people trigger in event mode, rather than read as a
 * person never seen.
 */
export const continuousSelectorsError = async (
  user: string,
  selectors: Selector[],
  peopleError: typeof personReadError = personReadError,
): Promise<UnknownPeopleError | null> => {
  const ids = [
    ...new Set(selectors.flatMap((s) => (s.kind === 'people' && s.person_id ? [s.person_id] : []))),
  ]
  return ids.length === 0 ? null : peopleError(user, ids)
}

/**
 * Continuous daily correlation between two selectors (e.g. carb intake vs sleep
 * score), with an optional day-lag shift.
 */
export const getContinuousCorrelation = async (
  user: string,
  params: ContinuousParams,
  sync?: SyncProvider,
): Promise<ContinuousCorrelation> => {
  // Fire-and-forget: never block the analysis on live external syncs.
  triggerCorrelationSyncs(sync, user)

  const { start, end } = resolveWindow(params)
  const lagDays = params.lagDays ?? 0

  const [triggerSeries, outcomeSeries, flagged] = await Promise.all([
    resolveSelector(user, params.trigger, start, end),
    resolveSelector(user, params.outcome, start, end),
    loadFlaggedWindows(user, start, end, params.excludeFlagged),
  ])
  const skip = flaggedSkip(flagged, start, end)

  const result = computeContinuous({
    triggerDaily: triggerSeries.daily,
    outcomeDaily: outcomeSeries.daily,
    triggerKnown: skip.days(triggerSeries.knownDays),
    outcomeKnown: skip.days(outcomeSeries.knownDays),
    lagDays,
    triggerCompleteDays: triggerSeries.completeDays,
    outcomeCompleteDays: outcomeSeries.completeDays,
    requireComplete: params.nutritionCompleteness === 'complete_only',
  })

  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  return {
    ...result,
    ...skip.exclusion,
    trigger: params.trigger,
    outcome: params.outcome,
    period: { start: start.toISOString(), end: end.toISOString(), days },
  }
}

export const triggerConditionToSelector = (cond: TriggerCondition): Selector => {
  switch (cond.type) {
    case 'nutrition':
      return { kind: 'nutrition', nutrient: cond.nutrient!, threshold: cond.threshold }
    case 'people':
      return { kind: 'people', person_id: cond.person_id, threshold: cond.threshold }
    case 'activity':
      return { kind: 'activity', pattern: cond.pattern ?? '' }
    case 'productivity_category':
      return { kind: 'productivity_category', pattern: cond.pattern ?? '' }
    case 'productivity_app':
      return { kind: 'productivity_app', pattern: cond.pattern ?? '' }
    case 'tag':
    default:
      return { kind: 'tag', pattern: cond.pattern ?? '' }
  }
}

/** Map an event outcome config to the selector that supplies its onset events. */
const eventOutcomeToSelector = (outcome: EventOutcomeConfig): Selector =>
  outcome.source === 'metric'
    ? { kind: 'metric', metric: outcome.metric ?? '', threshold: outcome.threshold }
    : { kind: 'tag', pattern: outcome.pattern ?? '' }

export interface CompoundEventOutcomeResult extends EventOutcomeBlock {
  flagged_exclusion?: FlaggedExclusion
  period: { start: string; end: string; days: number }
}

/**
 * Event-outcome correlation driven by the generic-correlation trigger model: a
 * trigger day is one where ALL trigger conditions are satisfied (AND logic,
 * honouring min_count / window_days). Used by get_generic_correlation when the
 * outcome is an `event`.
 */
export const getCompoundEventOutcome = async (
  user: string,
  triggers: TriggerCondition[],
  outcome: EventOutcomeConfig,
  lagWindows: string[],
  options: {
    periodStart?: string
    periodEnd?: string
    periodDays?: number
    denominator?: 'known' | 'all'
    excludeFlagged?: boolean
  },
): Promise<CompoundEventOutcomeResult> => {
  const { start, end } = resolveWindow(options)
  const collapseGapDays = outcome.collapse_gap_days ?? 3
  const denominator = options.denominator ?? 'known'

  const [conditionSeries, outcomeSeries, flagged] = await Promise.all([
    Promise.all(triggers.map((t) => resolveSelector(user, triggerConditionToSelector(t), start, end))),
    resolveSelector(user, eventOutcomeToSelector(outcome), start, end),
    loadFlaggedWindows(user, start, end, options.excludeFlagged),
  ])
  const skip = flaggedSkip(flagged, start, end)
  const candidateDays = skip.days(enumerateDays(start, end))

  const triggerDays = compoundTriggerDays(
    triggers.map((t, i) => ({
      eventDays: conditionSeries[i].eventDays,
      minCount: t.min_count ?? 1,
      windowDays: t.window_days ?? 1,
    })),
    candidateDays,
  )

  const knownDays = denominator === 'all' ? candidateDays : skip.days(outcomeSeries.knownDays)

  const result = computeEventOutcome({
    triggerDays,
    outcomeDays: outcomeSeries.eventDays,
    knownDays,
    lagWindows,
    collapseGapDays,
  })

  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  return {
    ...skip.exclusion,
    denominator,
    collapse_gap_days: collapseGapDays,
    comparisons: result.per_lag.length,
    trigger_days: result.trigger_days,
    outcome_days: result.outcome_days,
    onsets: result.onsets,
    known_days: result.known_days,
    per_lag: result.per_lag,
    period: { start: start.toISOString(), end: end.toISOString(), days },
  }
}

const MS_PER_DAY = 86_400_000

/** The UTC days the engines drop for overlapping a flagged window, and the response's account of them. */
const flaggedSkip = (flagged: FlaggedWindow[], start: Date, end: Date) => {
  const skipped = flaggedDays(flagged)
  return {
    days: (days: string[]) => (skipped.size === 0 ? days : days.filter((d) => !skipped.has(d))),
    exclusion: flaggedExclusion(flagged, {
      excluded_days: enumerateDays(start, end).filter((d) => skipped.has(d)).length,
    }),
  }
}

/** All UTC days in the inclusive [start, end] range. */
const enumerateDays = (start: Date, end: Date): string[] => {
  const days: string[] = []
  let cur = Date.parse(`${start.toISOString().split('T')[0]}T00:00:00Z`)
  const last = Date.parse(`${end.toISOString().split('T')[0]}T00:00:00Z`)
  while (cur <= last) {
    days.push(new Date(cur).toISOString().split('T')[0])
    cur += MS_PER_DAY
  }
  return days
}
