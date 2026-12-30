import { type ScorecardDefinition, scorecardDefinitionSchema } from '@aurboda/api-spec'

import type { ScorecardRecord } from '../db/index.ts'

import { loadExerciseCatalog } from '../services/exercise-catalog.ts'
import { loadMetricCatalog } from '../services/metric-catalog.ts'
import { createScorecardService, type ScorecardStore } from '../services/scorecard/index.ts'

export const SCORECARD_NOW = new Date('2026-06-15T12:00:00Z')

export const memoryScorecardStore = (): ScorecardStore => {
  const rows: (ScorecardRecord & { deleted: number | null })[] = []
  let n = 0
  const live = () => rows.filter((r) => r.deleted === null).at(-1) ?? null
  const strip = ({ deleted: _, ...record }: ScorecardRecord & { deleted: number | null }) => record
  return {
    delete: async () => {
      const current = live()
      if (!current) return false
      n += 1
      current.deleted = n
      return true
    },
    get: async () => {
      const current = live()
      return current ? strip(current) : null
    },
    hasDeleted: async () => rows.some((r) => r.deleted !== null),
    restore: async () => {
      if (live()) return null
      const last = rows.filter((r) => r.deleted !== null).toSorted((a, b) => b.deleted! - a.deleted!)[0]
      if (!last) return null
      last.deleted = null
      return strip(last)
    },
    save: async (_user, input) => {
      const current = live()
      if (current) {
        Object.assign(current, input)
        return strip(current)
      }
      n += 1
      const at = new Date(Date.UTC(2026, 5, 1, 0, n))
      const record = {
        ...input,
        created_at: at,
        deleted: null,
        id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        updated_at: at,
      }
      rows.push(record)
      return strip(record)
    },
  }
}

export const fakeScorecardService = (store: ScorecardStore = memoryScorecardStore()) =>
  createScorecardService({
    exerciseCatalog: loadExerciseCatalog,
    load: async () => ({
      inputs: {
        metrics: new Map([
          ['vo2_max', [{ source: 'manual', time: new Date('2026-05-01T00:00:00Z'), value: 45 }]],
        ]),
        records: new Map(),
      },
      subjectAt: () => ({ sex: 'male' }),
      unitOf: () => 'mL/kg/min',
    }),
    metricCatalog: loadMetricCatalog,
    now: () => SCORECARD_NOW,
    store,
    templates: () => [],
  })

export const definition = (overrides: Record<string, unknown> = {}): ScorecardDefinition =>
  scorecardDefinitionSchema.parse({
    areas: [
      {
        id: 'aerobic',
        name: 'Aerobic',
        rows: [
          {
            id: 'vo2',
            name: 'VO2 max',
            reference: { female: 30, male: 50 },
            source: { metric: 'vo2_max', type: 'metric' },
          },
        ],
      },
    ],
    name: 'Mine',
    ...overrides,
  })
