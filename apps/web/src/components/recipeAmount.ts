import type { FoodItemDetail, FoodItemPortion, NutrientFields, RecipeSaved } from '@aurboda/api-spec'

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

/** What an amount is counted in: the recipe's own unit, grams, or a part (0 to 1) of the whole recipe. */
export type RecipeAmountMode = 'unit' | 'grams' | 'share'

export type RecipeMealRow =
  | { portion: FoodItemPortion; portion_count: number }
  | { quantity: number; unit?: string }

const GRAM = 'g'
const WHOLE_RECIPE = 'recipe'

/**
 * The ways to count that the stored food item can express. A recipe whose own unit is called "g" or
 * "recipe" gets no such portion at import, so that way is not offered for it.
 */
export const recipeAmountModes = (recipe: RecipeNumbers): RecipeAmountMode[] => {
  if (recipe.per_portion) {
    return [
      'unit',
      ...(recipe.portion_weight_g !== undefined && recipe.servings_text !== GRAM ? (['grams'] as const) : []),
      ...(recipe.servings !== undefined && recipe.servings_text !== WHOLE_RECIPE ? (['share'] as const) : []),
    ]
  }
  if (!recipe.per_100_g) return []
  return recipe.total_weight_g === undefined ? ['grams'] : ['grams', 'share']
}

const scaled = (nutrients: NutrientFields | undefined, factor: number | undefined): NutrientFields => {
  if (!nutrients || factor === undefined) return {}
  return Object.fromEntries(
    Object.entries(nutrients).flatMap(([field, value]) =>
      typeof value === 'number' ? [[field, value * factor]] : [],
    ),
  )
}

/** The nutrients in an amount of the recipe. An unknown one stays out. */
export const recipeAmountValues = (
  recipe: RecipeNumbers,
  mode: RecipeAmountMode,
  amount: number,
): NutrientFields => {
  const { per_100_g, per_portion, portion_weight_g, servings, total_weight_g } = recipe
  if (mode === 'unit') return scaled(per_portion, amount)
  if (mode === 'grams') {
    return per_100_g
      ? scaled(per_100_g, amount / 100)
      : scaled(per_portion, portion_weight_g && amount / portion_weight_g)
  }
  return per_portion
    ? scaled(per_portion, servings && amount * servings)
    : scaled(per_100_g, total_weight_g && (amount * total_weight_g) / 100)
}

const roundedCount = (count: number): number => Math.round(count * 10_000) / 10_000

/**
 * The meal row for an amount of an imported recipe. Undefined when the food item has no unit for it
 * any more: the person may have edited it since the card was opened.
 */
export const mealRowForAmount = (
  detail: FoodItemDetail,
  mode: RecipeAmountMode,
  amount: number,
): RecipeMealRow | undefined => {
  const unit = detail.default_unit
  const inBaseUnit = { quantity: roundedCount(amount), unit }
  if (mode === 'unit') {
    return unit === GRAM && detail.recipe_source?.servings_text !== GRAM ? undefined : inBaseUnit
  }
  if (mode === 'grams' && unit === GRAM) return inBaseUnit
  const label = mode === 'grams' ? GRAM : WHOLE_RECIPE
  const portion = detail.portions?.find((p) => p.label_unit === label)
  return portion && { portion, portion_count: roundedCount(amount) }
}
