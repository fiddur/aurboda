import { isValidMetric, scorecardDefinitionSchema } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { getExerciseByKey, loadExerciseCatalog } from '../exercise-catalog.ts'
import { getCatalogMetric, loadMetricCatalog } from '../metric-catalog.ts'
import { definitionError } from './index.ts'
import { scorecardTemplates } from './templates.ts'

const sources = scorecardTemplates.flatMap((t) =>
  t.areas.flatMap((a) => a.rows.flatMap((r) => (r.paired_source ? [r.source, r.paired_source] : [r.source]))),
)

describe('scorecard templates', () => {
  test.each(scorecardTemplates.map((t) => [t.id, t] as const))(
    '%s is a valid definition',
    (_id, template) => {
      const parsed = scorecardDefinitionSchema.parse({ areas: template.areas, name: template.name })
      expect(parsed.areas).toEqual(template.areas)
      expect(definitionError(parsed, loadExerciseCatalog())).toBeNull()
    },
  )

  test('every exercise_key is in the shipped exercise catalogue', () => {
    const catalog = loadExerciseCatalog()
    const keys = sources.flatMap((s) => (s.type === 'record' && s.exercise_key ? [s.exercise_key] : []))
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) expect(getExerciseByKey(catalog, key), key).toBeDefined()
  })

  test('every metric is built in or a metric catalogue name', () => {
    const catalog = loadMetricCatalog()
    const metrics = sources.flatMap((s) => (s.type === 'metric' ? [s.metric] : []))
    expect(metrics.length).toBeGreaterThan(0)
    for (const metric of metrics) {
      expect(isValidMetric(metric) || getCatalogMetric(catalog, metric) !== undefined, metric).toBe(true)
    }
  })

  test('ids are unique', () => {
    expect(new Set(scorecardTemplates.map((t) => t.id)).size).toBe(scorecardTemplates.length)
  })
})
