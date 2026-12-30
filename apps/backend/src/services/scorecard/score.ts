import {
  type BiologicalSex,
  SCORECARD_AREA_POINTS_CAP,
  SCORECARD_MAX_POINTS,
  type ScorecardArea,
  type ScorecardComputedArea,
  type ScorecardComputedRow,
  type ScorecardLevel,
  type ScorecardMissing,
  type ScorecardRow,
  type ScorecardSide,
} from '@aurboda/api-spec'

import { type Better, type ScorecardInputs, sourceValue, type SourceValue } from './values.ts'

/** What a level may be relative to, at the moment scored. */
export interface ScorecardSubject {
  bodyweight_kg?: number
  height_cm?: number
  sex?: BiologicalSex
}

export interface ResolvedLevel {
  missing: ScorecardMissing[]
  value?: number
}

/** A level as a number: by sex where given and known, else `value`; times height (cm) or bodyweight (kg) for `per`. */
export const resolveLevel = (level: ScorecardLevel, subject: ScorecardSubject): ResolvedLevel => {
  const bySex = subject.sex === undefined ? undefined : level[subject.sex]
  const base = bySex ?? level.value
  const missing: ScorecardMissing[] = []
  if (
    base === undefined &&
    subject.sex === undefined &&
    (level.female !== undefined || level.male !== undefined)
  ) {
    missing.push('sex')
  }
  const factor =
    level.per === 'height' ? subject.height_cm : level.per === 'bodyweight' ? subject.bodyweight_kg : 1
  if (factor === undefined) missing.push(level.per as 'height' | 'bodyweight')
  return base === undefined || factor === undefined ? { missing } : { missing, value: base * factor }
}

const clamp = (v: number): number => Math.min(SCORECARD_MAX_POINTS, Math.max(0, v))

/** Points for a value against a resolved reference: 100 at the reference, clamped to 0..200 and whole. */
export const pointsFor = (
  value: number,
  reference: number,
  better: Better,
  zeroAt: number | undefined,
): number | undefined => {
  if (zeroAt !== undefined) {
    if (reference === zeroAt) return undefined
    return Math.round(clamp((100 * (value - zeroAt)) / (reference - zeroAt)))
  }
  if (better === 'higher') return reference > 0 ? Math.round(clamp((100 * value) / reference)) : undefined
  return value <= 0 ? SCORECARD_MAX_POINTS : Math.round(clamp((100 * reference) / value))
}

const round = (v: number, decimals: number): number => {
  const f = 10 ** decimals
  return Math.round(v * f) / f
}

/** Of two values, the worse one: what a paired row is worth. */
export const weaker = (a: number, b: number, better: Better): number =>
  better === 'higher' ? Math.min(a, b) : Math.max(a, b)

interface RowValue {
  main: SourceValue
  sides?: ScorecardSide[]
  side_difference_percent?: number
}

const sideOf = (side: ScorecardSide['side'], v: SourceValue): ScorecardSide[] =>
  v.value === undefined || v.at === undefined || v.expires_at === undefined
    ? []
    : [{ at: v.at.toISOString(), expires_at: v.expires_at.toISOString(), side, value: v.value }]

const differencePercent = (left: number, right: number): number | undefined =>
  left > 0 && right > 0 ? round((Math.abs(left - right) / Math.max(left, right)) * 100, 1) : undefined

/** Of two sides, the weaker value; with only one, that one. Expired results are compared the same way. */
const pairValue = (left: SourceValue, right: SourceValue, better: Better): RowValue => {
  const sides = [...sideOf('left', left), ...sideOf('right', right)]
  if (left.value !== undefined && right.value !== undefined) {
    const main = weaker(left.value, right.value, better) === left.value ? left : right
    const percent = differencePercent(left.value, right.value)
    return { main, sides, ...(percent !== undefined && { side_difference_percent: percent }) }
  }
  if (left.value !== undefined) return { main: left, sides }
  if (right.value !== undefined) return { main: right, sides }
  const expired =
    left.expired && right.expired
      ? weaker(left.expired.value, right.expired.value, better) === left.expired.value
        ? left.expired
        : right.expired
      : (left.expired ?? right.expired)
  return { main: expired ? { expired } : {} }
}

const rowValue = (row: ScorecardRow, inputs: ScorecardInputs, at: Date): RowValue => {
  const left = sourceValue(row.source, row.better, row.window_months, inputs, at)
  if (!row.paired_source) return { main: left }
  return pairValue(
    left,
    sourceValue(row.paired_source, row.better, row.window_months, inputs, at),
    row.better,
  )
}

export type UnitOf = (row: ScorecardRow) => string | undefined

const valueFields = ({ main, sides, side_difference_percent }: RowValue): Partial<ScorecardComputedRow> => ({
  ...(main.value !== undefined && { value: main.value }),
  ...(main.at && { at: main.at.toISOString() }),
  ...(main.expires_at && { expires_at: main.expires_at.toISOString() }),
  ...(main.expired && { expired: { at: main.expired.at.toISOString(), value: main.expired.value } }),
  ...(sides && sides.length > 0 && { sides }),
  ...(side_difference_percent !== undefined && { side_difference_percent }),
})

const isBelow = (value: number, minimum: number, better: Better): boolean =>
  better === 'higher' ? value < minimum : value > minimum

const levelFields = (
  row: ScorecardRow,
  value: number | undefined,
  subject: ScorecardSubject,
): Partial<ScorecardComputedRow> => {
  const reference = row.reference ? resolveLevel(row.reference, subject) : { missing: [] }
  const minimum = row.minimum ? resolveLevel(row.minimum, subject) : { missing: [] }
  const missing = [...new Set([...reference.missing, ...minimum.missing])]
  const points =
    value !== undefined && reference.value !== undefined
      ? pointsFor(value, reference.value, row.better, row.zero_at)
      : undefined
  const minimumPoints =
    minimum.value !== undefined && reference.value !== undefined
      ? pointsFor(minimum.value, reference.value, row.better, row.zero_at)
      : undefined
  const below =
    value !== undefined && minimum.value !== undefined && isBelow(value, minimum.value, row.better)
  return {
    ...(reference.value !== undefined && { reference_value: round(reference.value, 2) }),
    ...(minimum.value !== undefined && { minimum_value: round(minimum.value, 2) }),
    ...(minimumPoints !== undefined && { minimum_points: minimumPoints }),
    ...(below && { below_minimum: true }),
    ...(points !== undefined && { points }),
    ...(missing.length > 0 && { missing }),
  }
}

export const computeRow = (
  row: ScorecardRow,
  inputs: ScorecardInputs,
  subject: ScorecardSubject,
  at: Date,
  unitOf: UnitOf = () => undefined,
): ScorecardComputedRow => {
  const value = rowValue(row, inputs, at)
  const unit = unitOf(row)
  return {
    ...row,
    ...valueFields(value),
    ...(unit !== undefined && { unit }),
    ...levelFields(row, value.main.value, subject),
  }
}

const mean = (values: number[]): number | undefined =>
  values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : undefined

/** The mean of the rows' points, each capped at 125; undefined when no row has points. */
export const areaScore = (rows: ScorecardComputedRow[]): number | undefined =>
  mean(rows.flatMap((r) => (r.points === undefined ? [] : [Math.min(r.points, SCORECARD_AREA_POINTS_CAP)])))

export interface ComputedScorecard {
  areas: ScorecardComputedArea[]
  areas_scored: number
  areas_total: number
  score: number | null
}

export const computeScorecard = (
  definition: { areas: ScorecardArea[] },
  inputs: ScorecardInputs,
  subject: ScorecardSubject,
  at: Date,
  unitOf: UnitOf = () => undefined,
): ComputedScorecard => {
  const scored = definition.areas.map((area) => {
    const rows = area.rows.map((row) => computeRow(row, inputs, subject, at, unitOf))
    return { area, rows, score: areaScore(rows) }
  })
  const areaScores = scored.flatMap((a) => (a.score === undefined ? [] : [a.score]))
  const overall = mean(areaScores)
  return {
    areas: scored.map(({ area, rows, score }) => ({
      id: area.id,
      name: area.name,
      rows,
      ...(score !== undefined && { score: Math.round(score) }),
    })),
    areas_scored: areaScores.length,
    areas_total: definition.areas.filter((a) => a.rows.length > 0).length,
    score: overall === undefined ? null : Math.round(overall),
  }
}
