/** Recipes read from a web address (docs/features/recipes.md). */

import { z } from 'zod'

import { createDataArrayResponseSchema, createDataResponseSchema, iso8601DateTimeSchema } from './common.ts'
import { ingredientAmountFields, withIngredientAmount } from './food-item-ingredients.ts'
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
  .enum([...recipeNutritionStateSchema.options, 'typed', 'matched'])
  .meta({
    description:
      'As `RecipeNutritionState`, plus two for a page that had no numbers: `typed`, when the person typed them at import, and `matched`, when they are worked out from ingredients the person matched to foods.',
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

export const recipePageStatusSchema = z.enum(['read', 'gone', 'unreadable', 'needs_sign_in']).meta({
  description:
    'Whether the page of a saved recipe could be read now: `read`; `gone` (the page is not there or has no recipe any more); `unreadable` (it did not answer); `needs_sign_in` (it is private and the sign-in to its collection is missing or has ended).',
  id: 'RecipePageStatus',
})

export type RecipePageStatus = z.infer<typeof recipePageStatusSchema>

export const recipeSavedSchema = z
  .object({
    changed: z.boolean().meta({
      description:
        'Whether the recipe has other numbers at its site now than when it was read. Import it with `refresh` to take them; when the page has none any more (`nutrition_state: "none"`) there is nothing to take.',
    }),
    changed_fields: z.array(z.string()).meta({
      description:
        'The nutrients whose value a refresh would change. Can be empty while `changed` is true, when only a weight, the number of portions or what is a minimum changed.',
    }),
    edited_by_hand: z.boolean().meta({
      description:
        "Whether the food's values or weights were edited since the recipe was read. A refresh replaces them.",
    }),
    fetched_at: iso8601DateTimeSchema.meta({ description: 'When the stored numbers were read' }),
    food_item_id: z.string().uuid(),
    minimum_fields: z
      .array(z.string())
      .meta({ description: 'Nutrient fields whose stored value is a minimum' }),
    name: z.string().meta({ description: 'What the food is called in the library' }),
    nutrition_state: recipeNutritionStateSchema,
    page_status: recipePageStatusSchema,
    per_100_g: recipeNutrientsSchema.optional(),
    per_portion: recipeNutrientsSchema.optional(),
    portion_weight_g: z.number().optional(),
    servings: z.number().optional().meta({ description: 'How many portions the stored recipe makes' }),
    servings_text: z
      .string()
      .optional()
      .meta({ description: 'The unit the food is counted in, when it is per portion' }),
    total_weight_g: z.number().optional(),
  })
  .meta({
    description:
      'The food item a recipe already is, with its numbers as stored: those a meal gets, which can differ from the numbers on the page',
    id: 'RecipeSaved',
  })

export type RecipeSaved = z.infer<typeof recipeSavedSchema>

/** The numbers amounts are worked out from: those of the page, or those stored for a saved recipe. */
export type RecipeNumbers = Pick<
  RecipeSaved,
  | 'minimum_fields'
  | 'nutrition_state'
  | 'per_100_g'
  | 'per_portion'
  | 'portion_weight_g'
  | 'servings'
  | 'servings_text'
  | 'total_weight_g'
>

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
    saved: recipeSavedSchema.optional().meta({
      description:
        'What is stored of the recipe, when it is in the library. While its `page_status` is not `read`, the other fields of the preview are filled from it.',
    }),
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

export const recipeIngredientsBodySchema = z.object({ url: recipeUrlSchema }).meta({
  description: "Read a recipe's ingredients and look for the foods they are, storing nothing",
  id: 'RecipeIngredientsBody',
})

export type RecipeIngredientsBody = z.infer<typeof recipeIngredientsBodySchema>

const recipeIngredientPortionSchema = z
  .object({ base_equivalent: z.number(), id: z.string().uuid(), label_unit: z.string() })
  .meta({ description: 'A unit of a food, as a number of its `default_unit`', id: 'RecipeIngredientPortion' })

export const recipeIngredientCandidateSchema = z
  .object({
    default_quantity: z.number().optional(),
    default_unit: z.string().optional(),
    food_item_id: z.string().uuid(),
    icon: z.string().optional(),
    minimum_fields: z.array(z.string()).optional().meta({
      description: 'Those of `nutrients` that are minimums: say "at least". Absent when there are none.',
    }),
    name: z.string(),
    nutrients: nutrientFieldsSchema
      .pick({ calories: true, carbs: true, fat: true, fiber: true, protein: true })
      .meta({
        description: 'The main nutrients in `default_quantity` of `default_unit`',
        id: 'RecipeIngredientNutrients',
      }),
    portions: z
      .array(recipeIngredientPortionSchema)
      .meta({ description: "The food's other units, each as a number of `default_unit`" }),
    remembered: z.boolean().meta({
      description: 'Whether the person chose this food for an ingredient of the same name before',
    }),
    source: z.string(),
    suggested: z.object(ingredientAmountFields).optional().meta({
      description:
        "The line's amount in a unit of the food, to send as it is in `ingredients`. Absent when it cannot be told, as for a volume of a food that is counted in grams: then ask the person.",
      id: 'RecipeIngredientAmount',
    }),
  })
  .meta({ description: 'A food an ingredient line may be', id: 'RecipeIngredientCandidate' })

export type RecipeIngredientCandidate = z.infer<typeof recipeIngredientCandidateSchema>

export const recipeIngredientLineSchema = z
  .object({
    adds_nothing: z.boolean().meta({
      description: 'True for water, which has nothing to count: leave it out of `ingredients`',
    }),
    amount: z.number().optional().meta({
      description:
        'As the line gives it, or the size of the package when it gives that: "1 can (400 ml)" is 400 `ml`, and "2 fillets à 150 g" is 300 `g`.',
    }),
    candidates: z
      .array(recipeIngredientCandidateSchema)
      .meta({ description: 'At most five, the best first. Empty when no food was found.' }),
    line: z.string().meta({ description: 'The text of the line, to send back as `line`' }),
    name: z.string().optional().meta({ description: 'What the ingredient is called, without its amount' }),
    unit: z.string().optional().meta({
      description:
        'Of `amount`, as written, also when that is the size of a package; absent for a count of pieces',
    }),
  })
  .meta({ description: "One line of a recipe's ingredient list", id: 'RecipeIngredientLine' })

export type RecipeIngredientLine = z.infer<typeof recipeIngredientLineSchema>

export const recipeIngredientsSchema = z
  .object({
    lines: z.array(recipeIngredientLineSchema).meta({ description: 'In the order of the page' }),
    servings: z.number().optional().meta({ description: 'How many portions the recipe makes' }),
    servings_text: z.string().optional().meta({ description: 'What a portion is called at the site' }),
    title: z.string(),
  })
  .meta({ description: "A recipe's ingredients with the foods they may be", id: 'RecipeIngredients' })

export type RecipeIngredients = z.infer<typeof recipeIngredientsSchema>

export const recipeIngredientsResponseSchema = createDataResponseSchema(recipeIngredientsSchema).meta({
  id: 'RecipeIngredientsResponse',
})

export type RecipeIngredientsResponse = z.infer<typeof recipeIngredientsResponseSchema>

export const importRecipeIngredientSchema = withIngredientAmount(
  z.object({
    food_item_id: z
      .string()
      .uuid()
      .meta({ description: "The food the ingredient is: one of the person's own or of the shared library" }),
    ...ingredientAmountFields,
    line: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .meta({ description: "The text of the recipe's ingredient line this is" }),
  }),
).meta({ description: 'An ingredient of a recipe, matched to a food', id: 'ImportRecipeIngredient' })

export type ImportRecipeIngredient = z.infer<typeof importRecipeIngredientSchema>

export const importRecipeBodySchema = z
  .object({
    ingredients: z.array(importRecipeIngredientSchema).min(1).max(100).optional().meta({
      description:
        'The ingredients as foods, which the person has confirmed. The recipe is then stored as a composite food whose values are worked out from them. A line of the page that is left out makes every value a minimum, except water. Used only when the page has no usable numbers of its own and the recipe is not a food item yet, and then instead of `nutrients`.',
    }),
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
    refresh: z.boolean().default(false).meta({
      description:
        "For a recipe that is already a food item: replace the food's values, weights and picture with what the page says now (a weight or number of portions the page no longer gives is kept). Its name, icon, default amount and own units are kept, and so are the numbers of meals already logged. Changes nothing when the page has no numbers and none are given in `nutrients`.",
    }),
    url: recipeUrlSchema,
  })
  .meta({
    description:
      "Store the recipe at a web address as the person's own food item. Importing the same recipe again returns the food item it already is, unchanged unless `refresh` is set.",
    id: 'ImportRecipeBody',
  })

export type ImportRecipeBody = z.infer<typeof importRecipeBodySchema>

/** As it is sent, where `refresh` can be left out. */
export type ImportRecipeInput = z.input<typeof importRecipeBodySchema>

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
      description: 'Energy in kcal of `default_quantity` of `default_unit`. Absent when unknown.',
    }),
    calories_is_minimum: z.boolean().meta({ description: 'Whether to show `calories` as "at least"' }),
    default_quantity: z.number().optional(),
    default_unit: z.string().optional(),
    fetched_at: iso8601DateTimeSchema.meta({ description: 'When the recipe was read' }),
    food_item_id: z.string().uuid(),
    host: z.string().meta({ description: 'The site, for credit' }),
    image_url: z.string().optional(),
    last_used_at: iso8601DateTimeSchema.optional().meta({
      description: 'Time of the latest meal with it. Absent when it was never logged.',
    }),
    name: z.string(),
    nutrition_state: recipeSourceNutritionStateSchema,
    url: z.string(),
  })
  .meta({ description: 'A food item imported from a recipe page, with its latest use', id: 'RecentRecipe' })

export type RecentRecipe = z.infer<typeof recentRecipeSchema>

export const recentRecipesResponseSchema = createDataArrayResponseSchema(recentRecipeSchema).meta({
  id: 'RecentRecipesResponse',
})

export type RecentRecipesResponse = z.infer<typeof recentRecipesResponseSchema>

export const recipeSiteKindSchema = z.enum(['byggvir', 'site']).meta({
  description: '`byggvir`: a Byggvir collection. `site`: any other site.',
  id: 'RecipeSiteKind',
})

export type RecipeSiteKind = z.infer<typeof recipeSiteKindSchema>

export const recipeSiteSearchKindSchema = z.enum(['byggvir']).meta({
  description:
    "How the site is searched. `byggvir`: through Byggvir's API, its public recipes, and the private ones and drafts when the person has signed in there.",
  id: 'RecipeSiteSearchKind',
})

export type RecipeSiteSearchKind = z.infer<typeof recipeSiteSearchKindSchema>

export const recipeSiteConnectionSchema = z
  .object({
    connected: z.boolean().meta({ description: 'Whether the person has signed in to the collection' }),
    connected_at: iso8601DateTimeSchema.optional().meta({ description: 'When they signed in' }),
    needs_sign_in: z.boolean().meta({
      description:
        'True when the collection no longer accepts the sign-in: only its public recipes are reached until the person signs in again',
    }),
  })
  .meta({
    description:
      "The person's sign-in to a Byggvir collection, which lets Aurboda read their private recipes",
    id: 'RecipeSiteConnection',
  })

export type RecipeSiteConnection = z.infer<typeof recipeSiteConnectionSchema>

export const recipeSiteSchema = z
  .object({
    connection: recipeSiteConnectionSchema
      .optional()
      .meta({ description: 'Only for a Byggvir collection; other sites have no sign-in' }),
    created_at: iso8601DateTimeSchema,
    host: z.string(),
    id: z.string().uuid().meta({ description: 'Recipe site ID' }),
    kind: recipeSiteKindSchema,
    name: z.string(),
    origin: z.string().meta({ description: '`https://host`, with the port when there is one' }),
    search_kind: recipeSiteSearchKindSchema
      .nullable()
      .meta({ description: 'How the site is searched; null when it is only listed' }),
    sort_order: z.number().int().meta({ description: 'The list is sorted by it, lowest first' }),
  })
  .meta({ description: 'A recipe site the person keeps in their list', id: 'RecipeSite' })

export type RecipeSite = z.infer<typeof recipeSiteSchema>

export const recipeSitesResponseSchema = createDataArrayResponseSchema(recipeSiteSchema).meta({
  id: 'RecipeSitesResponse',
})

export type RecipeSitesResponse = z.infer<typeof recipeSitesResponseSchema>

export const recipeSiteResponseSchema = createDataResponseSchema(recipeSiteSchema).meta({
  id: 'RecipeSiteResponse',
})

export type RecipeSiteResponse = z.infer<typeof recipeSiteResponseSchema>

export const connectRecipeSiteResponseSchema = createDataResponseSchema(
  z
    .object({
      authorize_url: z.string().meta({
        description:
          'Where to send the person’s browser to approve at the collection; it works for ten minutes',
      }),
    })
    .meta({ description: 'A started sign-in to a Byggvir collection', id: 'RecipeSiteSignIn' }),
).meta({ id: 'ConnectRecipeSiteResponse' })

export type ConnectRecipeSiteResponse = z.infer<typeof connectRecipeSiteResponseSchema>

export const recipeSitesClientDocumentSchema = z
  .object({
    client_id: z.string().meta({ description: 'The address of this document' }),
    client_name: z.string(),
    client_uri: z.string(),
    grant_types: z.array(z.string()),
    redirect_uris: z.array(z.string()),
    response_types: z.array(z.string()),
    scope: z.string(),
    token_endpoint_auth_method: z.string(),
  })
  .meta({
    description: 'The OAuth Client ID Metadata Document Aurboda signs in to Byggvir collections with',
    id: 'RecipeSitesClientDocument',
  })

export type RecipeSitesClientDocument = z.infer<typeof recipeSitesClientDocumentSchema>

export const addRecipeSiteBodySchema = z
  .object({
    url: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .meta({ description: 'Any https address at the site. Only its origin is kept.' }),
  })
  .meta({ description: 'Add a recipe site by its address', id: 'AddRecipeSiteBody' })

export type AddRecipeSiteBody = z.infer<typeof addRecipeSiteBodySchema>

export const RECIPE_SITE_NAME_MAX = 80

export const updateRecipeSiteBodySchema = z
  .object({
    name: z.string().trim().min(1).max(RECIPE_SITE_NAME_MAX).optional(),
    sort_order: z.number().int().min(0).max(1_000_000).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Give at least one field to change',
    path: ['name'],
  })
  .meta({ description: 'Fields of a recipe site to change; at least one', id: 'UpdateRecipeSiteBody' })

export type UpdateRecipeSiteBody = z.infer<typeof updateRecipeSiteBodySchema>

export const RECIPE_SEARCH_MIN = 3
export const RECIPE_SEARCH_MAX = 100

export const recipeSearchQuerySchema = z
  .object({
    q: z
      .string()
      .trim()
      .min(RECIPE_SEARCH_MIN)
      .max(RECIPE_SEARCH_MAX)
      .meta({ description: 'What to look for' }),
    site_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Search only this site. Without it, every site that can be searched.' }),
  })
  .meta({ description: "Search the person's recipe sites", id: 'RecipeSearchQuery' })

export type RecipeSearchQuery = z.infer<typeof recipeSearchQuerySchema>

export const recipeSearchResultSchema = z
  .object({
    description: z.string().optional(),
    food_item_id: z.string().uuid().optional().meta({
      description: 'The food item this recipe already is in the library. Absent when it is not imported.',
    }),
    image_url: z.string().optional(),
    title: z.string(),
    url: z.string().meta({ description: "The recipe's page, to preview or import it by" }),
    visibility: z.enum(['public', 'private', 'draft']).meta({
      description:
        'Who can see the recipe at the site. `private` and `draft` are found only when the person has signed in there.',
    }),
  })
  .meta({ description: 'A recipe found at a site', id: 'RecipeSearchResult' })

export type RecipeSearchResult = z.infer<typeof recipeSearchResultSchema>

export const recipeSiteSearchSchema = z
  .object({
    results: z.array(recipeSearchResultSchema).meta({ description: 'At most ten; empty when it failed' }),
    site: recipeSiteSchema,
    status: z.enum(['ok', 'failed', 'needs_sign_in']).meta({
      description:
        '`failed`: the site could not be searched now. `needs_sign_in`: the sign-in there no longer works, so the results are only its public recipes.',
    }),
  })
  .meta({ description: 'What one site answered', id: 'RecipeSiteSearch' })

export type RecipeSiteSearch = z.infer<typeof recipeSiteSearchSchema>

export const recipeSearchSchema = z
  .object({
    rate_limited: z.boolean().optional().meta({
      description: 'True when sites were not asked since too many recipes were read within a minute',
    }),
    sites: z
      .array(recipeSiteSearchSchema)
      .meta({ description: 'One per searched site, in the order of the list' }),
  })
  .meta({ description: 'What the recipe sites answered, by site', id: 'RecipeSearch' })

export type RecipeSearch = z.infer<typeof recipeSearchSchema>

export const recipeSearchResponseSchema = createDataResponseSchema(recipeSearchSchema).meta({
  id: 'RecipeSearchResponse',
})

export type RecipeSearchResponse = z.infer<typeof recipeSearchResponseSchema>

export const recipeSiteSuggestionSchema = z
  .object({
    host: z.string(),
    last_used_at: iso8601DateTimeSchema.meta({ description: 'When a recipe was last imported from it' }),
    origin: z.string().meta({ description: 'The address to add it by' }),
    recipe_count: z.number().int().meta({ description: 'How many of the foods are recipes from it' }),
  })
  .meta({
    description: 'A site the person has imported recipes from and not listed',
    id: 'RecipeSiteSuggestion',
  })

export type RecipeSiteSuggestion = z.infer<typeof recipeSiteSuggestionSchema>

export const recipeSiteSuggestionsResponseSchema = createDataArrayResponseSchema(
  recipeSiteSuggestionSchema,
).meta({ id: 'RecipeSiteSuggestionsResponse' })

export type RecipeSiteSuggestionsResponse = z.infer<typeof recipeSiteSuggestionsResponseSchema>
