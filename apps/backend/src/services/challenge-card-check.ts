import type { ScorecardDefinition, StoredExerciseCatalog, StoredMetricCatalog } from '@aurboda/api-spec'

import { loadExerciseCatalog } from './exercise-catalog.ts'
import { loadMetricCatalog } from './metric-catalog.ts'
import { definitionError } from './scorecard/index.ts'
import { isLocalOnly } from './scorecard/local-only.ts'

/** Why a challenge cannot be scored on its card on every server, naming the tests; null when it can. */
export const challengeCardError = (
  { scorecard }: { scorecard?: ScorecardDefinition | null },
  catalogs: { exercises: () => StoredExerciseCatalog; metrics: () => StoredMetricCatalog } = {
    exercises: loadExerciseCatalog,
    metrics: loadMetricCatalog,
  },
): string | null => {
  if (!scorecard) return null
  const invalid = definitionError(scorecard, catalogs.exercises())
  if (invalid) return invalid
  const metrics = catalogs.metrics()
  const names = scorecard.areas
    .flatMap(({ rows }) => rows.filter((row) => isLocalOnly(row, metrics)))
    .map(({ name }) => name)
  return names.length === 0
    ? null
    : `A challenge can not include a test on a custom metric or an exercise given by name, which other members do not have: ${names.join(', ')}`
}
