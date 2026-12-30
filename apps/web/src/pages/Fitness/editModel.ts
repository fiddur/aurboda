import {
  activityMeasureUnits,
  type CustomMetricDefinition,
  getMetricUnit,
  type MetricCatalogEntry,
  type Scorecard,
  type ScorecardArea,
  type ScorecardComputedRow,
  type ScorecardDefinition,
  type ScorecardLevel,
  type ScorecardRecordMeasure,
  type ScorecardRow,
  type ScorecardSource,
  type ScorecardTemplate,
} from '@aurboda/api-spec'

import { getMetricDisplayName } from '../../utils/metricLabels'
import { formatSourceLabel } from '../../utils/sourceLabel'
import { valueText } from './fitnessModel'

const ROW_KEYS = [
  'id',
  'name',
  'source',
  'paired_source',
  'window_months',
  'better',
  'reference',
  'minimum',
  'zero_at',
] as const satisfies readonly (keyof ScorecardRow)[]

/** A row as defined: a computed row without its value, points and the rest the server adds. */
export const rowDefinition = (row: ScorecardComputedRow | ScorecardRow): ScorecardRow => {
  const out: Record<string, unknown> = {}
  for (const key of ROW_KEYS) {
    if (row[key] !== undefined) out[key] = row[key]
  }
  return out as ScorecardRow
}

export const definitionOf = (scorecard: Pick<Scorecard, 'areas' | 'name'>): ScorecardDefinition => ({
  areas: scorecard.areas.map((a) => ({ id: a.id, name: a.name, rows: a.rows.map(rowDefinition) })),
  name: scorecard.name,
})

const ID_MAX = 32

/** An id made from a name: lowercase, runs of other characters as `_`, trimmed, at most 32 long. */
export const slugId = (name: string, fallback: string): string => {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, ID_MAX)
    .replace(/_+$/, '')
  return slug || fallback
}

/** `slugId`, with `_2`, `_3`, … added while it is already used. */
export const uniqueId = (name: string, used: readonly string[], fallback: string): string => {
  const base = slugId(name, fallback)
  if (!used.includes(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}`
    if (!used.includes(candidate)) return candidate
  }
}

export const allRowIds = (definition: ScorecardDefinition): string[] =>
  definition.areas.flatMap((a) => a.rows.map((r) => r.id))

export const newAreaId = (definition: ScorecardDefinition, name: string): string =>
  uniqueId(
    name,
    definition.areas.map((a) => a.id),
    'area',
  )

/** `new` is taken by the route of the new-test page, `/fitness/test/new`. */
export const newTestId = (definition: ScorecardDefinition, name: string): string =>
  uniqueId(name, [...allRowIds(definition), 'new'], 'test')

const move = <T>(items: readonly T[], index: number, delta: -1 | 1): T[] => {
  const to = index + delta
  if (index < 0 || to < 0 || to >= items.length) return [...items]
  const next = [...items]
  ;[next[index], next[to]] = [next[to], next[index]]
  return next
}

const mapArea = (
  definition: ScorecardDefinition,
  areaId: string,
  fn: (area: ScorecardArea) => ScorecardArea,
): ScorecardDefinition => ({
  ...definition,
  areas: definition.areas.map((a) => (a.id === areaId ? fn(a) : a)),
})

export const renameScorecard = (definition: ScorecardDefinition, name: string): ScorecardDefinition => ({
  ...definition,
  name,
})

export const renameArea = (
  definition: ScorecardDefinition,
  areaId: string,
  name: string,
): ScorecardDefinition => mapArea(definition, areaId, (a) => ({ ...a, name }))

export const addArea = (definition: ScorecardDefinition, name: string): ScorecardDefinition => ({
  ...definition,
  areas: [...definition.areas, { id: newAreaId(definition, name), name, rows: [] }],
})

export const removeArea = (definition: ScorecardDefinition, areaId: string): ScorecardDefinition => ({
  ...definition,
  areas: definition.areas.filter((a) => a.id !== areaId),
})

export const moveArea = (
  definition: ScorecardDefinition,
  areaId: string,
  delta: -1 | 1,
): ScorecardDefinition => ({
  ...definition,
  areas: move(
    definition.areas,
    definition.areas.findIndex((a) => a.id === areaId),
    delta,
  ),
})

export const removeTest = (definition: ScorecardDefinition, rowId: string): ScorecardDefinition => ({
  ...definition,
  areas: definition.areas.map((a) => ({ ...a, rows: a.rows.filter((r) => r.id !== rowId) })),
})

export const moveTest = (
  definition: ScorecardDefinition,
  rowId: string,
  delta: -1 | 1,
): ScorecardDefinition => ({
  ...definition,
  areas: definition.areas.map((a) => ({
    ...a,
    rows: move(
      a.rows,
      a.rows.findIndex((r) => r.id === rowId),
      delta,
    ),
  })),
})

/** The definition with `row` in place of the row of its id, or added last to the area when it is new. */
export const putTest = (
  definition: ScorecardDefinition,
  areaId: string,
  row: ScorecardRow,
): ScorecardDefinition =>
  allRowIds(definition).includes(row.id)
    ? {
        ...definition,
        areas: definition.areas.map((a) => ({ ...a, rows: a.rows.map((r) => (r.id === row.id ? row : r)) })),
      }
    : mapArea(definition, areaId, (a) => ({ ...a, rows: [...a.rows, row] }))

export const findTest = (
  definition: Pick<ScorecardDefinition, 'areas'>,
  rowId: string,
): { areaId: string; row: ScorecardRow } | null => {
  for (const area of definition.areas) {
    const row = area.rows.find((r) => r.id === rowId)
    if (row) return { areaId: area.id, row: rowDefinition(row) }
  }
  return null
}

/** The test of a template with this id, for resetting a test to the template's levels. */
export const templateTest = (
  templates: readonly Pick<ScorecardTemplate, 'areas'>[],
  id: string,
): ScorecardRow | null =>
  templates.flatMap((t) => t.areas.flatMap((a) => a.rows)).find((r) => r.id === id) ?? null

export const MEASURE_LABELS: Record<ScorecardRecordMeasure, string> = {
  e1rm: 'Best estimated 1RM',
  max_reps: 'Most reps',
  max_time: 'Longest time',
  max_weight: 'Heaviest weight',
}

/** The exercise as shown: the catalogue name when known, else the key or the logged name. */
export const exerciseLabel = (
  source: Extract<ScorecardSource, { type: 'record' }>,
  exerciseNames: Readonly<Record<string, string>>,
): string =>
  source.exercise_key !== undefined
    ? (exerciseNames[source.exercise_key] ?? source.exercise_key)
    : (source.exercise_name ?? '')

/** How a summary names things: catalogue exercises, metrics and the row's unit. */
export interface SummaryNames {
  exerciseNames?: Readonly<Record<string, string>>
  metricName?: (metric: string) => string
  unit?: string
}

/**
 * A metric as the metric picker shows it: the built-in name, else the custom metric's description, else the
 * catalogue entry's display name, else the key.
 */
export const metricDisplayName = (
  metric: string,
  customMetrics: readonly Pick<CustomMetricDefinition, 'description' | 'name'>[],
  catalogEntries: readonly Pick<MetricCatalogEntry, 'display_name' | 'name'>[],
): string => {
  const builtin = getMetricDisplayName(metric)
  if (builtin !== metric) return builtin
  return (
    customMetrics.find((m) => m.name === metric)?.description ??
    catalogEntries.find((e) => e.name === metric)?.display_name ??
    metric
  )
}

/** The limit of a test to certain data sources, as members with other devices get no result on it. */
export const onlyFrom = (row: Pick<ScorecardRow, 'paired_source' | 'source'>): string | undefined => {
  const sources = [row.source, row.paired_source].flatMap((side) =>
    side?.type === 'metric' ? (side.sources ?? []) : [],
  )
  return sources.length === 0
    ? undefined
    : `only from ${[...new Set(sources)].map(formatSourceLabel).join(' or ')}`
}

const sourceText = (
  source: ScorecardSource,
  { window_months }: Pick<ScorecardRow, 'window_months'>,
  names: SummaryNames,
): string =>
  source.type === 'metric'
    ? `${(names.metricName ?? getMetricDisplayName)(source.metric)}, ${source.pick === 'best' ? `best of ${window_months} months` : 'latest'}`
    : `${MEASURE_LABELS[source.measure]} of ${exerciseLabel(source, names.exerciseNames ?? {})}`

const levelNumber = (n: number, per: ScorecardLevel['per'], unit: string | undefined): string => {
  if (per === 'height') return `${n} × your height`
  if (per === 'bodyweight') return `${n} × your bodyweight`
  return valueText(n, unit)
}

/** A level as written: "60 s", "61 cm for men, 52 cm for women", "1 × your height". */
export const levelText = (level: ScorecardLevel, unit?: string): string => {
  const num = (n: number) => levelNumber(n, level.per, unit)
  const bySex = [
    level.male === undefined ? null : `${num(level.male)} for men`,
    level.female === undefined ? null : `${num(level.female)} for women`,
  ].filter((p) => p !== null)
  if (bySex.length === 0) return level.value === undefined ? '' : num(level.value)
  const otherwise = level.value === undefined ? [] : [`${num(level.value)} otherwise`]
  return [...bySex, ...otherwise].join(', ')
}

/** "VO2 Max, latest · 100 points at 50 mL/kg/min for men, 30 mL/kg/min for women". */
export const testSummary = (row: ScorecardRow, names: SummaryNames = {}): string =>
  `${sourceText(row.source, row, names)}${row.paired_source ? ', left and right' : ''} · ${row.reference ? `100 points at ${levelText(row.reference, names.unit)}` : 'no level'}`

/**
 * Everything the points of a test follow from: both sides of a left/right test by name, and the level, which can depend
 * on the member: "Longest time of Dead Hang · 100 points at 1 × your bodyweight".
 */
export const testReads = (row: ScorecardRow, names: SummaryNames = {}): string => {
  const sources = [row.source, ...(row.paired_source ? [row.paired_source] : [])]
    .map((source) => sourceText(source, row, names))
    .join('; ')
  const level = row.reference && `100 points at ${levelText(row.reference, names.unit)}`
  return [sources, onlyFrom(row), level].filter((part) => part !== undefined).join(' · ')
}

/** The unit of a test that has not been computed, from its measure, the built-in metrics or the catalogue. */
export const sourceUnit = (
  source: ScorecardSource,
  catalogEntries: readonly Pick<MetricCatalogEntry, 'name' | 'unit'>[],
): string | undefined =>
  source.type === 'record'
    ? activityMeasureUnits[source.measure]
    : (getMetricUnit(source.metric, []) ?? catalogEntries.find(({ name }) => name === source.metric)?.unit)

/** The unit of each computed row that has one, by row id. */
export const unitsOf = (scorecard: Pick<Scorecard, 'areas'>): Record<string, string> =>
  Object.fromEntries(scorecard.areas.flatMap((a) => a.rows.flatMap((r) => (r.unit ? [[r.id, r.unit]] : []))))

/** The catalogue keys the record sources of a definition name, each once. */
export const exerciseKeysOf = (definition: Pick<ScorecardDefinition, 'areas'>): string[] => [
  ...new Set(
    definition.areas.flatMap((a) =>
      a.rows.flatMap((r) =>
        [r.source, r.paired_source].flatMap((s) =>
          s?.type === 'record' && s.exercise_key !== undefined ? [s.exercise_key] : [],
        ),
      ),
    ),
  ),
]
