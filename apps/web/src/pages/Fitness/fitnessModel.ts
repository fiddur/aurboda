import {
  SCORECARD_AREA_POINTS_CAP,
  type Scorecard,
  type ScorecardComputedRow,
  type ScorecardMissing,
  type ScorecardTemplate,
} from '@aurboda/api-spec'
import { isSameDay } from 'date-fns'

import { formatDay } from '../../components/RecordCard'
import { formatSetCount } from '../../utils/measures'

/** The points bar runs from 0 to this many points. */
export const BAR_MAX_POINTS = 150

/** A unit as shown next to a value: `sec` as "s", none when empty. */
export const unitLabel = (unit: string | undefined): string | undefined =>
  unit === 'sec' ? 's' : unit || undefined

/** A number with at most one decimal and no trailing zero, and its unit when there is one. */
export const valueText = (value: number, unit: string | undefined): string => {
  const label = unitLabel(unit)
  return label ? `${formatSetCount(value)} ${label}` : formatSetCount(value)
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

export const rowActions = (row: ScorecardComputedRow): RowAction[] => {
  if (row.source.type === 'record') return [{ href: LOG_STRENGTH_HREF, label: 'Log' }]
  if (row.paired_source?.type === 'metric') {
    return [
      { href: addMetricHref(row.source.metric), label: 'Add left' },
      { href: addMetricHref(row.paired_source.metric), label: 'Add right' },
    ]
  }
  return [{ href: addMetricHref(row.source.metric), label: 'Add' }]
}

export const rowNameHref = (row: ScorecardComputedRow): string | null =>
  row.source.type === 'metric' ? `/metric/${encodeURIComponent(row.source.metric)}` : null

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

export const sidesLine = (row: ScorecardComputedRow): string | null => {
  if (!row.sides || row.sides.length === 0) return null
  const sides = row.sides.map(
    (s) => `${s.side === 'left' ? 'Left' : 'Right'} ${valueText(s.value, row.unit)}`,
  )
  const apart =
    row.side_difference_percent === undefined
      ? []
      : [`${formatSetCount(row.side_difference_percent)} % apart`]
  return [...sides, ...apart].join(' · ')
}

export interface PointsPill {
  text: string
  warning: boolean
}

export type RowView =
  | {
      bar: BarView | null
      kind: 'value'
      line: string
      pill: PointsPill | null
      sides: string | null
      value: string
    }
  | { kind: 'expired'; line: string; value: string }
  | { actions: RowAction[]; kind: 'empty'; line: string }

/** What a row shows: its value and points, the result that left, or what to add and what scores 100. */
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
      bar: rowBar(row),
      kind: 'value',
      line: parts.filter((p) => p !== null).join(' · '),
      pill:
        row.points === undefined ? null : { text: String(row.points), warning: row.below_minimum === true },
      sides: sidesLine(row),
      value: valueText(row.value, row.unit),
    }
  }
  if (row.expired) {
    return {
      kind: 'expired',
      line: `${dayLabel(row.expired.at, now)} · left the ${row.window_months} months`,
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
