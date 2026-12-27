/** Finds the foods the lines of a recipe may be, for a person to choose from. See docs/features/recipes.md. */

import type { RecipeIngredientCandidate, RecipeIngredientLine } from '@aurboda/api-spec'

import { ingredientAmountFor, NUTRIENT_FIELDS } from '@aurboda/api-spec'

import type { FoodItemPortionRow } from '../../db/food-item-portions.ts'
import type { IngredientFoodMatchRow } from '../../db/ingredient-food-matches.ts'
import type { MergedFoodItem } from '../food-items.ts'
import type { RecipeFoods } from './foods.ts'

import { mapWithConcurrency } from '../../utils.ts'
import { addsNothing, ingredientNameKey, type IngredientRow } from './ingredient-rows.ts'
import { lastWord, relevantFoods } from './relevant-foods.ts'

const MAX_CANDIDATES = 5
const MAX_SEARCHED_LINES = 60
const SEARCHED_AT_ONCE = 5
/** More than are shown, since those that are something else or cannot be counted are left out. */
const SEARCH_LIMIT = 20
const MIN_SEARCHED_WORD = 3

const MACROS = NUTRIENT_FIELDS.filter(({ category }) => category === 'macro').map(({ name }) => name)

export interface MatchIngredientsDeps extends Pick<RecipeFoods, 'getById' | 'search'> {
  /** By the id of the food. */
  minimumFieldsOf: (user: string, foods: MergedFoodItem[]) => Promise<Map<string, string[]>>
  portionsOf: (user: string, foodItemIds: string[]) => Promise<Map<string, FoodItemPortionRow[]>>
  /** By the key of the ingredient's name. */
  rememberedMatches: (user: string, nameKeys: string[]) => Promise<Map<string, IngredientFoodMatchRow>>
}

interface FoundFoods {
  foods: MergedFoodItem[]
  match?: IngredientFoodMatchRow
}

const canBeCounted = (food: MergedFoodItem): boolean =>
  typeof food.calories === 'number' && Boolean(food.default_quantity)

const candidateOf = (
  row: IngredientRow,
  food: MergedFoodItem,
  { minimumFields = [], portionRows = [] }: { minimumFields?: string[]; portionRows?: FoodItemPortionRow[] },
  match: IngredientFoodMatchRow | undefined,
): RecipeIngredientCandidate => {
  const portions = portionRows.map(({ base_equivalent, id, label_unit }) => ({
    base_equivalent,
    id,
    label_unit,
  }))
  const minimum_fields = MACROS.filter((field) => minimumFields.includes(field))
  const remembered = match?.food_item_id === food.id
  const known =
    remembered && match.measure && match.base_amount !== undefined && match.base_unit
      ? { base_amount: match.base_amount, base_unit: match.base_unit, measure: match.measure }
      : undefined
  return {
    default_quantity: food.default_quantity,
    default_unit: food.default_unit,
    food_item_id: food.id,
    icon: food.icon as string | undefined,
    ...(minimum_fields.length > 0 && { minimum_fields }),
    name: food.name,
    nutrients: Object.fromEntries(
      MACROS.flatMap((field) => (typeof food[field] === 'number' ? [[field, food[field]]] : [])),
    ),
    portions,
    remembered,
    source: food.source,
    suggested: ingredientAmountFor(row, { default_unit: food.default_unit, portions }, known),
  }
}

/** `recipeFoodId` is the food the recipe itself is, which cannot be an ingredient of it. */
export const matchIngredients = async (
  user: string,
  rows: IngredientRow[],
  recipeFoodId: string | undefined,
  { getById, minimumFieldsOf, portionsOf, rememberedMatches, search }: MatchIngredientsDeps,
): Promise<RecipeIngredientLine[]> => {
  const names = new Map<string, string>()
  for (const row of rows.slice(0, MAX_SEARCHED_LINES)) {
    const key = ingredientNameKey(row.name)
    if (row.name && key && !names.has(key) && !addsNothing(row)) names.set(key, row.name)
  }
  const matches = await rememberedMatches(user, [...names.keys()])

  const usable = async (words: string): Promise<MergedFoodItem[]> =>
    relevantFoods(words, await search(user, words, SEARCH_LIMIT)).filter(
      (food) => canBeCounted(food) && food.id !== recipeFoodId,
    )

  const findFoods = async ([key, name]: [string, string]): Promise<[string, FoundFoods]> => {
    const match = matches.get(key)
    const remembered =
      match && match.food_item_id !== recipeFoodId ? await getById(user, match.food_item_id) : null
    const byName = await usable(name)
    const word = lastWord(name) ?? ''
    const canRetry = word.length >= MIN_SEARCHED_WORD && word !== name
    const found = byName.length === 0 && canRetry ? await usable(word) : byName
    const foods = [
      ...(remembered && canBeCounted(remembered) ? [remembered] : []),
      ...found.filter(({ id }) => id !== remembered?.id),
    ].slice(0, MAX_CANDIDATES)
    return [key, { foods, match }]
  }
  const found = new Map(await mapWithConcurrency([...names], SEARCHED_AT_ONCE, findFoods))

  const byId = new Map([...found.values()].flatMap(({ foods }) => foods.map((food) => [food.id, food])))
  const [minimums, portions] = await Promise.all([
    minimumFieldsOf(user, [...byId.values()]),
    portionsOf(user, [...byId.keys()]),
  ])

  return rows.map((row, i) => {
    const adds_nothing = addsNothing(row)
    const own = adds_nothing || i >= MAX_SEARCHED_LINES ? undefined : found.get(ingredientNameKey(row.name))
    return {
      adds_nothing,
      amount: row.amount,
      candidates: (own?.foods ?? []).map((food) =>
        candidateOf(
          row,
          food,
          { minimumFields: minimums.get(food.id), portionRows: portions.get(food.id) },
          own?.match,
        ),
      ),
      line: row.text,
      name: row.name,
      unit: row.unit,
    }
  })
}
