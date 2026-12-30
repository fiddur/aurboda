import { z } from 'zod'

import {
  baseResponseSchema,
  createDataArrayResponseSchema,
  createDataResponseSchema,
  dateOnlySchema,
  iso8601DateTimeSchema,
} from './common.ts'
import { journalEntryRefsSchema } from './notes.ts'

/** A flexible string, not a closed enum, so sources can pass their own types. */
export const mealTypeSchema = z.string().min(1).max(50).meta({
  description: 'Meal type (e.g., "breakfast", "lunch", "dinner", "snack")',
  example: 'lunch',
  id: 'MealType',
})

export type MealType = z.infer<typeof mealTypeSchema>

/** Supports both simple numbers (legacy, unit implied by key) and structured { value, unit }. */
export const nutrientValueSchema = z
  .object({
    unit: z.string().max(10).meta({ description: 'Unit of measurement (e.g., "mg", "µg", "g", "IU")' }),
    value: z.number().meta({ description: 'Numeric value' }),
  })
  .meta({ description: 'A nutrient measurement with value and unit', id: 'NutrientValue' })

export type NutrientValue = z.infer<typeof nutrientValueSchema>

/**
 * Micronutrient record — maps nutrient name to either a plain number (legacy)
 * or a structured { value, unit } for explicit unit tracking.
 *
 * Keys are normalized nutrient names without units: "b1_thiamine", "vitamin_c", "iron".
 */
export const microsSchema = z
  .record(z.string(), z.union([z.number(), nutrientValueSchema]))
  .optional()
  .meta({
    description:
      'Micronutrients as key-value pairs. Values can be plain numbers (legacy) or { value, unit } for explicit units.',
  })

export type Micros = z.infer<typeof microsSchema>

/**
 * An individual food item within a meal — response shape.
 *
 * Nutrient values are returned as the snapshot stored on the meal_food_items
 * junction row (canonical × scale at the time of save). They are NOT accepted
 * on input — see foodItemInputSchema.
 */
export const foodItemSchema = z
  .object({
    calories: z.number().optional().meta({ description: 'Energy in kcal' }),
    carbs: z.number().optional().meta({ description: 'Carbohydrates in grams' }),
    fat: z.number().optional().meta({ description: 'Fat in grams' }),
    fiber: z.number().optional().meta({ description: 'Dietary fiber in grams' }),
    food_item_id: z.string().uuid().optional().meta({ description: 'Link to canonical food item entity' }),
    food_item_portion_id: z.string().uuid().optional().meta({
      description:
        'When set, ties this row to a food_item_portions entry chosen at log time. `portion_count` then carries how many of that portion the user logged.',
    }),
    portion_count: z.number().positive().optional().meta({
      description:
        'How many of `food_item_portion_id` were logged (e.g. 3 for "3 ruta"). Required when `food_item_portion_id` is set.',
    }),
    icon: z
      .string()
      .max(2048)
      .optional()
      .meta({ description: 'Icon for this food item (emoji or image URL)' }),
    micros: microsSchema.meta({ description: 'Micronutrients for this food item' }),
    minimum_fields: z.array(z.string()).optional().meta({
      description:
        'Nutrient fields whose value is a minimum ("at least"): the food is or contains an imported recipe whose site had no figure for some ingredient. Stored when the meal is logged, like the values. Left out when there are none.',
    }),
    name: z.string().min(1).max(255).meta({ description: 'Food item name' }),
    protein: z.number().optional().meta({ description: 'Protein in grams' }),
    quantity: z.number().optional().meta({ description: 'Quantity consumed' }),
    sensitivities: z.array(z.string()).optional().meta({
      description:
        "Sensitivity flag names attached to this food item, snapshotted at meal-add time from the food item's current flag assignments.",
    }),
    unit: z
      .string()
      .max(100)
      .optional()
      .meta({ description: 'Unit for quantity (e.g., "g", "ml", "large slice", "full recipe")' }),
  })
  .meta({ description: 'An individual food item within a meal', id: 'FoodItem' })

export type FoodItem = z.infer<typeof foodItemSchema>

/**
 * Input shape for a food item in a meal request body.
 *
 * Per-item nutrient values are derived server-side from the canonical food
 * item entity scaled by quantity. Callers identify the food via food_item_id
 * (preferred) or name (auto-creates a canonical entry if no match).
 */
export const foodItemInputSchema = z
  .object({
    food_item_id: z.string().uuid().optional().meta({
      description:
        'ID of a canonical food item (use the `id` returned by search_food_items). Preferred over `name` — binding by ID avoids creating per-user duplicates of items already in the shared library.',
    }),
    food_item_portion_id: z.string().uuid().optional().meta({
      description:
        "Optional portion id (from food_item_portions). When set, nutrients are scaled by `portion_count × portion.base_equivalent / food.default_quantity` and the row's display label is derived from the portion. When omitted, falls back to the legacy `quantity` + `unit` scaling.",
    }),
    portion_count: z.number().positive().optional().meta({
      description:
        'Required when `food_item_portion_id` is set: how many of that portion were logged (e.g. 3 for "3 ruta").',
    }),
    icon: z
      .string()
      .max(2048)
      .optional()
      .meta({ description: 'Icon for this food item (emoji or image URL)' }),
    name: z.string().min(1).max(255).meta({
      description:
        'Food item name. Used as a label and, when food_item_id is omitted, as the lookup key (matches an existing item by name first, otherwise creates a new per-user item).',
    }),
    quantity: z.number().optional().meta({
      description:
        "Amount consumed, in `unit` — legacy path. Ignored when `food_item_portion_id` is provided. Otherwise: if unit matches the canonical food item's default_unit, the backend scales nutrients by quantity / default_quantity; if units differ, canonical values are used as-is.",
    }),
    unit: z.string().max(100).optional().meta({
      description:
        'Unit for `quantity` (e.g., "g", "ml", "large slice", "full recipe"). Ignored when `food_item_portion_id` is provided.',
    }),
  })
  .refine((body) => body.food_item_portion_id === undefined || typeof body.portion_count === 'number', {
    message: 'portion_count is required when food_item_portion_id is set',
    path: ['portion_count'],
  })
  .meta({ description: 'Input shape for a food item in a meal request body', id: 'FoodItemInput' })

export type FoodItemInput = z.infer<typeof foodItemInputSchema>

export const mealSchema = z
  .object({
    calories: z.number().optional().meta({ description: 'Total energy in kcal' }),
    carbs: z.number().optional().meta({ description: 'Total carbohydrates in grams' }),
    created_at: iso8601DateTimeSchema.optional(),
    fat: z.number().optional().meta({ description: 'Total fat in grams' }),
    fiber: z.number().optional().meta({ description: 'Total dietary fiber in grams' }),
    food_items: z.array(foodItemSchema).optional().meta({ description: 'Individual food items' }),
    id: z.string().uuid().optional().meta({ description: 'Meal ID' }),
    meal_type: mealTypeSchema.optional().meta({ description: 'Type of meal' }),
    micros: microsSchema.meta({
      description: 'Micronutrients — keys are nutrient names, values are numbers (legacy) or { value, unit }',
    }),
    minimum_fields: z.array(z.string()).optional().meta({
      description:
        'Nutrient fields whose total is a minimum ("at least"), because it is one for at least one of the food items. Left out when there are none.',
    }),
    name: z
      .string()
      .max(255)
      .optional()
      .meta({ description: 'Meal name/description (e.g., "Rye bread with peanut butter and banana")' }),
    notes: z.string().optional().meta({ description: 'Free text notes' }),
    nutrient_data_incomplete: z.boolean().optional().meta({
      description:
        'True if any food item in the meal lacks calorie data, indicating nutrient totals may be understated',
    }),
    protein: z.number().optional().meta({ description: 'Total protein in grams' }),
    sensitivities: z
      .array(z.string())
      .optional()
      .meta({ description: 'Sensitivity areas flagged for this meal (e.g., "gluten", "dairy", "red_meat")' }),
    source: z
      .string()
      .max(50)
      .optional()
      .meta({ description: 'Data source (e.g., "oura", "cronometer", "manual")' }),
    time: iso8601DateTimeSchema.meta({ description: 'When the meal was consumed' }),
  })
  .meta({ description: 'A meal/nutrition record', id: 'Meal' })

export type Meal = z.infer<typeof mealSchema>

export const addMealBodySchema = z
  .object({
    id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Client-generated meal ID (enables idempotent PUT)' }),
    calories: z.number().optional().meta({ description: 'Total energy in kcal' }),
    carbs: z.number().optional().meta({ description: 'Total carbohydrates in grams' }),
    fat: z.number().optional().meta({ description: 'Total fat in grams' }),
    fiber: z.number().optional().meta({ description: 'Total dietary fiber in grams' }),
    food_items: z
      .array(foodItemInputSchema)
      .optional()
      .meta({ description: 'Individual food items in the meal' }),
    meal_type: mealTypeSchema.optional().meta({ description: 'Type of meal' }),
    micros: microsSchema.meta({ description: 'Micronutrients' }),
    name: z.string().max(255).optional().meta({ description: 'Meal name/description' }),
    notes: z.string().optional().meta({ description: 'Free text notes' }),
    protein: z.number().optional().meta({ description: 'Total protein in grams' }),
    sensitivities: z
      .array(z.string())
      .optional()
      .meta({ description: 'Sensitivity areas flagged for this meal (e.g., "gluten", "dairy", "red_meat")' }),
    source: z.string().max(50).optional().meta({ description: 'Data source' }),
    time: iso8601DateTimeSchema.meta({ description: 'When the meal was consumed' }),
  })
  .meta({
    description: 'Add a meal record with optional nutrition details',
    id: 'AddMealBody',
  })

export type AddMealBody = z.infer<typeof addMealBodySchema>

export const updateMealBodySchema = z
  .object({
    calories: z.number().nullable().optional().meta({ description: 'Total energy in kcal' }),
    carbs: z.number().nullable().optional().meta({ description: 'Total carbohydrates in grams' }),
    fat: z.number().nullable().optional().meta({ description: 'Total fat in grams' }),
    fiber: z.number().nullable().optional().meta({ description: 'Total dietary fiber in grams' }),
    food_items: z
      .array(foodItemInputSchema)
      .nullable()
      .optional()
      .meta({ description: 'Individual food items' }),
    meal_type: mealTypeSchema.optional().meta({ description: 'Type of meal' }),
    micros: microsSchema.nullable().meta({ description: 'Micronutrients' }),
    name: z.string().max(255).nullable().optional().meta({ description: 'Meal name/description' }),
    notes: z.string().nullable().optional().meta({ description: 'Free text notes' }),
    protein: z.number().nullable().optional().meta({ description: 'Total protein in grams' }),
    sensitivities: z
      .array(z.string())
      .nullable()
      .optional()
      .meta({ description: 'Sensitivity areas flagged for this meal' }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'When the meal was consumed' }),
  })
  .meta({
    description: 'Update a meal record — only provided fields are changed',
    id: 'UpdateMealBody',
  })

export type UpdateMealBody = z.infer<typeof updateMealBodySchema>

export const mealsQuerySchema = z
  .object({
    date: z.string().optional().meta({ description: 'Local date (YYYY-MM-DD) for log_completed check' }),
    end: iso8601DateTimeSchema.optional().meta({ description: 'End date/time filter' }),
    meal_type: z.string().optional().meta({ description: 'Filter by meal type' }),
    start: iso8601DateTimeSchema.optional().meta({ description: 'Start date/time filter' }),
  })
  .meta({ description: 'Query parameters for listing meals', id: 'MealsQuery' })

export type MealsQuery = z.infer<typeof mealsQuerySchema>

export const mealDetailSchema = mealSchema
  .extend({ journal_entries: journalEntryRefsSchema.optional() })
  .meta({
    description: 'A meal, with the journal entries related to it when read by its ID',
    id: 'MealDetail',
  })

export type MealDetail = z.infer<typeof mealDetailSchema>

export const mealResponseSchema = createDataResponseSchema(mealDetailSchema).meta({
  id: 'MealResponse',
})

export type MealResponse = z.infer<typeof mealResponseSchema>

export const mealsResponseSchema = createDataArrayResponseSchema(mealSchema)
  .extend({
    log_completed: z
      .boolean()
      .optional()
      .meta({ description: 'Whether meal logging is marked complete for the queried date' }),
  })
  .meta({ id: 'MealsResponse' })

export type MealsResponse = z.infer<typeof mealsResponseSchema>

export const mealLogCompletedPathSchema = z.object({
  date: dateOnlySchema.meta({ description: 'Local date (YYYY-MM-DD)' }),
})

export const deleteMealResponseSchema = baseResponseSchema.meta({ id: 'DeleteMealResponse' })

export type DeleteMealResponse = z.infer<typeof deleteMealResponseSchema>

/**
 * Query parameters for the frequent-meals endpoint.
 *
 * Always scoped to a single meal_type — frequent breakfasts shouldn't be
 * suggested as lunches.
 */
export const frequentMealsQuerySchema = z
  .object({
    meal_type: mealTypeSchema.meta({ description: 'Meal type to scope the lookup to (required)' }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(6)
      .meta({ description: 'Maximum number of distinct meal names to return' }),
    since_days: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(90)
      .meta({ description: 'How many days back to consider when computing frequency' }),
  })
  .meta({ description: 'Query parameters for the frequent-meals endpoint', id: 'FrequentMealsQuery' })

export type FrequentMealsQuery = z.infer<typeof frequentMealsQuerySchema>

/**
 * A meal name the user logs repeatedly, with the most recent occurrence's
 * food items so it can be re-logged with one tap.
 */
export const frequentMealSchema = z
  .object({
    name: z.string().min(1).max(255).meta({ description: 'Meal name' }),
    meal_type: mealTypeSchema.meta({ description: 'Meal type this template was logged under' }),
    count: z.number().int().meta({ description: 'How many times this name was logged in the window' }),
    last_time: iso8601DateTimeSchema.meta({ description: 'Time of the most recent occurrence' }),
    icon: z
      .string()
      .max(2048)
      .nullable()
      .meta({ description: 'Icon for the chip — first food item icon, or null' }),
    food_items: z
      .array(foodItemInputSchema)
      .optional()
      .meta({ description: 'Food items from the most recent occurrence, suitable as input to add_meal' }),
  })
  .meta({ description: 'A frequently-logged meal template', id: 'FrequentMeal' })

export type FrequentMeal = z.infer<typeof frequentMealSchema>

export const frequentMealsResponseSchema = createDataArrayResponseSchema(frequentMealSchema).meta({
  id: 'FrequentMealsResponse',
})

export type FrequentMealsResponse = z.infer<typeof frequentMealsResponseSchema>

/**
 * Query parameters for surfacing the food items a user logs most often. Helps
 * an MCP agent suggest "your usual" without re-searching every time, and
 * backs the per-slot quick-log chips on the meals overview.
 */
export const frequentFoodItemsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .meta({ description: 'Maximum number of food items to return' }),
    since_days: z.coerce
      .number()
      .int()
      .min(1)
      .max(365)
      .default(90)
      .meta({ description: 'How many days back to consider when computing frequency' }),
    meal_type: mealTypeSchema.optional().meta({
      description:
        'Optional: only count food items used in meals of this meal_type (e.g. "breakfast"). Lets the UI suggest different "your usuals" per slot.',
    }),
  })
  .meta({ description: 'Query parameters for frequent-food-items', id: 'FrequentFoodItemsQuery' })

export type FrequentFoodItemsQuery = z.infer<typeof frequentFoodItemsQuerySchema>

export const frequentFoodKinds = ['meals', 'food_items'] as const

export type FrequentFoodKind = (typeof frequentFoodKinds)[number]

/** `limit` admits what food items do; meals take fewer, which their own schema checks. */
export const queryFrequentFoodsToolSchema = z
  .object({
    kind: z.enum(frequentFoodKinds).meta({
      description: 'meals: the meal names logged most often; food_items: the single foods',
    }),
    limit: frequentFoodItemsQuerySchema.shape.limit.unwrap().optional().meta({
      description:
        'How many to return: for meals default 6, at most 20; for food_items default 10, at most 50',
    }),
    meal_type: mealTypeSchema.optional().meta({
      description: 'Only what is logged as this meal type, e.g. "breakfast"; meals needs it',
    }),
    since_days: frequentFoodItemsQuerySchema.shape.since_days.unwrap().optional().meta({
      description: 'How many days back to count (1 to 365, default 90)',
    }),
  })
  .meta({
    description: 'Input for listing frequent meals and foods over MCP',
    id: 'QueryFrequentFoodsToolInput',
  })

export const frequentFoodItemSchema = z
  .object({
    food_item_id: z.string().uuid().meta({
      description:
        'ID of the canonical food item — pass to add_meal as `food_item_id`. May resolve to a per-user item or a central shared-library item.',
    }),
    name: z.string().meta({ description: 'Snapshotted name from the most recent meal use' }),
    icon: z.string().nullable().meta({ description: 'Snapshotted icon, or null' }),
    count: z.number().int().meta({ description: 'How many times the user logged this food in the window' }),
    last_used: iso8601DateTimeSchema.meta({ description: 'Time of the most recent meal that used it' }),
    last_quantity: z.number().nullable().meta({
      description: 'Quantity used in the most recent occurrence (a sensible default for re-logging)',
    }),
    last_unit: z.string().nullable().meta({ description: 'Unit used in the most recent occurrence' }),
  })
  .meta({ description: 'A food item the user logs repeatedly', id: 'FrequentFoodItem' })

export type FrequentFoodItem = z.infer<typeof frequentFoodItemSchema>

export const frequentFoodItemsResponseSchema = createDataArrayResponseSchema(frequentFoodItemSchema).meta({
  id: 'FrequentFoodItemsResponse',
})

export type FrequentFoodItemsResponse = z.infer<typeof frequentFoodItemsResponseSchema>

/** Under the 10 MB request body limit once the CSV's quotes are escaped as JSON. */
export const CRONOMETER_IMPORT_MAX_TEXT_LENGTH = 6_000_000

export const importCronometerBodySchema = z
  .object({
    daily_summary_csv: z.string().max(1_000_000).optional().meta({
      description:
        "Optional: the text of Cronometer's Daily Nutrition export (dailysummary.csv). The days it has as Completed are marked as completely logged",
    }),
    servings_csv: z.string().min(1).max(CRONOMETER_IMPORT_MAX_TEXT_LENGTH).meta({
      description:
        "The text of Cronometer's Food & Recipe Entries export (servings.csv): one row per food, with Day, Group, Food Name, Amount and one column per nutrient",
    }),
  })
  .meta({
    description:
      "Import meals from a Cronometer CSV export. The foods of one diary group on one day are one meal, with the totals and micronutrients summed from its foods, at 07:00 for Breakfast, 12:00 for Lunch, 15:00 for Snacks, 18:00 for Dinner and 12:00 for any other group, in the user's time zone. Importing an export again replaces the meals it imported before rather than adding them twice",
    id: 'ImportCronometerBody',
  })

export type ImportCronometerBody = z.infer<typeof importCronometerBodySchema>

export const importCronometerResultSchema = z
  .object({
    days: z.number().int().meta({ description: 'Diary days the meals are on' }),
    days_completed: z.number().int().meta({ description: 'Days marked as completely logged' }),
    errors: z
      .array(z.string())
      .meta({ description: 'Meals that could not be stored, each with why; the others are stored' }),
    food_items: z.number().int().meta({ description: 'Food rows read' }),
    meals: z.number().int().meta({ description: 'Meals stored (added, or replaced from an earlier import)' }),
  })
  .meta({ id: 'ImportCronometerResult' })

export type ImportCronometerResult = z.infer<typeof importCronometerResultSchema>

export const importCronometerResponseSchema = createDataResponseSchema(importCronometerResultSchema).meta({
  id: 'ImportCronometerResponse',
})

export type ImportCronometerResponse = z.infer<typeof importCronometerResponseSchema>
