import {
  type ActivityItemTrend,
  type ActivityMeasure,
  activityMeasureLabels,
  activityMeasures,
  type DataSchemaDefinition,
  itemTrendLabels,
  measureDefaultAggregation,
  measureGoalTitle,
  type MeasureGoal,
  type MeasureGoalAggregation,
  measureFilterSubject,
  type MuscleGroupMeasures,
  shownItemTrend,
} from '@aurboda/api-spec'

import { categoricalItemFields, fieldLabel, itemPath, listFields } from '../components/sessions/sessionView'
import { formatWeight, kgToUnit, type WeightUnit, weightInUnit } from './weightUnit'

type Item = Record<string, unknown>

const THIN_SPACE = ' '

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const groupThousands = (n: number): string =>
  String(Math.round(n)).replaceAll(/\B(?=(\d{3})+(?!\d))/g, THIN_SPACE)

const formatSeconds = (seconds: number): string => {
  const total = Math.round(seconds)
  const m = Math.floor(total / 60)
  return `${m}:${String(total % 60).padStart(2, '0')}`
}

/** A weighted set as `80 kg × 5`. */
export const formatBestSet = (
  { weight, reps }: { weight: number; reps: number },
  unit: WeightUnit = 'kg',
): string => `${formatWeight(weight, unit)} × ${reps}`

/** One decimal, `.0` dropped. */
export const formatOneDecimal = (value: number): string => String(Number(value.toFixed(1)))

/**
 * A set count that can be fractional, a muscle group's share of sets: one decimal, rounded down so 9.96 sets
 * does not read as 10. The epsilon keeps a float like 2.3 × 10 = 22.999… from showing as 2.2.
 */
export const formatSetCount = (value: number): string => String(Math.floor(value * 10 + 1e-9) / 10)

export const formatMeasure = (measure: ActivityMeasure, value: number, unit: WeightUnit = 'kg'): string => {
  switch (measure) {
    case 'volume':
      return `${groupThousands(kgToUnit(value, unit))} ${unit}`
    case 'e1rm':
    case 'max_weight':
      return formatWeight(value, unit)
    case 'set_count':
      return formatSetCount(value)
    case 'max_time':
      return formatSeconds(value)
    case 'total_reps':
    case 'max_reps':
      return `${Math.round(value)} reps`
  }
}

const RECORD_BADGES: Record<ActivityMeasure, string> = {
  e1rm: 'e1RM',
  max_reps: 'reps',
  max_time: 'hold',
  max_weight: 'weight',
  set_count: 'sets',
  total_reps: 'reps',
  volume: 'volume',
}

/** The badge text for a record on a measure: `PR e1RM`, short enough to read without hovering. */
export const recordBadge = (measure: ActivityMeasure): string => `PR ${RECORD_BADGES[measure]}`

const TREND_UP = '↗'

const trendPart =
  (unit: WeightUnit) =>
  ({ after, before, measure }: ActivityItemTrend): string => {
    const label = itemTrendLabels[measure]
    const value =
      before !== undefined && after > before
        ? `${formatMeasure(measure, before, unit)} ${TREND_UP} ${formatMeasure(measure, after, unit)}`
        : formatMeasure(measure, after, unit)
    return `${label} ${value}`
  }

/**
 * The exercise's decaying-best trend around this session, one part per measure: `e1RM 12.2 kg ↗ 15.2 kg`,
 * `volume 250 kg ↗ 296 kg`; just the value where the session did not lift it. Undefined when no shown measure
 * has an earlier trend (a first time).
 */
export const trendParts = (trend: ActivityItemTrend[], unit: WeightUnit = 'kg'): string[] | undefined =>
  shownItemTrend(trend)?.map(trendPart(unit))

const SET_TYPE_FLAGS: Record<string, string> = { drop_set: ' (drop)', failure: ' (f)', warmup: ' (w)' }

/** One set as the Gravl sync writes it in the activity note: `8×80 kg (w)`. */
export const formatSet = (item: Item, unit: WeightUnit = 'kg'): string => {
  const reps = num(item.reps)
  const kg = num(item.weight)
  const weight = kg === undefined ? undefined : `${weightInUnit(kg, unit)} ${unit}`
  const time = num(item.time)
  const distance = num(item.distance)
  const parts: string[] = []
  if (reps !== undefined && weight !== undefined) parts.push(`${reps}×${weight}`)
  else if (reps !== undefined) parts.push(`${reps} reps`)
  else if (weight !== undefined) parts.push(weight)
  if (time !== undefined) parts.push(formatSeconds(time))
  if (distance !== undefined) parts.push(`${distance} m`)
  if (parts.length === 0) parts.push('—')
  const flag = typeof item.set_type === 'string' ? (SET_TYPE_FLAGS[item.set_type] ?? '') : ''
  return `${parts.join(' ')}${flag}`
}

export const formatSets = (items: Item[], unit: WeightUnit = 'kg'): string =>
  items.map((item) => formatSet(item, unit)).join(', ')

const isWorking = (item: Item): boolean => String(item.set_type).trim().toLowerCase() !== 'warmup'

/** The first item with the highest score; scores are compared element by element, so later ones break ties. */
const maxBy = (items: Item[], score: (item: Item) => number[] | undefined): Item | undefined => {
  let best: Item | undefined
  let bestScore: number[] = []
  for (const item of items) {
    const s = score(item)
    if (s === undefined) continue
    const diff = s.map((v, i) => v - (bestScore[i] ?? -Infinity)).find((d) => d !== 0) ?? 0
    if (best === undefined || diff > 0) {
      best = item
      bestScore = s
    }
  }
  return best
}

const scoreOf = (v: unknown): number[] | undefined => {
  const n = num(v)
  return n === undefined ? undefined : [n]
}

const longest = (items: Item[]): Item | undefined => maxBy(items, (i) => scoreOf(i.time))

/** The working set with the highest weight (more reps break a tie), else the most reps, else the longest time. */
export const topSet = (items: Item[]): Item | undefined => {
  const working = items.filter(isWorking)
  const heaviest = maxBy(working, (i) => {
    const weight = num(i.weight)
    return weight === undefined ? undefined : [weight, num(i.reps) ?? 0]
  })
  return heaviest ?? maxBy(working, (i) => scoreOf(i.reps)) ?? longest(working)
}

const epley = (item: Item): number | undefined => {
  const weight = num(item.weight)
  const reps = num(item.reps)
  return weight === undefined || reps === undefined || reps < 1 ? undefined : weight * (1 + reps / 30)
}

/** The working set a single-set measure came from; undefined for measures summed over sets. */
export const measureSet = (items: Item[], measure: ActivityMeasure): Item | undefined => {
  const working = items.filter(isWorking)
  switch (measure) {
    case 'e1rm':
      return maxBy(working, (i) => scoreOf(epley(i)))
    case 'max_weight':
      return topSet(items)
    case 'max_time':
      return longest(working)
    case 'max_reps':
      return maxBy(working, (i) => scoreOf(i.reps))
    case 'volume':
    case 'set_count':
    case 'total_reps':
      return undefined
  }
}

export const defaultAggregation = (measure: ActivityMeasure): MeasureGoalAggregation =>
  measureDefaultAggregation(measure)

export const measureGoalLabel = (
  goal: Pick<MeasureGoal, 'activity_type' | 'filter_field' | 'filter_value' | 'measure'> & {
    activity_type_name?: string
  },
  typeName?: string,
): string =>
  measureGoalTitle(
    goal.measure,
    measureFilterSubject(goal.filter_field, goal.filter_value),
    goal.activity_type_name ?? typeName ?? goal.activity_type,
  )

export const measureOptions = (): { label: string; value: ActivityMeasure }[] =>
  activityMeasures.map((value) => ({ label: activityMeasureLabels[value], value }))

type WithSchema = { data_schema?: DataSchemaDefinition }

export const measurableTypes = <T extends WithSchema>(definitions: T[]): T[] =>
  definitions.filter((d) => listFields(d.data_schema).length > 0)

/** The item field a measure can be narrowed by, such as a strength session's exercise. */
export const measureFilter = (
  definition: WithSchema | undefined,
): { label: string; path: string } | undefined => {
  const first = categoricalItemFields(definition?.data_schema)[0]
  return first && { label: fieldLabel(first.item), path: itemPath(first.list, first.item) }
}

export const measureFilterPath = (definition: WithSchema | undefined): string | undefined =>
  measureFilter(definition)?.path

/**
 * `Chest 4`, `Triceps 2.5`: each muscle group with its set count and its key (null for the groups
 * outside the catalogue), groups without a set count left out.
 */
export const muscleGroupEntries = (
  muscleGroups: MuscleGroupMeasures[],
): { label: string; muscle_group: MuscleGroupMeasures['muscle_group'] }[] =>
  muscleGroups.flatMap(({ measures, muscle_group, name }) =>
    measures.set_count === undefined
      ? []
      : [{ label: `${name} ${formatSetCount(measures.set_count)}`, muscle_group }],
  )
