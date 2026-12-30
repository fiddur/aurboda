import {
  fitnessScoreMetrics,
  type Scorecard,
  type ScorecardArea,
  type ScorecardDefinition,
  type ScorecardRow,
  type ScorecardSource,
  type ScorecardTemplate,
  type StoredExerciseCatalog,
  type StoredMetricCatalog,
} from '@aurboda/api-spec'

import type { ScorecardRecord } from '../../db/index.ts'
import type { LoadedScorecard, ScorecardLoadDeps } from './load.ts'

import {
  deleteScorecard,
  getCustomMetricDefinitions,
  getScorecard,
  getTimeSeriesWithSource,
  getUserSettings,
  hasDeletedScorecard,
  restoreScorecard,
  saveScorecard,
} from '../../db/index.ts'
import { getExerciseByKey, loadExerciseCatalog } from '../exercise-catalog.ts'
import { loadMetricCatalog } from '../metric-catalog.ts'
import { loadSessions } from '../queries/muscle-group-history.ts'
import { loadScorecardInputs } from './load.ts'
import { markLocalOnly } from './local-only.ts'
import { computeScorecard } from './score.ts'
import { scorecardTemplates } from './templates.ts'

export type ScorecardResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; status: 400 | 404 | 409 }

export interface ScorecardStore {
  delete: (user: string) => Promise<boolean>
  get: (user: string) => Promise<ScorecardRecord | null>
  hasDeleted: (user: string) => Promise<boolean>
  restore: (user: string) => Promise<ScorecardRecord | null>
  save: (user: string, input: ScorecardDefinition) => Promise<ScorecardRecord>
}

export interface ScorecardServiceDeps {
  exerciseCatalog: () => StoredExerciseCatalog
  load: (user: string, areas: ScorecardArea[], at: Date, now: Date) => Promise<LoadedScorecard>
  metricCatalog: () => StoredMetricCatalog
  now: () => Date
  store: ScorecardStore
  templates: () => readonly ScorecardTemplate[]
}

export const NO_SCORECARD = 'No scorecard'

// Bound lazily, so a test that mocks the db module without these functions can still load this one.
export const defaultScorecardLoadDeps = (): ScorecardLoadDeps => ({
  getCustomMetricDefinitions: (...args) => getCustomMetricDefinitions(...args),
  getTimeSeriesWithSource: (...args) => getTimeSeriesWithSource(...args),
  getUserSettings: (...args) => getUserSettings(...args),
  loadSessions: (...args) => loadSessions(...args),
  metricCatalog: loadMetricCatalog,
})

export const defaultScorecardDeps = (): ScorecardServiceDeps => ({
  exerciseCatalog: loadExerciseCatalog,
  load: (user, areas, at, now) => loadScorecardInputs(user, areas, at, now, defaultScorecardLoadDeps()),
  metricCatalog: loadMetricCatalog,
  now: () => new Date(),
  store: {
    delete: (...args) => deleteScorecard(...args),
    get: (...args) => getScorecard(...args),
    hasDeleted: (...args) => hasDeletedScorecard(...args),
    restore: (...args) => restoreScorecard(...args),
    save: (...args) => saveScorecard(...args),
  },
  templates: () => scorecardTemplates,
})

const isFitnessScoreMetric = (metric: string): boolean =>
  (fitnessScoreMetrics as readonly string[]).includes(metric)

const sourcesOf = (row: ScorecardRow): ScorecardSource[] =>
  row.paired_source ? [row.source, row.paired_source] : [row.source]

const sourceError = (source: ScorecardSource, catalog: StoredExerciseCatalog): string | null => {
  if (source.type === 'metric') {
    return isFitnessScoreMetric(source.metric) ? 'a row cannot read the fitness score itself' : null
  }
  if (source.exercise_key !== undefined && !getExerciseByKey(catalog, source.exercise_key)) {
    return `unknown exercise catalogue key "${source.exercise_key}"`
  }
  return null
}

/** A zero point must be on the worse side of every fixed reference level, or a better value would score fewer points. */
const zeroAtError = ({ better, reference, zero_at }: ScorecardRow): string | null => {
  if (zero_at === undefined || !reference || reference.per !== undefined) return null
  const levels = [reference.value, reference.female, reference.male].filter((level) => level !== undefined)
  const worse = (level: number): boolean => (better === 'higher' ? zero_at < level : zero_at > level)
  return levels.every(worse)
    ? null
    : `zero_at must be ${better === 'higher' ? 'below' : 'above'} the reference`
}

const rowError = (row: ScorecardRow, catalog: StoredExerciseCatalog): string | null => {
  if (row.paired_source && row.paired_source.type !== row.source.type) {
    return 'paired_source must have the same type as source'
  }
  if (row.source.type === 'record' && row.better === 'lower') {
    return 'a strength record is always the highest, so better must be higher'
  }
  for (const source of sourcesOf(row)) {
    const error = sourceError(source, catalog)
    if (error) return error
  }
  if (row.remind_days_before !== undefined && row.remind_days_before >= row.window_months * 30) {
    return 'remind_days_before must be shorter than the window'
  }
  return zeroAtError(row)
}

/**
 * Why a definition cannot be saved, or null: duplicate ids, unknown catalogue keys, mismatched pairs, a row reading the
 * fitness score itself, a record row where lower is better, a reminder lead not shorter than the window, a zero point
 * on the better side of the reference.
 */
export const definitionError = (
  definition: ScorecardDefinition,
  catalog: StoredExerciseCatalog,
): string | null => {
  const areaIds = new Set<string>()
  const rowIds = new Set<string>()
  for (const area of definition.areas) {
    if (areaIds.has(area.id)) return `Duplicate area id "${area.id}"`
    areaIds.add(area.id)
    for (const row of area.rows) {
      if (rowIds.has(row.id)) return `Duplicate row id "${row.id}"`
      rowIds.add(row.id)
      const error = rowError(row, catalog)
      if (error) return `Row "${row.id}": ${error}`
    }
  }
  return null
}

const notFound = { error: NO_SCORECARD, status: 404, success: false } as const

export const createScorecardService = (deps: ScorecardServiceDeps = defaultScorecardDeps()) => {
  const compute = async (user: string, record: ScorecardRecord, at: Date): Promise<Scorecard> => {
    const loaded = await deps.load(user, record.areas, at, deps.now())
    const computed = computeScorecard(record, loaded.inputs, loaded.subjectAt(at), at, loaded.unitOf)
    return {
      ...computed,
      areas: markLocalOnly(computed.areas, deps.metricCatalog()),
      at: at.toISOString(),
      created_at: record.created_at.toISOString(),
      id: record.id,
      name: record.name,
      updated_at: record.updated_at.toISOString(),
    }
  }

  const get = async (user: string, at?: Date): Promise<Scorecard | null> => {
    const record = await deps.store.get(user)
    return record ? compute(user, record, at ?? deps.now()) : null
  }

  const set = async (user: string, definition: ScorecardDefinition): Promise<ScorecardResult<Scorecard>> => {
    const error = definitionError(definition, deps.exerciseCatalog())
    if (error) return { error, status: 400, success: false }
    const record = await deps.store.save(user, { areas: definition.areas, name: definition.name })
    return { data: await compute(user, record, deps.now()), success: true }
  }

  const remove = async (user: string): Promise<ScorecardResult<null>> =>
    (await deps.store.delete(user)) ? { data: null, success: true } : notFound

  const restore = async (user: string): Promise<ScorecardResult<Scorecard>> => {
    if (await deps.store.get(user)) {
      return { error: 'A scorecard exists; delete it before restoring', status: 409, success: false }
    }
    const record = await deps.store.restore(user)
    if (!record) return { error: 'No deleted scorecard', status: 404, success: false }
    return { data: await compute(user, record, deps.now()), success: true }
  }

  const restorable = async (user: string): Promise<boolean> =>
    !(await deps.store.get(user)) && (await deps.store.hasDeleted(user))

  const templates = (): ScorecardTemplate[] => [...deps.templates()]

  return { get, remove, restorable, restore, set, templates }
}

export type ScorecardService = ReturnType<typeof createScorecardService>
