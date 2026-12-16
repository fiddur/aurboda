import {
  defaultScorecardRemindDays,
  fitnessScoreMetrics,
  SCORECARD_DEFAULT_WINDOW_MONTHS,
  SCORECARD_REMIND_DAYS_DEFAULT,
  SCORECARD_REMIND_DAYS_MAX,
  type ScorecardLevel,
  type ScorecardRecordMeasure,
  type ScorecardRow,
  type ScorecardSource,
} from '@aurboda/api-spec'

import { parseNumber } from '../CheckIns/form-editor'
import { unitLabel } from './fitnessModel'

export type SourceKind = 'metric' | 'record'
export type LevelPer = 'none' | 'height' | 'bodyweight'

/** One side of a test: a metric, or an exercise from the catalogue or by a logged name. */
export interface SideForm {
  exercise_key: string
  exercise_name: string
  metric: string
  use_name: boolean
}

export interface LevelForm {
  female: string
  male: string
  value: string
}

export interface TestForm {
  better: 'higher' | 'lower'
  by_sex: boolean
  kind: SourceKind
  left: SideForm
  measure: ScorecardRecordMeasure
  minimum: LevelForm
  name: string
  paired: boolean
  per: LevelPer
  pick: 'latest' | 'best'
  reference: LevelForm
  remind: boolean
  remind_days_before: string
  right: SideForm
  sources: string[]
  window_months: string
  zero_at: string
}

const emptySide = (): SideForm => ({ exercise_key: '', exercise_name: '', metric: '', use_name: false })
const emptyLevel = (): LevelForm => ({ female: '', male: '', value: '' })

export const emptyForm = (): TestForm => ({
  better: 'higher',
  by_sex: false,
  kind: 'metric',
  left: emptySide(),
  measure: 'max_reps',
  minimum: emptyLevel(),
  name: '',
  paired: false,
  per: 'none',
  pick: 'latest',
  reference: emptyLevel(),
  remind: true,
  remind_days_before: '',
  right: emptySide(),
  sources: [],
  window_months: String(SCORECARD_DEFAULT_WINDOW_MONTHS),
  zero_at: '',
})

const sideOf = (source: ScorecardSource | undefined): SideForm => {
  if (!source) return emptySide()
  if (source.type === 'metric') return { ...emptySide(), metric: source.metric }
  return {
    exercise_key: source.exercise_key ?? '',
    exercise_name: source.exercise_name ?? '',
    metric: '',
    use_name: source.exercise_key === undefined,
  }
}

const text = (n: number | undefined): string => (n === undefined ? '' : String(n))

const hasSex = (level: ScorecardLevel | undefined): boolean =>
  level !== undefined && (level.female !== undefined || level.male !== undefined)

/**
 * By sex, a level that has only a `value` shows it for both and keeps it as the fallback; a `value`
 * beside levels by sex is the fallback for a user with no sex set (and for a sex left empty), shown in
 * its own input.
 */
const levelOf = (level: ScorecardLevel | undefined, bySex: boolean): LevelForm => {
  if (!level) return emptyLevel()
  if (!bySex) return { ...emptyLevel(), value: text(level.value) }
  if (!hasSex(level)) return { female: text(level.value), male: text(level.value), value: text(level.value) }
  return { female: text(level.female), male: text(level.male), value: text(level.value) }
}

export const formOf = (row: ScorecardRow): TestForm => {
  const bySex = hasSex(row.reference) || hasSex(row.minimum)
  const per = row.reference?.per ?? row.minimum?.per ?? 'none'
  return {
    better: row.better,
    by_sex: bySex,
    kind: row.source.type,
    left: sideOf(row.source),
    measure: row.source.type === 'record' ? row.source.measure : 'max_reps',
    minimum: levelOf(row.minimum, bySex),
    name: row.name,
    paired: row.paired_source !== undefined,
    per,
    pick: row.source.type === 'metric' ? row.source.pick : 'latest',
    reference: levelOf(row.reference, bySex),
    remind: row.remind !== false,
    remind_days_before: text(row.remind_days_before),
    right: sideOf(row.paired_source),
    sources: row.source.type === 'metric' ? [...(row.source.sources ?? [])] : [],
    window_months: String(row.window_months),
    zero_at: text(row.zero_at),
  }
}

/** The form with the levels, `zero_at`, `better` and window of a template's test. */
export const withTemplateLevels = (form: TestForm, template: ScorecardRow): TestForm => {
  const t = formOf(template)
  return {
    ...form,
    better: t.better,
    by_sex: t.by_sex,
    minimum: t.minimum,
    per: t.per,
    reference: t.reference,
    window_months: t.window_months,
    zero_at: t.zero_at,
  }
}

const switchLevel = (level: LevelForm, bySex: boolean): LevelForm => {
  if (bySex) {
    return level.female === '' && level.male === ''
      ? { female: level.value, male: level.value, value: '' }
      : level
  }
  return level.value === '' ? { female: '', male: '', value: level.male || level.female } : level
}

/** Turns levels by sex on or off, carrying the typed numbers over where the other inputs are empty. */
export const withBySex = (form: TestForm, bySex: boolean): TestForm => ({
  ...form,
  by_sex: bySex,
  minimum: switchLevel(form.minimum, bySex),
  reference: switchLevel(form.reference, bySex),
})

/** "Left" and "Right" for a test with two sides, else what the one side is. */
export const sideLabel = (form: Pick<TestForm, 'kind' | 'paired'>, side: 'left' | 'right'): string => {
  if (form.paired) return side === 'left' ? 'Left' : 'Right'
  return form.kind === 'metric' ? 'Metric' : 'Exercise'
}

/** The data sources to offer: those seen for the metric and those already chosen, sorted. */
export const sourceOptions = (observed: readonly string[], chosen: readonly string[]): string[] =>
  [...new Set([...observed, ...chosen])].toSorted()

export const withSource = (sources: readonly string[], source: string, checked: boolean): string[] =>
  checked ? [...new Set([...sources, source])] : sources.filter((s) => s !== source)

export type ErrorField =
  | 'name'
  | 'left'
  | 'right'
  | 'window_months'
  | 'remind_days_before'
  | 'reference'
  | 'minimum'
  | 'zero_at'

export type FormErrors = Partial<Record<ErrorField, string>>

const levelInputs = (level: LevelForm, bySex: boolean): string[] =>
  bySex ? [level.female, level.male, level.value] : [level.value]

const filled = (s: string): boolean => s.trim() !== ''

const DAYS_PER_MONTH = 30

const isFitnessScore = (metric: string): boolean =>
  (fitnessScoreMetrics as readonly string[]).includes(metric)

const sideError = (form: TestForm, side: SideForm): string | undefined => {
  if (form.kind === 'metric') {
    if (side.metric === '') return 'Choose a metric.'
    if (isFitnessScore(side.metric)) return 'A test cannot read the fitness score itself.'
    return undefined
  }
  if (side.use_name) return filled(side.exercise_name) ? undefined : 'Type the exercise name.'
  return side.exercise_key === '' ? 'Choose an exercise.' : undefined
}

const levelError = (level: LevelForm, bySex: boolean): string | undefined =>
  levelInputs(level, bySex).some((s) => filled(s) && !Number.isFinite(parseNumber(s)))
    ? 'Type a number.'
    : undefined

const monthsError = (months: string): string | undefined => {
  const n = parseNumber(months)
  return n !== undefined && Number.isInteger(n) && n >= 1 && n <= 60
    ? undefined
    : 'A whole number of months, 1 to 60.'
}

/** The typed lead in days, or undefined when it is empty or not a whole number in range. */
const typedRemindDays = (form: Pick<TestForm, 'remind_days_before'>): number | undefined => {
  if (!filled(form.remind_days_before)) return undefined
  const n = parseNumber(form.remind_days_before)
  return n !== undefined && Number.isInteger(n) && n >= 1 && n <= SCORECARD_REMIND_DAYS_MAX ? n : undefined
}

/** The lead an empty field means for the form's window: 30 while the months are not a valid number. */
export const defaultRemindDaysOf = (form: Pick<TestForm, 'window_months'>): number =>
  monthsError(form.window_months)
    ? SCORECARD_REMIND_DAYS_DEFAULT
    : defaultScorecardRemindDays(parseNumber(form.window_months) ?? SCORECARD_DEFAULT_WINDOW_MONTHS)

const remindDaysError = (form: TestForm): string | undefined => {
  if (!form.remind || !filled(form.remind_days_before)) return undefined
  const days = typedRemindDays(form)
  if (days === undefined) return `A whole number of days, 1 to ${SCORECARD_REMIND_DAYS_MAX}.`
  if (monthsError(form.window_months)) return undefined
  const months = parseNumber(form.window_months) ?? SCORECARD_DEFAULT_WINDOW_MONTHS
  return days < months * DAYS_PER_MONTH ? undefined : 'Must be shorter than the window.'
}

/** Higher is better for a record, whatever the form holds. */
const betterOf = (form: Pick<TestForm, 'better' | 'kind'>): TestForm['better'] =>
  form.kind === 'record' ? 'higher' : form.better

const zeroAtError = (form: TestForm): string | undefined => {
  if (!filled(form.zero_at)) return undefined
  const zero = parseNumber(form.zero_at)
  if (zero === undefined || !Number.isFinite(zero)) return 'Type a number.'
  if (form.per !== 'none') return undefined
  const references = levelInputs(form.reference, form.by_sex)
    .filter(filled)
    .map(parseNumber)
    .filter((n): n is number => n !== undefined && Number.isFinite(n))
  if (betterOf(form) === 'higher') {
    return references.every((r) => zero < r) ? undefined : 'Must be below the 100 points level.'
  }
  return references.every((r) => zero > r) ? undefined : 'Must be above the 100 points level.'
}

/** The unit to show after the level labels: only for a fixed number, and only when the test has one. */
export const levelUnit = (form: Pick<TestForm, 'per'>, unit: string | undefined): string | null =>
  form.per === 'none' ? (unitLabel(unit) ?? null) : null

/** What keeps the form from saving, by field; empty when it can be saved. */
export const formErrors = (form: TestForm): FormErrors => {
  const errors: FormErrors = {
    left: sideError(form, form.left),
    minimum: levelError(form.minimum, form.by_sex),
    name: form.name.trim() === '' ? 'Give the test a name.' : undefined,
    reference: levelError(form.reference, form.by_sex),
    remind_days_before: remindDaysError(form),
    right: form.paired ? sideError(form, form.right) : undefined,
    window_months: monthsError(form.window_months),
    zero_at: zeroAtError(form),
  }
  return Object.fromEntries(Object.entries(errors).filter(([, v]) => v !== undefined)) as FormErrors
}

export const canSave = (form: TestForm): boolean => Object.keys(formErrors(form)).length === 0

const sourceOf = (form: TestForm, side: SideForm): ScorecardSource => {
  if (form.kind === 'metric') {
    return {
      metric: side.metric,
      pick: form.pick,
      ...(form.sources.length > 0 ? { sources: [...form.sources] } : {}),
      type: 'metric',
    }
  }
  return {
    ...(side.use_name ? { exercise_name: side.exercise_name.trim() } : { exercise_key: side.exercise_key }),
    measure: form.measure,
    type: 'record',
  }
}

const levelFrom = (level: LevelForm, form: TestForm): ScorecardLevel | undefined => {
  const out: ScorecardLevel = {}
  if (form.by_sex) {
    if (filled(level.female)) out.female = parseNumber(level.female)
    if (filled(level.male)) out.male = parseNumber(level.male)
  }
  if (filled(level.value)) out.value = parseNumber(level.value)
  if (Object.keys(out).length === 0) return undefined
  return form.per === 'none' ? out : { ...out, per: form.per }
}

/** The row the form defines; only meaningful when `formErrors` is empty. */
export const rowOf = (form: TestForm, id: string): ScorecardRow => {
  const reference = levelFrom(form.reference, form)
  const minimum = levelFrom(form.minimum, form)
  const zeroAt = filled(form.zero_at) ? parseNumber(form.zero_at) : undefined
  const days = typedRemindDays(form)
  const months = parseNumber(form.window_months) ?? SCORECARD_DEFAULT_WINDOW_MONTHS
  const keepDays = days !== undefined && days < months * DAYS_PER_MONTH
  return {
    better: betterOf(form),
    id,
    name: form.name.trim(),
    source: sourceOf(form, form.left),
    window_months: parseNumber(form.window_months) ?? SCORECARD_DEFAULT_WINDOW_MONTHS,
    ...(form.paired ? { paired_source: sourceOf(form, form.right) } : {}),
    ...(reference ? { reference } : {}),
    ...(minimum ? { minimum } : {}),
    ...(zeroAt === undefined ? {} : { zero_at: zeroAt }),
    ...(form.remind ? {} : { remind: false }),
    ...(keepDays ? { remind_days_before: days } : {}),
  }
}
