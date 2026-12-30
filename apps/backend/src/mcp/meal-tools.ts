import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  addMealBodySchema,
  type FrequentFoodKind,
  frequentFoodItemsQuerySchema,
  frequentMealsQuerySchema,
  importCronometerBodySchema,
  mealsQuerySchema,
  queryFrequentFoodsToolSchema,
  tzSchema,
  updateMealBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { importCronometer } from '../services/cronometer-import.ts'
import {
  addMeal,
  deleteMealById,
  getMeal,
  queryFrequentFoodItems,
  queryFrequentMeals,
  queryMeals,
  updateMealById,
} from '../services/meals.ts'
import {
  errorResponse,
  jsonResponse,
  type McpServer,
  parameterError,
  schemaMessage,
  tzJsonResponse,
} from './helpers.ts'

type FrequentFoodsParams = Omit<z.output<typeof queryFrequentFoodsToolSchema>, 'kind'>

export const registerMealTools = (server: McpServer, user: string) => {
  server.tool(
    'add_meal',
    [
      'Add a meal record. Each item in `food_items` should reference a canonical food via `food_item_id` (preferred — found via search_food_items) so the backend can scale nutrient values from the canonical record. Pass `quantity` in the canonical `default_unit` for accurate scaling; mismatched units skip scaling and use raw values.',
      "If `food_item_id` is omitted, the backend matches by exact `name` first (in both the user's items and the central library) and falls back to creating a new per-user item — so always prefer `food_item_id` when you have one.",
      'Top-level macros (calories/protein/carbs/fat/fiber) and `micros` are optional overrides for the meal as a whole. If omitted, the backend computes meal totals from the food_items snapshots.',
    ].join(' '),
    { ...addMealBodySchema.shape, tz: tzSchema },
    async ({ tz, ...params }) => {
      const result = await addMeal(user, { ...params })
      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'import_cronometer',
    "Import meals from a Cronometer CSV export given as text: servings_csv is the Food & Recipe Entries export (servings.csv), daily_summary_csv optionally the Daily Nutrition export (dailysummary.csv), whose Completed days are marked as completely logged. The foods of one diary group on one day become one meal (source cronometer) at 07:00 for Breakfast, 12:00 for Lunch, 15:00 for Snacks, 18:00 for Dinner and 12:00 for other groups, in the user's time zone, with macros and micronutrients summed from its foods; each food is matched or added by name as add_meal does. Importing an export again replaces the meals it imported before. Rows without a day or food name, and meals that cannot be stored, are listed in errors; the rest import.",
    { ...importCronometerBodySchema.shape },
    async (params) => {
      const result = await importCronometer(user, params)
      if ('error' in result) return errorResponse(result.error)
      return jsonResponse({ data: result.data, success: true })
    },
  )

  server.tool(
    'query_meals',
    'Query meals for a date range, optionally filtered by meal type. `minimum_fields` on a meal and on its food items names the nutrients whose value is a minimum ("at least").',
    { ...mealsQuerySchema.shape, tz: tzSchema },
    async ({ tz, ...params }) => {
      const result = await queryMeals(user, {
        end: params.end,
        meal_type: params.meal_type,
        start: params.start,
      })
      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'delete_meal',
    'Delete a meal record by its ID.',
    { id: z.string().uuid().describe('The meal ID to delete') },
    async ({ id }) => {
      const result = await deleteMealById(user, id)
      if (!result.success) {
        return errorResponse(result.error ?? 'Meal not found')
      }
      return jsonResponse(result)
    },
  )

  server.tool(
    'update_meal',
    'Update an existing meal record. Only provided fields are changed.',
    { id: z.string().uuid().describe('The meal ID to update'), ...updateMealBodySchema.shape, tz: tzSchema },
    async ({ id, tz, ...params }) => {
      const result = await updateMealById(user, id, params)
      if (!result.success) {
        return errorResponse(result.error ?? 'Meal not found')
      }
      return tzJsonResponse(result, tz)
    },
  )

  const frequentFoodsOf: Record<
    FrequentFoodKind,
    (given: FrequentFoodsParams, tz: string) => Promise<CallToolResult>
  > = {
    food_items: async (given, tz) =>
      tzJsonResponse(await queryFrequentFoodItems(user, frequentFoodItemsQuerySchema.parse(given)), tz),
    meals: async (given, tz) => {
      const query = frequentMealsQuerySchema.safeParse(given)
      if (!query.success) return errorResponse(schemaMessage(query.error))
      return tzJsonResponse(await queryFrequentMeals(user, query.data), tz)
    },
  }

  server.tool(
    'query_frequent_foods',
    `List the meals or the single food items a user logs most often, to log them again.
- meals: the meal names logged most often within a meal_type (e.g. recurring breakfasts), with the food items from the most recent occurrence so they can be re-logged with one tap.
- food_items: the individual food items logged most often, in every meal type or in one. Useful as a "your usual" shortcut so you can suggest add_meal entries without running fuzzy search every time. Each result has the canonical \`food_item_id\` (pass to add_meal as-is), the snapshotted \`name\` and \`icon\`, total \`count\` in the window, plus \`last_quantity\` and \`last_unit\` from the most recent occurrence, sensible defaults for re-logging.`,
    { ...queryFrequentFoodsToolSchema.shape, tz: tzSchema },
    async ({ kind, tz, ...given }) => {
      const problem = parameterError(
        `kind "${kind}"`,
        given,
        kind === 'meals'
          ? { needs: ['meal_type'], takes: ['limit', 'since_days'] }
          : { takes: ['limit', 'meal_type', 'since_days'] },
      )
      return problem ? errorResponse(problem) : frequentFoodsOf[kind](given, tz)
    },
  )

  server.tool(
    'get_meal',
    'Get a single meal by its ID, including food items and nutrition data, and the journal entries related to it (journal_entries, newest first). `minimum_fields` on the meal and on its food items names the nutrients whose value is a minimum ("at least").',
    { id: z.string().uuid().describe('The meal ID'), tz: tzSchema },
    async ({ id, tz }) => {
      const result = await getMeal(user, id)
      if (!result.success) {
        return errorResponse(result.error ?? 'Meal not found')
      }
      return tzJsonResponse(result, tz)
    },
  )
}
