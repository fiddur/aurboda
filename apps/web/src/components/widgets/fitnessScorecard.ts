import type {
  FitnessScorecardConfig,
  FitnessScorecardWidgetData,
  FitnessScorecardWidgetRow,
} from '@aurboda/api-spec'

import { valueText } from '../../pages/Fitness/fitnessModel'

export type FitnessScorecardCardConfig = Partial<FitnessScorecardConfig>

/** The card takes a metrics grid's full row when it lists areas or tests; the score alone fits half a row. */
export const fitnessScorecardTakesFullRow = (config: FitnessScorecardCardConfig): boolean =>
  (config.show ?? 'areas') !== 'score'

export const fitnessScorecardTitle = (
  config: FitnessScorecardCardConfig,
  data: FitnessScorecardWidgetData | null,
): string => config.title?.trim() || data?.name || 'Fitness scorecard'

export interface ScoreLine {
  areas: string
  score: string | null
}

export const scoreLine = (data: FitnessScorecardWidgetData): ScoreLine => ({
  areas: `${data.areas_scored} of ${data.areas_total} areas`,
  score: data.score === null ? null : String(data.score),
})

export interface AreaLine {
  id: string
  name: string
  score: string | null
  tests: TestLine[] | null
}

export type TestLine =
  | { id: string; kind: 'value'; name: string; points: string | null; value: string }
  | { id: string; kind: 'expired'; name: string }
  | { id: string; kind: 'empty'; name: string }

export const testLine = (row: FitnessScorecardWidgetRow): TestLine => {
  if (row.value !== undefined) {
    return {
      id: row.id,
      kind: 'value',
      name: row.name,
      points: row.points === undefined ? null : String(row.points),
      value: valueText(row.value, row.unit),
    }
  }
  return { id: row.id, kind: row.expired ? 'expired' : 'empty', name: row.name }
}

export const areaLines = (data: FitnessScorecardWidgetData): AreaLine[] =>
  (data.areas ?? []).map((area) => ({
    id: area.id,
    name: area.name,
    score: area.score === undefined ? null : String(area.score),
    tests: area.rows ? area.rows.map(testLine) : null,
  }))

export interface EmptyState {
  link: { href: string; text: string } | null
  text: string
}

export const emptyState = (owner: boolean): EmptyState =>
  owner
    ? { link: { href: '/fitness', text: 'Set one up' }, text: 'No scorecard yet.' }
    : { link: null, text: 'No scorecard.' }
