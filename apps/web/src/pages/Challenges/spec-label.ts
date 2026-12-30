import {
  activityMeasureUnits,
  type ChallengeSpec,
  formatPercentChange,
  getMetricDisplayName,
  IMPROVEMENT_BASELINE_DAYS,
  measureSpecLabel,
  metricUnits,
  type MetricType,
  standingScore,
} from '@aurboda/api-spec'

import { formatMeasure, formatOneDecimal } from '../../utils/measures'

type ScoredStanding = { baseline?: number | null; current?: number | null; total: number }

const improvementSubject = (spec: ChallengeSpec): string =>
  spec.measure
    ? measureSpecLabel(spec.measure, spec.filter_value, spec.pattern)
    : getMetricDisplayName(spec.pattern)

/** What a challenge scores, in a line: `Push-ups · most reps in a set (best session)`. */
export const describeSpec = (spec: ChallengeSpec): string => {
  if (spec.aggregation === 'pct_change') return `${improvementSubject(spec)} · improvement`
  if (!spec.measure) return `${spec.pattern} · ${spec.aggregation}`
  const scope = spec.aggregation === 'max' ? ' (best session)' : ''
  return `${measureSpecLabel(spec.measure, spec.filter_value, spec.pattern)}${scope}`
}

/** `describeSpec` with the unit, which an improvement has no use for. */
export const describeSpecWithUnit = (spec: ChallengeSpec): string =>
  spec.aggregation === 'pct_change' ? describeSpec(spec) : `${describeSpec(spec)} (${spec.unit})`

/** What joining shares, where it is more than the values of the challenge's own dates. */
export const sharingNote = (spec: ChallengeSpec): string | undefined =>
  spec.aggregation === 'pct_change'
    ? `Shares your start value and your current value of ${improvementSubject(spec)}, and how they change, with everyone who can open the challenge. The start value can be up to ${IMPROVEMENT_BASELINE_DAYS} days older than the challenge.`
    : undefined

/** A measure's values carry their unit, so only a plain total names it in the header. */
export const totalHeader = (spec: ChallengeSpec): string => {
  if (spec.aggregation === 'pct_change') return 'Change'
  return spec.aggregation === 'max' ? 'Best' : spec.measure ? 'Total' : `Total (${spec.unit})`
}

export const formatTotal = (spec: ChallengeSpec, value: number): string => {
  if (spec.aggregation === 'pct_change') return formatPercentChange(value)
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
  /** An improvement's start value and value now, or that there is none yet. */
  detail?: string
}

export const standingLabel = (spec: ChallengeSpec, standing: ScoredStanding): StandingLabel => {
  if (spec.aggregation !== 'pct_change') return { total: formatTotal(spec, standing.total) }
  if (standingScore(spec.aggregation, standing) === null) return { detail: 'No result yet', total: '—' }
  const { baseline, current, total } = standing
  return {
    total: formatPercentChange(total),
    ...(typeof baseline === 'number' && typeof current === 'number'
      ? { detail: formatStartToNow(spec, baseline, current) }
      : {}),
  }
}
