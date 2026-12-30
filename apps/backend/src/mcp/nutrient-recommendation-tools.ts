import { nutrientPeriodSummaryQuerySchema, setNutrientRecommendationToolSchema } from '@aurboda/api-spec'

import {
  clearUserNutrientRecommendation,
  getEffectiveRecommendations,
  setUserNutrientRecommendation,
} from '../services/nutrient-recommendations.ts'
import { getMealPeriodSummary } from '../services/queries/meal-period-summary.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'
import { toolErrorMessage } from './tool-errors.ts'

export const registerNutrientRecommendationTools = (server: McpServer, user: string) => {
  server.tool(
    'get_nutrient_recommendations',
    'List effective nutrient recommendation ranges for the user — central NNR2023 defaults merged with any per-user override (source field tells you which won).',
    {},
    async () => {
      const recommendations = await getEffectiveRecommendations(user)
      return jsonResponse({ recommendations, success: true })
    },
  )

  server.tool(
    'set_nutrient_recommendation',
    `Set your own recommended range for a nutrient, or go back to the central default with \`reset: true\`.
- A bound given as \`null\` suppresses the central default for that bound; both as null suppress the recommendation entirely (the nutrient is still measured but no range is shown).
- reset: removes your own range. The central default applies again, or no recommendation if there is none. Answers \`cleared\`, false when you had no range of your own.`,
    { ...setNutrientRecommendationToolSchema.shape },
    async ({ nutrient_name, reset, ...bounds }) => {
      if (reset) {
        const untaken = untakenParameters('reset', bounds, [])
        if (untaken) return errorResponse(untaken)
        const { cleared, effective } = await clearUserNutrientRecommendation(user, nutrient_name)
        return jsonResponse({ cleared, data: effective, success: true })
      }
      const { recommended_high, recommended_low } = bounds
      if (recommended_high === undefined && recommended_low === undefined) {
        return errorResponse('Give recommended_low, recommended_high or both; use reset: true to revert')
      }
      try {
        const effective = await setUserNutrientRecommendation(user, nutrient_name, {
          ...(recommended_low !== undefined ? { recommended_low } : {}),
          ...(recommended_high !== undefined ? { recommended_high } : {}),
        })
        return jsonResponse({ data: effective, success: true })
      } catch (err) {
        return errorResponse(
          toolErrorMessage('set_nutrient_recommendation', err, 'Failed to upsert nutrient recommendation'),
        )
      }
    },
  )

  server.tool(
    'query_meals_period_summary',
    [
      'Return daily-averaged nutrient intake across a date range (inclusive), plus averaged daily calories_total burn when available.',
      'For each nutrient: avg = mean across days that have any meal (so sparse logs are not dragged toward zero), days_with_data, and total. calories_burned is null when no calories_total metric exists in the window.',
    ].join(' '),
    { ...nutrientPeriodSummaryQuerySchema.shape },
    async ({ start, end, tz, count_only_completed }) => {
      const data = await getMealPeriodSummary(user, { count_only_completed, end, start, tz })
      return jsonResponse({ data, success: true })
    },
  )
}
