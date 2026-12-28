/** A recipe kept as a composite of the foods its ingredients were matched to. See docs/features/recipes.md. */

import type { ImportRecipeIngredient } from '@aurboda/api-spec'

import { ingredientMeasure, isSameMeasure } from '@aurboda/api-spec'

import type { FoodItemIngredientInput } from '../../db/food-item-ingredients.ts'
import type { IngredientFoodMatchRow } from '../../db/ingredient-food-matches.ts'
import type { RecipeFoods } from './foods.ts'
import type { RecipeRead } from './types.ts'

import { getFoodItemPortionById } from '../../db/food-item-portions.ts'
import { isClientFacingError } from '../../http-error.ts'
import { mapWithConcurrency } from '../../utils.ts'
import { ingredientScale, prepareIngredientInputs } from '../food-items.ts'
import { DEFAULT_UNIT, GRAM } from './food-item.ts'
import { addsNothing, ingredientNameKey, type IngredientRow } from './ingredient-rows.ts'

const CHECKED_AT_ONCE = 5

export interface MatchedIngredient {
  /** The text of the recipe's line. */
  line: string
  input: FoodItemIngredientInput
  /** How much it is of the food's `base_unit`. */
  base_amount: number
  base_unit?: string
}

type Checked = { ingredient: MatchedIngredient } | { error: string }

const checkedIngredient = async (
  user: string,
  { getById }: Pick<RecipeFoods, 'getById'>,
  { food_item_id, line, ...amount }: ImportRecipeIngredient,
): Promise<Checked> => {
  const food = await getById(user, food_item_id)
  if (!food) return { error: `Food item not found: ${food_item_id}, for "${line}"` }
  const refused = (why: string): Checked => ({ error: `"${food.name}" cannot be used for "${line}": ${why}` })
  try {
    const [input] = await prepareIngredientInputs(user, [
      { ...amount, ingredient_food_item_id: food_item_id },
    ])
    if (input.quantity <= 0) return refused('the quantity must be more than 0')
    if (!food.default_quantity) return refused('it has no default quantity to count from')
    if (typeof food.calories !== 'number') return refused('it has no energy value')
    const portion = input.food_item_portion_id
      ? await getFoodItemPortionById(user, input.food_item_portion_id)
      : null
    const scale = ingredientScale({ food, portion, row: input })
    if (scale === undefined) return refused(`${input.unit} cannot be converted to ${food.default_unit}`)
    return {
      ingredient: { base_amount: scale * food.default_quantity, base_unit: food.default_unit, input, line },
    }
  } catch (error) {
    if (!isClientFacingError(error)) throw error
    return refused(error.message)
  }
}

/** The ingredients as they can be stored, or why the first that cannot be is refused. */
export const checkIngredients = async (
  user: string,
  foods: Pick<RecipeFoods, 'getById'>,
  ingredients: ImportRecipeIngredient[],
): Promise<{ kind: 'ok'; ingredients: MatchedIngredient[] } | { kind: 'bad_ingredients'; error: string }> => {
  const checked = await mapWithConcurrency(ingredients, CHECKED_AT_ONCE, (ingredient) =>
    checkedIngredient(user, foods, ingredient),
  )
  const refused = checked.find((result) => 'error' in result)
  if (refused) return { error: refused.error, kind: 'bad_ingredients' }
  return {
    ingredients: checked.flatMap((result) => ('ingredient' in result ? result.ingredient : [])),
    kind: 'ok',
  }
}

/** Counted in portions when the recipe says how many it makes, else as one whole recipe. */
export const matchedFoodItem = ({
  servings,
  servings_text = DEFAULT_UNIT,
}: Pick<RecipeRead, 'servings' | 'servings_text'>): {
  default_quantity: number
  default_unit: string
  /** Without it a meal would be filled in with the whole recipe. */
  default_log_quantity?: number
  portions: { base_equivalent: number; label_unit: string }[]
} =>
  servings === undefined
    ? { default_quantity: 1, default_unit: 'recipe', portions: [] }
    : {
        default_log_quantity: servings_text === GRAM ? 100 : 1,
        default_quantity: servings,
        default_unit: servings_text,
        portions: servings_text === 'recipe' ? [] : [{ base_equivalent: servings, label_unit: 'recipe' }],
      }

/** How many ingredients the food has when nothing is left out: those given, and one for each other line. */
export const countIngredientLines = (
  rows: IngredientRow[],
  given: Pick<MatchedIngredient, 'line'>[],
): number => {
  const unused = given.map(({ line }) => line)
  const leftOut = rows.filter((row) => {
    const place = unused.indexOf(row.text)
    if (place === -1) return !addsNothing(row)
    unused.splice(place, 1)
    return false
  })
  return given.length + leftOut.length
}

/** What to suggest the next time an ingredient has one of these names. */
export const matchesToRemember = (
  rows: IngredientRow[],
  ingredients: MatchedIngredient[],
): IngredientFoodMatchRow[] =>
  ingredients.flatMap(({ base_amount, base_unit, input, line }) => {
    const row = rows.find(({ text }) => text === line)
    const name_key = ingredientNameKey(row?.name)
    if (!row || !name_key) return []
    const match = { food_item_id: input.ingredient_food_item_id, name_key }
    if (row.amount === undefined || base_unit === undefined || isSameMeasure(row.unit, base_unit)) {
      return [match]
    }
    const { factor, measure } = ingredientMeasure(row.unit)
    return [{ ...match, base_amount: base_amount / (row.amount * factor), base_unit, measure }]
  })
