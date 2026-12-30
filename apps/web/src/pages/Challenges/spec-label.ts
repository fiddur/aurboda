import {
  activityMeasureUnits,
  assessmentTotals,
  type ChallengeAggregation,
  type ChallengeBreakdownItem,
  challengeBreakdownKind,
  type ChallengeSpec,
  changePercent,
  formatChange,
  formatPercentChange,
  formatSigned,
  getMetricDisplayName,
  IMPROVEMENT_BASELINE_DAYS,
  isChangeAggregation,
  measureSpecLabel,
  metricUnits,
  type MetricType,
  type ScorecardDefinition,
  type ScorecardRow,
  standingScore,
} from '@aurboda/api-spec'

import { formatMeasure, formatOneDecimal } from '../../utils/measures'
import { joinNames } from '../Fitness/fitnessModel'

type ScoredStanding = {
  baseline?: number | null
  breakdown?: ChallengeBreakdownItem[]
  current?: number | null
  total: number
}

const improvementSubject = (spec: ChallengeSpec): string =>
  spec.measure
    ? measureSpecLabel(spec.measure, spec.filter_value, spec.pattern)
    : getMetricDisplayName(spec.pattern)

/** What a challenge scores, in a line: `Push-ups · most reps in a set (best session)`. */
export const describeSpec = (spec: ChallengeSpec): string => {
  if (spec.scorecard) return `${spec.scorecard.name} · points gained`
  if (spec.aggregation === 'pct_change') return `${improvementSubject(spec)} · improvement`
  if (!spec.measure) return `${spec.pattern} · ${spec.aggregation}`
  const scope = spec.aggregation === 'max' ? ' (best session)' : ''
  return `${measureSpecLabel(spec.measure, spec.filter_value, spec.pattern)}${scope}`
}

/** `describeSpec` with the unit, which an improvement has no use for. */
export const describeSpecWithUnit = (spec: ChallengeSpec): string =>
  isChangeAggregation(spec.aggregation) ? describeSpec(spec) : `${describeSpec(spec)} (${spec.unit})`

const workedOut = (what: string): string => `Your ${what} can be worked out from the points.`

const scoredTests = ({ areas }: ScorecardDefinition): ScorecardRow[] =>
  areas.flatMap(({ rows }) => rows.filter((row) => row.reference))

/** The longest window of the tests that give points: `12 months`. */
const longestWindow = (card: ScorecardDefinition): string => {
  const months = Math.max(...scoredTests(card).map((row) => row.window_months))
  return `${months} month${months === 1 ? '' : 's'}`
}

/** What the points follow from, with what a level can be relative to: `results, height, bodyweight and sex`. */
const givenAway = (card: ScorecardDefinition): string => {
  const levels = scoredTests(card).flatMap(({ reference }) => reference ?? [])
  return joinNames([
    'results',
    ...(levels.some(({ per }) => per === 'height') ? ['height'] : []),
    ...(levels.some(({ per }) => per === 'bodyweight') ? ['bodyweight'] : []),
    ...(levels.some(({ female, male }) => female !== undefined || male !== undefined) ? ['sex'] : []),
  ])
}

/** What joining shares, where it is more than the values of the challenge's own dates. */
export const sharingNote = (spec: ChallengeSpec): string | undefined => {
  if (spec.scorecard) {
    return `Shares your points on each test, at the start and now, with everyone who can open the challenge. A start value can be up to ${longestWindow(spec.scorecard)} older than the challenge. ${workedOut(givenAway(spec.scorecard))}`
  }
  if (spec.aggregation !== 'pct_change') return undefined
  const note = `Shares your start value and your current value of ${improvementSubject(spec)}, and how they change, with everyone who can open the challenge. The start value can be up to ${IMPROVEMENT_BASELINE_DAYS} days older than the challenge.`
  return challengeBreakdownKind(spec) === 'strength_groups'
    ? `${note} Also shares your points on each muscle group, at the start and now. ${workedOut('results')}`
    : note
}

/** A measure's values carry their unit, so only a plain total names it in the header. */
export const totalHeader = (spec: ChallengeSpec): string => {
  if (isChangeAggregation(spec.aggregation)) return 'Change'
  return spec.aggregation === 'max' ? 'Best' : spec.measure ? 'Total' : `Total (${spec.unit})`
}

/** How a race chart writes the values of a challenge scored by change; its lines can go below 0. */
export const changeFormat = (
  aggregation: ChallengeAggregation | undefined,
): ((value: number) => string) | undefined => {
  if (aggregation === 'pct_change') return formatPercentChange
  return aggregation === 'change' ? formatSigned : undefined
}

export const formatTotal = (spec: ChallengeSpec, value: number): string => {
  const change = formatChange(spec.aggregation, value)
  if (change !== undefined) return change
  if (!spec.measure) return Math.round(value).toLocaleString()
  const formatted = formatMeasure(spec.measure, value)
  return activityMeasureUnits[spec.measure] || !spec.unit ? formatted : `${formatted} ${spec.unit}`
}

const formatReading = (spec: ChallengeSpec, value: number): string => {
  if (spec.measure) return formatMeasure(spec.measure, value)
  const unit = metricUnits[spec.pattern as MetricType]
  return unit && unit !== 'points' ? `${formatOneDecimal(value)} ${unit}` : formatOneDecimal(value)
}

/** `12 → 18 reps`: the unit once, where both values have it. */
const formatStartToNow = (spec: ChallengeSpec, start: number, now: number): string => {
  const [from, to] = [formatReading(spec, start), formatReading(spec, now)]
  const unit = to.includes(' ') ? to.slice(to.indexOf(' ')) : ''
  return `${unit && from.endsWith(unit) ? from.slice(0, -unit.length) : from} → ${to}`
}

export interface StandingLabel {
  total: string
  /** What stands behind a change: the start value and the value now, or the percent and the tests taken. */
  detail?: string
}

/** `+12% · 14 of 19 tests`. */
const assessmentDetail = (spec: ChallengeSpec, standing: ScoredStanding): string => {
  const percent = changePercent(standing)
  const totals =
    spec.scorecard && standing.breakdown ? assessmentTotals(spec.scorecard, standing.breakdown) : undefined
  return [
    ...(percent === null ? [] : [formatPercentChange(percent)]),
    ...(totals ? [`${totals.tested} of ${totals.tests} tests`] : []),
  ].join(' · ')
}

const changeDetail = (spec: ChallengeSpec, standing: ScoredStanding): string => {
  if (spec.aggregation === 'change') return assessmentDetail(spec, standing)
  const { baseline, current } = standing
  return typeof baseline === 'number' && typeof current === 'number'
    ? formatStartToNow(spec, baseline, current)
    : ''
}

export const standingLabel = (spec: ChallengeSpec, standing: ScoredStanding): StandingLabel => {
  const total = formatTotal(spec, standing.total)
  if (!isChangeAggregation(spec.aggregation)) return { total }
  if (standingScore(spec.aggregation, standing) === null) return { detail: 'No result yet', total: '—' }
  const detail = changeDetail(spec, standing)
  return { total, ...(detail ? { detail } : {}) }
}
