import type { ZodOpenApiPathsObject, ZodOpenApiResponsesObject } from 'zod-openapi'

import { z } from 'zod'

import { baseResponseSchemaMeta } from '../schemas/common.ts'
import { foodItemDetailResponseSchema } from '../schemas/food-items.ts'
import {
  addMealBodySchema,
  deleteMealResponseSchema,
  frequentFoodItemsQuerySchema,
  frequentFoodItemsResponseSchema,
  frequentMealsQuerySchema,
  frequentMealsResponseSchema,
  mealLogCompletedPathSchema,
  importCronometerBodySchema,
  importCronometerResponseSchema,
  mealResponseSchema,
  mealsQuerySchema,
  mealsResponseSchema,
  updateMealBodySchema,
} from '../schemas/meals.ts'
import {
  clearNutrientRecommendationResponseSchema,
  nutrientNameSchema,
  nutrientPeriodSummaryQuerySchema,
  nutrientPeriodSummaryResponseSchema,
  nutrientRecommendationResponseSchema,
  nutrientRecommendationsResponseSchema,
  upsertNutrientRecommendationBodySchema,
} from '../schemas/nutrient-recommendations.ts'
import {
  importRecipeBodySchema,
  recentRecipesQuerySchema,
  recentRecipesResponseSchema,
  recipeIngredientsBodySchema,
  recipeIngredientsResponseSchema,
  recipePreviewBodySchema,
  recipePreviewResponseSchema,
} from '../schemas/recipes.ts'
import {
  addSensitivityFlagBodySchema,
  deleteSensitivityFlagResponseSchema,
  sensitivityFlagResponseSchema,
  sensitivityFlagsResponseSchema,
  updateSensitivityFlagBodySchema,
} from '../schemas/sensitivities.ts'
import { errorResponse } from './responses.ts'

const mealIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Meal ID' }) })

const nutrientNamePathSchema = z.object({ nutrient_name: nutrientNameSchema })

const sensitivityFlagIdPathSchema = z.object({
  id: z.string().uuid().meta({ description: 'Sensitivity flag ID' }),
})

const addMealDescription =
  "Add a meal record. Each item in `food_items` should reference a canonical food via `food_item_id` (found with `GET /food-items`), so nutrient values are scaled from the canonical record; pass `quantity` in the canonical `default_unit`, since a mismatched unit skips scaling and keeps the raw values. Without `food_item_id`, an item is matched by exact `name` (in the user's items and the shared library) or else created as a new per-user item. Top-level macros and `micros` are optional overrides for the meal as a whole; without them the totals are computed from the food items. A client-generated `id` makes the request idempotent: a meal with that ID is replaced."

const addMealResponses: ZodOpenApiResponsesObject = {
  200: {
    content: { 'application/json': { schema: mealResponseSchema } },
    description: 'The stored meal',
  },
  400: errorResponse('Invalid body, or a food item or portion that cannot be used'),
}

/** A function: a shared object becomes YAML aliases, of which the Kotlin generator reads at most 50. */
const recipeReadFailures = (): ZodOpenApiResponsesObject => ({
  400: errorResponse('Invalid body, or not a public https address'),
  422: errorResponse('No recipe was found on the page'),
  429: errorResponse('More than 30 recipes read in a minute'),
  502: errorResponse('The page could not be read, or not without signing in to its collection'),
})

export const paths: ZodOpenApiPathsObject = {
  '/food-items/from-recipe': {
    post: {
      description:
        "Read the recipe at a web address and store it as the person's own food item, with its portions. The values are for `default_quantity` of `default_unit`: one portion, 100 g when the page does not say how many portions the recipe makes, or the whole recipe when they are worked out from `ingredients`. The same recipe imported again returns the food item it already is: unchanged, or with `refresh` with the numbers the page has now. Meals already logged keep theirs. For a page without usable numbers, `nutrients` takes typed values, and `ingredients` the foods the ingredients are, from which the values are worked out.",
      requestBody: { content: { 'application/json': { schema: importRecipeBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: foodItemDetailResponseSchema } },
          description: 'The food item with its detail',
        },
        ...recipeReadFailures(),
        400: errorResponse(
          'Invalid body, not a public https address, or an ingredient whose food or amount cannot be used',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Import recipe from address',
      tags: ['Food items'],
    },
  },
  '/food-items/recent-recipes': {
    get: {
      description:
        "List the person's food items that were imported from a recipe page, the latest used first. One that was never logged is placed by when it was read.",
      requestParams: { query: recentRecipesQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: recentRecipesResponseSchema } },
          description: 'The recipes, the latest used first',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List recent recipes',
      tags: ['Food items'],
    },
  },
  '/food-items/recipe-ingredients': {
    post: {
      description:
        "Read the ingredients of the recipe at a web address and look for each among the person's foods and the shared library: up to five candidates a line that share a word with it or were chosen for it before, with the line's amount in a unit of the food where it can be told. Stores nothing. Show the person the matches, and import the recipe with the confirmed ones as `ingredients`.",
      requestBody: { content: { 'application/json': { schema: recipeIngredientsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: recipeIngredientsResponseSchema } },
          description: 'The ingredient lines with their candidates',
        },
        ...recipeReadFailures(),
      },
      security: [{ bearerAuth: [] }],
      summary: "Match a recipe's ingredients to foods",
      tags: ['Food items'],
    },
  },
  '/food-items/recipe-preview': {
    post: {
      description:
        "Read the recipe at a web address: Byggvir's JSON with full nutrition, else schema.org `Recipe` markup. Stores nothing. For a recipe that is in the library, `saved` has the numbers stored there and whether the page has others now; it is answered also when the page cannot be read any more.",
      requestBody: { content: { 'application/json': { schema: recipePreviewBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: recipePreviewResponseSchema } },
          description: 'The recipe as read',
        },
        ...recipeReadFailures(),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Preview recipe from address',
      tags: ['Food items'],
    },
  },
  '/meals': {
    get: {
      description:
        'Query meals for a date range, optionally filtered by meal type. With `date`, `log_completed` says whether that local date is marked as completely logged.',
      requestParams: { query: mealsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: mealsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Query meals',
      tags: ['Food items'],
    },
    post: {
      description: addMealDescription,
      requestBody: { content: { 'application/json': { schema: addMealBodySchema } } },
      responses: addMealResponses,
      security: [{ bearerAuth: [] }],
      summary: 'Add meal',
      tags: ['Food items'],
    },
    put: {
      description: `The same as \`POST /meals\`, for a client that sends its own meal \`id\`. ${addMealDescription}`,
      requestBody: { content: { 'application/json': { schema: addMealBodySchema } } },
      responses: addMealResponses,
      security: [{ bearerAuth: [] }],
      summary: 'Add or replace meal',
      tags: ['Food items'],
    },
  },
  '/meals/frequent': {
    get: {
      description:
        'List the meal names a user logs most often within a meal_type (e.g. recurring breakfasts), with the food items from the most recent occurrence so they can be logged again with one tap.',
      requestParams: { query: frequentMealsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: frequentMealsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List frequent meals',
      tags: ['Food items'],
    },
  },
  '/meals/frequent-food-items': {
    get: {
      description:
        'List the individual food items a user logs most often, whatever the meal type: a "your usual" shortcut. Each has the canonical `food_item_id`, the snapshotted `name` and `icon`, the total `count` in the window, and `last_quantity` and `last_unit` from the most recent occurrence as defaults for logging it again.',
      requestParams: { query: frequentFoodItemsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: frequentFoodItemsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List frequent food items',
      tags: ['Food items'],
    },
  },
  '/meals/import/cronometer': {
    post: {
      description:
        "Import meals from a Cronometer CSV export, the files' text in a JSON body. The foods of one diary group on one day become one meal with source `cronometer`, its macros and micronutrients summed from its foods, at 07:00 for Breakfast, 12:00 for Lunch, 15:00 for Snacks, 18:00 for Dinner and 12:00 for other groups, in the user's time zone (`device_timezone` in the user settings). Each food is matched or added by name as `POST /meals` does. Each meal's ID comes from its day and group, so importing an export again replaces the meals it imported before. With `daily_summary_csv`, the days it has as Completed are marked as completely logged (`PUT /meals/log-completed/{date}`). Rows without a day or food name, and meals that cannot be stored, are listed in `errors` while the rest import.",
      requestBody: { content: { 'application/json': { schema: importCronometerBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: importCronometerResponseSchema } },
          description: 'What was imported',
        },
        400: errorResponse('Invalid body, or a file that is not the Cronometer export it should be'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Import meals from Cronometer',
      tags: ['Food items'],
    },
  },
  '/meals/log-completed/{date}': {
    delete: {
      description: 'Unmark a local date as completely logged.',
      requestParams: { path: mealLogCompletedPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Unmarked',
        },
        400: errorResponse('A date that is not YYYY-MM-DD'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Unmark day as logged',
      tags: ['Food items'],
    },
    put: {
      description:
        'Mark a local date as completely logged, so the meal period summary can count only completed days (`count_only_completed`).',
      requestParams: { path: mealLogCompletedPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Marked',
        },
        400: errorResponse('A date that is not YYYY-MM-DD'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Mark day as logged',
      tags: ['Food items'],
    },
  },
  '/meals/period-summary': {
    get: {
      description:
        'Daily-averaged nutrient intake across a date range (inclusive), plus the averaged daily calories_total burn when available. For each nutrient: avg is the total divided by the top-level days_with_meals (so sparse logs are not dragged toward zero), days_with_value, and total. calories_burned is null when no calories_total metric exists in the window.',
      requestParams: { query: nutrientPeriodSummaryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: nutrientPeriodSummaryResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query, a start after end, or a window that is too long'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get meal period summary',
      tags: ['Food items'],
    },
  },
  '/meals/{id}': {
    delete: {
      description: 'Delete a meal record by its ID.',
      requestParams: { path: mealIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteMealResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Meal not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete meal',
      tags: ['Food items'],
    },
    get: {
      description:
        'Get a single meal by its ID, with its food items and nutrition data, and the journal entries related to it (journal_entries, newest first).',
      requestParams: { path: mealIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: mealResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('Meal not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get meal',
      tags: ['Food items'],
    },
    patch: {
      description: 'Update an existing meal record. Only provided fields are changed.',
      requestBody: { content: { 'application/json': { schema: updateMealBodySchema } } },
      requestParams: { path: mealIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: mealResponseSchema } },
          description: 'The updated meal',
        },
        400: errorResponse('Invalid body, or a food item or portion that cannot be used'),
        404: errorResponse('Meal not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update meal',
      tags: ['Food items'],
    },
  },
  '/nutrient-recommendations': {
    get: {
      description:
        'List the effective nutrient recommendation ranges of the user: the central NNR2023 defaults merged with any per-user override (`source` says which won).',
      responses: {
        200: {
          content: { 'application/json': { schema: nutrientRecommendationsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List nutrient recommendations',
      tags: ['Food items'],
    },
  },
  '/nutrient-recommendations/{nutrient_name}': {
    delete: {
      description:
        'Remove the per-user override of a nutrient recommendation, reverting to the central default (or to no recommendation when there is no central one). `cleared` says whether there was an override to remove.',
      requestParams: { path: nutrientNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: clearNutrientRecommendationResponseSchema } },
          description: 'The recommendation now in effect, if any',
        },
        400: errorResponse('Unknown nutrient name'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Clear nutrient recommendation',
      tags: ['Food items'],
    },
    put: {
      description:
        'Upsert a per-user override of a nutrient recommendation range. `null` for a bound suppresses the central default for that bound; both null suppresses the recommendation entirely (the nutrient is still measured, but no range is shown).',
      requestBody: { content: { 'application/json': { schema: upsertNutrientRecommendationBodySchema } } },
      requestParams: { path: nutrientNamePathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: nutrientRecommendationResponseSchema } },
          description: 'The recommendation now in effect, if any',
        },
        400: errorResponse('Invalid body, or an unknown nutrient name'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set nutrient recommendation',
      tags: ['Food items'],
    },
  },
  '/sensitivity-flags': {
    get: {
      description:
        'List the user-defined sensitivity flags (dairy, gluten, alcohol, …) used to tag food items. Each flag has an ID, a name, an optional color and icon, and a sort order.',
      responses: {
        200: {
          content: { 'application/json': { schema: sensitivityFlagsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List sensitivity flags',
      tags: ['Food items'],
    },
    post: {
      description: 'Create a new sensitivity flag. Names are unique per user.',
      requestBody: { content: { 'application/json': { schema: addSensitivityFlagBodySchema } } },
      responses: {
        201: {
          content: { 'application/json': { schema: sensitivityFlagResponseSchema } },
          description: 'The created flag',
        },
        400: errorResponse('Invalid body'),
        409: errorResponse('A flag of that name already exists'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add sensitivity flag',
      tags: ['Food items'],
    },
  },
  '/sensitivity-flags/{id}': {
    delete: {
      description: 'Delete a sensitivity flag. Its assignments to food items are removed with it.',
      requestParams: { path: sensitivityFlagIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteSensitivityFlagResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Sensitivity flag not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete sensitivity flag',
      tags: ['Food items'],
    },
    patch: {
      description: 'Update a sensitivity flag: rename, recolor or reorder it.',
      requestBody: { content: { 'application/json': { schema: updateSensitivityFlagBodySchema } } },
      requestParams: { path: sensitivityFlagIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: sensitivityFlagResponseSchema } },
          description: 'The updated flag',
        },
        400: errorResponse('Invalid body'),
        404: errorResponse('Sensitivity flag not found'),
        409: errorResponse('A flag of that name already exists'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update sensitivity flag',
      tags: ['Food items'],
    },
  },
}
