import {
  type MetricCatalogEntry,
  SCORECARD_AREA_POINTS_CAP,
  type Scorecard,
  type ScorecardComputedRow,
  type ScorecardMissing,
  type ScorecardRecordSource,
  type ScorecardSide,
  type ScorecardTemplate,
} from '@aurboda/api-spec'
import { isSameDay } from 'date-fns'

import { formatDay } from '../../components/RecordCard'
import { formatOneDecimal } from '../../utils/measures'
import { type MetricHowTo, metricHowTo } from '../MetricMeta/howTo'

export const BAR_MAX_POINTS = 150

/** A unit as shown next to a value: `sec` as "s", none when empty or `score`. */
export const unitLabel = (unit: string | undefined): string | undefined =>
  unit === 'sec' ? 's' : unit === 'score' ? undefined : unit || undefined

/** A number with at most one decimal and no trailing zero, and its unit when there is one. */
export const valueText = (value: number, unit: string | undefined): string => {
  const label = unitLabel(unit)
  return label ? `${formatOneDecimal(value)} ${label}` : formatOneDecimal(value)
}

/** "Today", else the day as the app writes it elsewhere ("26 Nov 2026"). */
export const dayLabel = (iso: string, now: Date): string =>
  isSameDay(new Date(iso), now) ? 'Today' : formatDay(iso)

export const hasTests = (scorecard: Pick<Scorecard, 'areas'>): boolean =>
  scorecard.areas.some((a) => a.rows.length > 0)

export interface ScoreSummary {
  detail: string
  label: string
  value: string | null
}

export const scoreSummary = (scorecard: Pick<Scorecard, 'areas_scored' | 'areas_total' | 'score'>) => {
  if (scorecard.score === null) {
    return {
      detail: 'Add a result to any test below and its area gets a score.',
      label: 'No score yet',
      value: null,
    } satisfies ScoreSummary
  }
  const areas = scorecard.areas_scored === 1 ? 'area that has' : 'areas that have'
  return {
    detail: `The mean of the ${scorecard.areas_scored} ${areas} a score, of ${scorecard.areas_total}. Each test counts with at most ${SCORECARD_AREA_POINTS_CAP}.`,
    label: 'Fitness score',
    value: String(scorecard.score),
  } satisfies ScoreSummary
}

export const areaScoreLabel = (score: number | undefined): string =>
  score === undefined ? 'no score yet' : String(score)

/** "A", "A and B", "A, B and C". */
export const joinNames = (names: string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

const tests = (n: number): string => `${n} ${n === 1 ? 'test' : 'tests'}`

export interface MissingNotice {
  href: string
  link: string
  rest: string
}

const MISSING_ORDER: ScorecardMissing[] = ['sex', 'height', 'bodyweight']

const MISSING_LINKS: Record<ScorecardMissing, { href: string; link: string }> = {
  bodyweight: { href: '/add?tab=metric&metric=weight', link: 'Add your weight' },
  height: { href: '/add?tab=metric&metric=height', link: 'Add your height' },
  sex: { href: '/settings', link: 'Set your sex in Settings' },
}

const allRows = (scorecard: Pick<Scorecard, 'areas'>): ScorecardComputedRow[] =>
  scorecard.areas.flatMap((a) => a.rows)

/** One notice per thing the levels need and the user has not given, with how many tests it holds back. */
export const missingNotices = (scorecard: Pick<Scorecard, 'areas'>): MissingNotice[] =>
  MISSING_ORDER.flatMap((kind) => {
    const count = allRows(scorecard).filter((r) => r.missing?.includes(kind)).length
    return count === 0 ? [] : [{ ...MISSING_LINKS[kind], rest: ` to score ${tests(count)}.` }]
  })

const hasExpiredOnly = (row: ScorecardComputedRow): boolean =>
  row.expired !== undefined && row.value === undefined

/** The sentence about results that no longer count, or null when none left. */
export const leftNotice = (scorecard: Pick<Scorecard, 'areas'>): string | null => {
  const names = allRows(scorecard)
    .filter(hasExpiredOnly)
    .map((r) => r.name)
  if (names.length === 0) return null
  return `${joinNames(names)} left the score: the last result is older than the test looks back. A new result brings it back.`
}

export interface BarTick {
  kind: 'minimum' | 'reference'
  label: string
  percent: number
}

export interface BarView {
  fillPercent: number
  ticks: BarTick[]
}

const barPercent = (points: number): number =>
  (Math.min(Math.max(points, 0), BAR_MAX_POINTS) / BAR_MAX_POINTS) * 100

export const rowBar = (row: ScorecardComputedRow): BarView | null => {
  if (row.points === undefined) return null
  const ticks: BarTick[] = []
  if (row.reference_value !== undefined) {
    ticks.push({
      kind: 'reference',
      label: valueText(row.reference_value, row.unit),
      percent: barPercent(100),
    })
  }
  if (row.minimum_points !== undefined && row.minimum_value !== undefined) {
    ticks.push({
      kind: 'minimum',
      label: valueText(row.minimum_value, row.unit),
      percent: barPercent(row.minimum_points),
    })
  }
  return { fillPercent: barPercent(row.points), ticks }
}

export interface RowAction {
  href: string
  label: string
}

export const addMetricHref = (metric: string): string =>
  `/add?tab=metric&metric=${encodeURIComponent(metric)}`

export const LOG_STRENGTH_HREF = '/strength/workouts'

/** The hold page of a record source's exercise, with the goal when there is one. */
export const holdHref = (source: ScorecardRecordSource, goal: number | undefined): string => {
  const params = new URLSearchParams()
  if (source.exercise_key !== undefined) params.set('exercise_key', source.exercise_key)
  else if (source.exercise_name !== undefined) params.set('exercise', source.exercise_name)
  if (goal !== undefined && goal >= 1) params.set('goal', String(Math.round(goal)))
  return `/strength/hold?${params.toString()}`
}

/** Time it for a timed test (the longest hold): one per side of a left/right test, the reference as the goal. */
const holdActions = (row: ScorecardComputedRow): RowAction[] => {
  if (row.source.type !== 'record' || row.source.measure !== 'max_time') return []
  if (row.paired_source?.type === 'record') {
    return [
      { href: holdHref(row.source, row.reference_value), label: 'Time it left' },
      { href: holdHref(row.paired_source, row.reference_value), label: 'Time it right' },
    ]
  }
  return [{ href: holdHref(row.source, row.reference_value), label: 'Time it' }]
}

export const rowActions = (row: ScorecardComputedRow): RowAction[] => {
  if (row.source.type === 'record') return [{ href: LOG_STRENGTH_HREF, label: 'Log' }, ...holdActions(row)]
  if (row.paired_source?.type === 'metric') {
    return [
      { href: addMetricHref(row.source.metric), label: 'Add left' },
      { href: addMetricHref(row.paired_source.metric), label: 'Add right' },
    ]
  }
  return [{ href: addMetricHref(row.source.metric), label: 'Add' }]
}

const metricHref = (metric: string): string => `/metric/${encodeURIComponent(metric)}`

export const rowNameHref = (row: ScorecardComputedRow): string | null =>
  row.source.type === 'metric' && !row.paired_source ? metricHref(row.source.metric) : null

const pickPart = (row: ScorecardComputedRow): string =>
  row.source.type === 'metric' && row.source.pick === 'latest'
    ? 'latest'
    : `best of ${row.window_months} months`

const countsTo = (row: ScorecardComputedRow): string | null =>
  pickPart(row) !== 'latest' && row.expires_at ? `counts to ${formatDay(row.expires_at)}` : null

const levelLine = (row: ScorecardComputedRow): string => {
  if (row.reference_value === undefined) return 'No level to compare with'
  const minimum = row.minimum_value === undefined ? '' : `, minimum ${valueText(row.minimum_value, row.unit)}`
  return `100 points at ${valueText(row.reference_value, row.unit)}${minimum}`
}

export interface SideView {
  href: string | null
  text: string
}

export interface SidesView {
  apart: string | null
  sides: SideView[]
}

const sideSource = (row: ScorecardComputedRow, side: ScorecardSide['side']) =>
  side === 'left' ? row.source : row.paired_source

/**
 * Both sides of a left/right test, each linking to its metric; a side without a result in the window
 * says so. A row whose result has left the window names the sides only, as links to their history.
 */
export const rowSides = (row: ScorecardComputedRow, withValues = true): SidesView | null => {
  if (!row.paired_source) return null
  const sides = (['left', 'right'] as const).map((side): SideView => {
    const source = sideSource(row, side)
    const result = row.sides?.find((s) => s.side === side)
    const label = side === 'left' ? 'Left' : 'Right'
    return {
      href: source?.type === 'metric' ? metricHref(source.metric) : null,
      text: withValues ? `${label} ${result ? valueText(result.value, row.unit) : 'no result'}` : label,
    }
  })
  const apart =
    row.side_difference_percent === undefined
      ? null
      : `${formatOneDecimal(row.side_difference_percent)} % apart`
  return { apart, sides }
}

export interface PointsPill {
  text: string
  warning: boolean
}

export type RowView =
  | {
      actions: RowAction[]
      bar: BarView | null
      kind: 'value'
      line: string
      pill: PointsPill | null
      sides: SidesView | null
      value: string
    }
  | { actions: RowAction[]; kind: 'expired'; line: string; sides: SidesView | null; value: string }
  | { actions: RowAction[]; kind: 'empty'; line: string }

/**
 * What a row shows: its value and points, the result that left, or what scores 100; and in every case
 * how to add a result, so a second side or a retest can be added to a row that already has one.
 */
export const rowView = (row: ScorecardComputedRow, now: Date): RowView => {
  if (row.value !== undefined) {
    const parts = [
      row.at ? dayLabel(row.at, now) : null,
      pickPart(row),
      countsTo(row),
      row.points !== undefined && row.points > SCORECARD_AREA_POINTS_CAP
        ? `counts as ${SCORECARD_AREA_POINTS_CAP}`
        : null,
      row.below_minimum && row.minimum_value !== undefined
        ? `below the minimum of ${valueText(row.minimum_value, row.unit)}`
        : null,
    ]
    return {
      actions: rowActions(row),
      bar: rowBar(row),
      kind: 'value',
      line: parts.filter((p) => p !== null).join(' · '),
      pill:
        row.points === undefined ? null : { text: String(row.points), warning: row.below_minimum === true },
      sides: rowSides(row),
      value: valueText(row.value, row.unit),
    }
  }
  if (row.expired) {
    return {
      actions: rowActions(row),
      kind: 'expired',
      line: `${dayLabel(row.expired.at, now)} · left the ${row.window_months} months`,
      sides: rowSides(row, false),
      value: valueText(row.expired.value, row.unit),
    }
  }
  return { actions: rowActions(row), kind: 'empty', line: levelLine(row) }
}

export interface TemplateArea {
  name: string
  tests: string
}

export const templateAreas = (template: Pick<ScorecardTemplate, 'areas'>): TemplateArea[] =>
  template.areas.map((a) => ({ name: a.name, tests: a.rows.map((r) => r.name).join(', ') }))

export interface RowHowTo extends MetricHowTo {
  mirrored: boolean
}

const swapSides = (metric: string): string =>
  metric.replaceAll(
    /(^|_)(left|right)(?=_|$)/g,
    (_, before: string, side: string) => before + (side === 'left' ? 'right' : 'left'),
  )

const isRightSide = (metric: string): boolean => /(^|_)right(?=_|$)/.test(metric)

const leftAndRight = (source: string, paired: string | undefined): { left: string; right?: string } =>
  paired !== undefined && isRightSide(source) && paired === swapSides(source)
    ? { left: paired, right: source }
    : { left: source, right: paired }

export const rowHowTo = (row: ScorecardComputedRow, entries: MetricCatalogEntry[]): RowHowTo | null => {
  if (row.source.type !== 'metric') return null
  const { left, right } = leftAndRight(
    row.source.metric,
    row.paired_source?.type === 'metric' ? row.paired_source.metric : undefined,
  )
  const leftHowTo = metricHowTo(entries, left)
  if (leftHowTo) return { ...leftHowTo, mirrored: right !== undefined && swapSides(left) === right }
  const rightHowTo = right === undefined ? null : metricHowTo(entries, right)
  return rightHowTo && { ...rightHowTo, mirrored: false }
}
