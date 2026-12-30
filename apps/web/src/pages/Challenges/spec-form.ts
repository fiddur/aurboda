import {
  type ActivityMeasure,
  activityMeasureUnits,
  canScoreImprovement,
  CHALLENGE_SCORECARD_PATTERN,
  CHALLENGE_SCORECARD_UNIT,
  type ChallengeAggregation,
  type ChallengeBucketSizeChoice,
  type ChallengeSourceType,
  type ChallengeSpec,
  getMetricDisplayName,
  IMPROVEMENT_EXERCISE_FIELD,
  measureDefaultAggregation,
  recordMeasures,
  type ScorecardDefinition,
  type StrengthScoreGroup,
  strengthScoreGroups,
  strengthScoreMetricOf,
} from '@aurboda/api-spec'

import type { ChallengePrefill, RecordMeasure } from '../../components/challengePrefill'

import { STRENGTH_TYPE } from '../Strength/constants'
import { cardProblem } from './assessment-card'

export interface SpecForm {
  aggregation: ChallengeAggregation
  filter_field?: string
  filter_value?: string
  measure?: ActivityMeasure
  pattern: string
  scorecard?: ScorecardDefinition
  source_type: ChallengeSourceType
  unit: string
}

export type SpecChange =
  | { kind: 'aggregation'; aggregation: ChallengeAggregation }
  | { kind: 'filter'; path: string; value: string }
  | { kind: 'measure'; measure: ActivityMeasure | undefined }
  | { kind: 'pattern'; pattern: string }
  | { kind: 'source_type'; source_type: ChallengeSourceType }
  | { kind: 'unit'; unit: string }

export const emptySpecForm: SpecForm = { aggregation: 'sum', pattern: '', source_type: 'metric', unit: '' }

/** `set_count` has no unit of its own, and a challenge needs one. */
export const defaultUnit = (measure: ActivityMeasure): string =>
  measure === 'set_count' ? 'sets' : activityMeasureUnits[measure]

const IMPROVEMENT_UNIT = '%'

export const aggregationOptions = (form: SpecForm): { label: string; value: ChallengeAggregation }[] => [
  { label: 'Sum', value: 'sum' },
  form.measure ? { label: 'Max (best single session)', value: 'max' } : { label: 'Count', value: 'count' },
  ...(canScoreImprovement(form) ? [{ label: 'Improvement (%)', value: 'pct_change' as const }] : []),
]

const filledInUnit = (form: SpecForm): string =>
  form.aggregation === 'pct_change' ? IMPROVEMENT_UNIT : form.measure ? defaultUnit(form.measure) : ''

/** Whether the unit is one the form filled in rather than one the user typed. */
const unitIsFilledIn = (form: SpecForm): boolean => form.unit === '' || form.unit === filledInUnit(form)

const noFilter = { filter_field: undefined, filter_value: undefined }

const withoutMeasure = (form: SpecForm): Partial<SpecForm> =>
  form.measure === undefined
    ? noFilter
    : {
        ...noFilter,
        aggregation: 'sum',
        measure: undefined,
        ...(unitIsFilledIn(form) ? { unit: '' } : {}),
      }

const patchOf = (form: SpecForm, change: SpecChange): Partial<SpecForm> => {
  switch (change.kind) {
    case 'aggregation':
      return { aggregation: change.aggregation }
    case 'source_type':
      return { ...withoutMeasure(form), pattern: '', source_type: change.source_type }
    case 'pattern':
      return change.pattern === form.pattern ? {} : { ...withoutMeasure(form), pattern: change.pattern }
    case 'measure':
      return change.measure === undefined
        ? withoutMeasure(form)
        : {
            ...noFilter,
            aggregation: measureDefaultAggregation(change.measure),
            measure: change.measure,
            ...(unitIsFilledIn(form) ? { unit: defaultUnit(change.measure) } : {}),
          }
    case 'filter':
      return change.value ? { filter_field: change.path, filter_value: change.value } : noFilter
    case 'unit':
      return { unit: change.unit }
  }
}

/** Another aggregation, where the form no longer names something an improvement can be scored on. */
export const withKnownScore = (form: SpecForm): SpecForm => {
  if (form.source_type === 'scorecard') return emptySpecForm
  if (form.aggregation !== 'pct_change' || canScoreImprovement(form)) return form
  const aggregation = form.measure ? measureDefaultAggregation(form.measure) : 'sum'
  const scored: SpecForm = { ...form, aggregation }
  return { ...scored, unit: filledInUnit(scored) }
}

/** The unit follows into an improvement, which is always in percent, and out of it. */
const withUnitOf = (before: SpecForm, after: SpecForm): SpecForm =>
  (before.aggregation === 'pct_change') === (after.aggregation === 'pct_change')
    ? after
    : { ...after, unit: filledInUnit(after) }

export const changeSpec = (form: SpecForm, change: SpecChange): SpecForm =>
  withUnitOf(form, withKnownScore({ ...form, ...patchOf(form, change) }))

export const assessmentForm = (scorecard?: ScorecardDefinition): SpecForm => ({
  aggregation: 'change',
  pattern: CHALLENGE_SCORECARD_PATTERN,
  source_type: 'scorecard',
  unit: CHALLENGE_SCORECARD_UNIT,
  ...(scorecard ? { scorecard } : {}),
})

/** The form a starting point fills in; without its scorecard or exercise it can not be created yet. */
export const startingForm = (prefill: ChallengePrefill): SpecForm => {
  if (prefill.new === 'assessment') return assessmentForm()
  const improvement = { aggregation: 'pct_change', unit: IMPROVEMENT_UNIT } as const
  return prefill.new === 'strength'
    ? { ...improvement, pattern: strengthScoreMetricOf(prefill.group), source_type: 'metric' }
    : {
        ...improvement,
        ...(prefill.exercise
          ? { filter_field: IMPROVEMENT_EXERCISE_FIELD, filter_value: prefill.exercise }
          : {}),
        measure: prefill.measure ?? 'e1rm',
        pattern: STRENGTH_TYPE,
        source_type: 'activity_type',
      }
}

export const strengthScoreOptions = [undefined, ...strengthScoreGroups].map((group) => ({
  group,
  label: getMetricDisplayName(strengthScoreMetricOf(group)),
  value: strengthScoreMetricOf(group),
}))

const STARTING_MEASURES: readonly RecordMeasure[] = ['e1rm', 'max_reps', 'max_time']

/**
 * The records an exercise can be challenged on: those it has among the usual three, or all three before it has
 * any. The one the form came with is kept if the exercise has it.
 */
export const startingMeasures = (
  recorded: readonly ActivityMeasure[],
  chosen: ActivityMeasure | undefined,
): RecordMeasure[] => {
  const linked = recordMeasures.filter((m) => m === chosen && !STARTING_MEASURES.includes(m))
  const offered = [...STARTING_MEASURES, ...linked]
  const known = offered.filter((m) => recorded.includes(m))
  return known.length > 0 ? known : offered
}

export const strengthGroupName = (group: StrengthScoreGroup): string =>
  `${group.charAt(0).toUpperCase()}${group.slice(1)}`

/** `Bench Press improvement` or the scorecard's name, once the form says what improves. */
export const improvementName = (form: SpecForm): string => {
  if (form.source_type === 'scorecard') return form.scorecard?.name ?? ''
  if (form.aggregation !== 'pct_change' || !canScoreImprovement(form)) return ''
  if (form.source_type === 'activity_type') return `${form.filter_value} improvement`
  const group = strengthScoreGroups.find((g) => strengthScoreMetricOf(g) === form.pattern)
  if (group) return `${strengthGroupName(group)} strength improvement`
  return form.pattern === strengthScoreMetricOf()
    ? 'Strength improvement'
    : `${getMetricDisplayName(form.pattern)} improvement`
}

export const isScorable = (form: SpecForm): boolean =>
  form.source_type === 'scorecard'
    ? form.scorecard !== undefined && cardProblem(form.scorecard) === undefined
    : form.pattern.trim() !== '' &&
      form.unit.trim() !== '' &&
      (form.aggregation !== 'pct_change' || canScoreImprovement(form))

export const buildSpec = (form: SpecForm, bucket_size: ChallengeBucketSizeChoice): ChallengeSpec => ({
  aggregation: form.aggregation,
  bucket_size,
  pattern: form.pattern.trim(),
  source_type: form.source_type,
  unit: form.unit.trim(),
  ...(form.scorecard ? { scorecard: form.scorecard } : {}),
  ...(form.measure ? { measure: form.measure } : {}),
  ...(form.measure && form.filter_field && form.filter_value
    ? { filter_field: form.filter_field, filter_value: form.filter_value }
    : {}),
})
