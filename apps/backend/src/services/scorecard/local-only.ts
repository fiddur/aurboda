import type { ScorecardComputedArea, ScorecardRow, StoredMetricCatalog } from '@aurboda/api-spec'

import { isValidMetric } from '@aurboda/api-spec'

import { getCatalogMetric } from '../metric-catalog.ts'

/**
 * Whether a row reads something only this account has: a custom metric, or an exercise given by name. On
 * another server it would have no result, or another meaning.
 */
export const isLocalOnly = (row: ScorecardRow, catalog: StoredMetricCatalog): boolean =>
  [row.source, ...(row.paired_source ? [row.paired_source] : [])].some((source) =>
    source.type === 'record'
      ? source.exercise_key === undefined
      : !isValidMetric(source.metric) && !getCatalogMetric(catalog, source.metric),
  )

export const markLocalOnly = (
  areas: ScorecardComputedArea[],
  catalog: StoredMetricCatalog,
): ScorecardComputedArea[] =>
  areas.map((area) => ({
    ...area,
    rows: area.rows.map((row) => (isLocalOnly(row, catalog) ? { ...row, local_only: true } : row)),
  }))
