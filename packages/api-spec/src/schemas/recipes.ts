/** Recipes read from a web address (docs/features/recipes.md). */

import { z } from 'zod'

import { createDataArrayResponseSchema, createDataResponseSchema, iso8601DateTimeSchema } from './common.ts'
import { nutrientFieldsSchema } from './nutrients.ts'

export const recipeFormatSchema = z.enum(['byggvir', 'schema_org']).meta({
  description:
    "What the page offered: `byggvir` (Byggvir's JSON, with vitamins and minerals) or `schema_org` (schema.org `Recipe` markup, main nutrients only).",
  id: 'RecipeFormat',
})

export type RecipeFormat = z.infer<typeof recipeFormatSchema>

export const recipeNutritionStateSchema = z.enum(['full', 'at_least', 'main_only', 'none']).meta({
  description:
    'How far the numbers reach: `full`; `at_least` (some ingredients lack values, so every number is a minimum); `main_only` (energy and the main nutrients); `none` (the page has no usable numbers).',
  id: 'RecipeNutritionState',
})

export type RecipeNutritionState = z.infer<typeof recipeNutritionStateSchema>

export const recipeSourceNutritionStateSchema = z
  .enum([...recipeNutritionStateSchema.options, 'typed'])
  .meta({
    description:
      'As `RecipeNutritionState`, plus `typed`: the page had no numbers and the person typed them at import.',
    id: 'RecipeSourceNutritionState',
  })

export type RecipeSourceNutritionState = z.infer<typeof recipeSourceNutritionStateSchema>

const recipeNutrientsSchema = nutrientFieldsSchema.meta({
  description: 'Nutrient values of a recipe. A field that is left out is unknown, not 0.',
  id: 'RecipeNutrients',
})

const recipeUrlSchema = z.string().trim().min(1).max(2000).meta({
  description: 'The https address of the recipe page (or of its Byggvir JSON). Keep a private `?key=` in it.',
})

const minimumFieldsSchema = z.array(z.string()).meta({
  description:
    'Nutrient fields whose value is a minimum, since some ingredients have no figure for them. Show these as "at least".',
})

export const recipePreviewBodySchema = z
  .object({ url: recipeUrlSchema })
  .meta({ description: 'Read the recipe at a web address, storing nothing', id: 'RecipePreviewBody' })

export type RecipePreviewBody = z.infer<typeof recipePreviewBodySchema>

export const recipeMissingIngredientSchema = z
  .object({
    name: z.string(),
    reason: z
      .string()
      .meta({ description: '`no_values` (no nutrition for it) or `no_weight` (its weight is unknown)' }),
    share: z
      .number()
      .optional()
      .meta({ description: 'Its part of the recipe by weight, 0 to 1. Absent when unknown.' }),
  })
  .meta({ description: 'An ingredient the numbers leave out', id: 'RecipeMissingIngredient' })

export type RecipeMissingIngredient = z.infer<typeof recipeMissingIngredientSchema>

export const recipePreviewSchema = z
  .object({
    food_item_id: z.string().uuid().optional().meta({
      description: 'The food item this recipe already is in the library. Absent when it is not imported.',
    }),
    format: recipeFormatSchema,
    host: z.string().meta({ description: 'The site, for credit' }),
    image_url: z.string().optional(),
    ingredients: z.array(z.string()).meta({ description: 'The ingredient lines, as text' }),
    minimum_fields: minimumFieldsSchema,
    missing_ingredients: z.array(recipeMissingIngredientSchema),
    nutrition_state: recipeNutritionStateSchema,
    per_100_g: recipeNutrientsSchema.optional(),
    per_portion: recipeNutrientsSchema.optional(),
    portion_weight_g: z.number().optional(),
    servings: z.number().optional().meta({ description: 'How many portions the recipe makes' }),
    servings_text: z
      .string()
      .optional()
      .meta({ description: 'What a portion is called at the site, e.g. "st" or "servings"' }),
    site_recipe_id: z.string().optional().meta({ description: "The recipe's lasting id at the site" }),
    source_updated_at: z
      .string()
      .optional()
      .meta({ description: 'When the recipe was last edited at the site' }),
    title: z.string(),
    total_weight_g: z.number().optional(),
    url: z.string(),
    weight_basis: z.enum(['finished', 'ingredients']).optional().meta({
      description:
        '`finished`: the finished food was weighed. `ingredients`: the sum of the ingredients, so the finished food holds more per 100 g than stated.',
    }),
  })
  .meta({ description: 'A recipe as read from its page; nothing is stored', id: 'RecipePreview' })

export type RecipePreview = z.infer<typeof recipePreviewSchema>

export const recipePreviewResponseSchema = createDataResponseSchema(recipePreviewSchema).meta({
  id: 'RecipePreviewResponse',
})

export type RecipePreviewResponse = z.infer<typeof recipePreviewResponseSchema>

export const importRecipeBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .optional()
      .meta({ description: "Name of the food item. Defaults to the recipe's title." }),
    nutrients: recipeNutrientsSchema.optional().meta({
      description: 'Typed values per portion. Used only when the page has no usable numbers of its own.',
    }),
    url: recipeUrlSchema,
  })
  .meta({
    description:
      "Store the recipe at a web address as the person's own food item. Importing the same recipe again returns the food item it already is.",
    id: 'ImportRecipeBody',
  })

export type ImportRecipeBody = z.infer<typeof importRecipeBodySchema>

export const recipeSourceSchema = z
  .object({
    fetched_at: z.string().meta({ description: 'When the recipe was read' }),
    format: recipeFormatSchema,
    host: z.string(),
    image_url: z.string().optional(),
    minimum_fields: minimumFieldsSchema,
    nutrition_state: recipeSourceNutritionStateSchema,
    servings_text: z.string().optional(),
    site_recipe_id: z.string().optional(),
    source_updated_at: z.string().optional(),
    url: z.string(),
  })
  .meta({ description: 'The recipe page a food item was imported from', id: 'RecipeSource' })

export type RecipeSource = z.infer<typeof recipeSourceSchema>

export const recentRecipesQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5)
      .meta({ description: 'Maximum number of recipes to return' }),
  })
  .meta({ description: 'List the recipes used lately', id: 'RecentRecipesQuery' })

export type RecentRecipesQuery = z.infer<typeof recentRecipesQuerySchema>

export const recentRecipeSchema = z
  .object({
    calories: z.number().optional().meta({
      description: 'Energy in kcal of `default_quantity` of `unit`. Absent when unknown.',
    }),
    calories_is_minimum: z.boolean().meta({ description: 'Whether to show `calories` as "at least"' }),
    default_quantity: z.number().optional(),
    fetched_at: iso8601DateTimeSchema.meta({ description: 'When the recipe was read' }),
    food_item_id: z.string().uuid(),
    host: z.string().meta({ description: 'The site, for credit' }),
    image_url: z.string().optional(),
    last_used_at: iso8601DateTimeSchema.optional().meta({
      description: 'Time of the latest meal with it. Absent when it was never logged.',
    }),
    name: z.string(),
    nutrition_state: recipeSourceNutritionStateSchema,
    unit: z.string().optional().meta({ description: "The food item's default unit" }),
    url: z.string(),
  })
  .meta({ description: 'A food item imported from a recipe page, with its latest use', id: 'RecentRecipe' })

export type RecentRecipe = z.infer<typeof recentRecipeSchema>

export const recentRecipesResponseSchema = createDataArrayResponseSchema(recentRecipeSchema).meta({
  id: 'RecentRecipesResponse',
})

export type RecentRecipesResponse = z.infer<typeof recentRecipesResponseSchema>
