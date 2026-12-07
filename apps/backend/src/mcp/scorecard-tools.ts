import { scorecardDefinitionSchema, scorecardQuerySchema } from '@aurboda/api-spec'

import { createScorecardService, type ScorecardService } from '../services/scorecard/index.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

const SET_DESCRIPTION = [
  "Create or replace the user's fitness scorecard (one per user): a `name` and ordered `areas`, each with ordered `rows`.",
  'A row reads a result Aurboda already has and scores it against a `reference` (100 points = reasonably fit for that test): `source` is a metric (`pick` latest or best) or a strength record (`measure` e1rm, max_weight, max_time or max_reps of an exercise, by `exercise_key` from search_exercise_catalog or a logged `exercise_name`), within `window_months` (default 12).',
  '`paired_source` is the right side of a left/right test; the weaker side counts. A level gives `value`, or `female`/`male`, optionally `per` height (cm) or bodyweight (kg). `minimum` is only a mark; `zero_at` the value that scores 0.',
  'To start from a template, send its `name` and `areas` from list_scorecard_templates. Answers the computed scorecard.',
].join(' ')

export const registerScorecardTools = (
  server: McpServer,
  user: string,
  service: ScorecardService = createScorecardService(),
) => {
  server.tool(
    'get_scorecard',
    "Get the user's fitness scorecard evaluated at `at` (ISO 8601; defaults to now): each row's value read from existing metrics and strength sets, its points against the reference, each area's score and the overall fitness score. `scorecard` is null when the user has none (see set_scorecard); then `restorable` says whether restore_scorecard can bring a deleted one back.",
    { ...scorecardQuerySchema.shape },
    async ({ at }) => {
      const scorecard = await service.get(user, at === undefined ? undefined : new Date(at))
      return jsonResponse(
        scorecard ? { scorecard } : { restorable: await service.restorable(user), scorecard: null },
      )
    },
  )

  server.tool('set_scorecard', SET_DESCRIPTION, { ...scorecardDefinitionSchema.shape }, async (body) => {
    const result = await service.set(user, body)
    return result.success ? jsonResponse({ scorecard: result.data }) : errorResponse(result.error)
  })

  server.tool(
    'delete_scorecard',
    "Delete the user's fitness scorecard; restore_scorecard brings it back. The data its rows read is untouched.",
    {},
    async () => {
      const result = await service.remove(user)
      return result.success ? jsonResponse({ deleted: true }) : errorResponse(result.error)
    },
  )

  server.tool(
    'restore_scorecard',
    'Restore the most recently deleted fitness scorecard, when the user has no scorecard now.',
    {},
    async () => {
      const result = await service.restore(user)
      return result.success ? jsonResponse({ scorecard: result.data }) : errorResponse(result.error)
    },
  )

  server.tool(
    'list_scorecard_templates',
    "List the built-in fitness scorecard templates, such as the tests of Andy Galpin's fitness assessment. Its rows read data Aurboda already has; pass a template's `name` and `areas` to set_scorecard to use it.",
    {},
    async () => jsonResponse({ templates: service.templates() }),
  )
}
