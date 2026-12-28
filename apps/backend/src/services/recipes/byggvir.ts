import type { NutrientFields, RecipeMissingIngredient, RecipeNutritionState } from '@aurboda/api-spec'

import type { RecipeRead } from './types.ts'

import { BYGGVIR_NUTRIENTS, byggvirNutrients } from './byggvir-nutrients.ts'
import { type IngredientRow, parseIngredientLine, withPackageSize } from './ingredient-rows.ts'
import {
  httpsUrl,
  isoTime,
  isRecord,
  MAX_INGREDIENT,
  MAX_INGREDIENTS,
  MAX_TITLE,
  MAX_UNIT,
  pageText,
  positiveNumber,
} from './text.ts'

const NUTRITION_STATES: Readonly<Record<string, RecipeNutritionState>> = {
  at_least: 'at_least',
  complete: 'full',
  nearly: 'full',
}

/** The JSON names the page without its key, so an address with one has to be kept to stay readable. */
const pageAddress = (jsonUrl: unknown, given: URL): string => {
  const own = httpsUrl(jsonUrl)
  if (own === undefined || given.searchParams.has('key') || new URL(own).host !== given.host) {
    return given.href
  }
  return own
}

const missingIngredients = (missing: unknown): RecipeMissingIngredient[] =>
  (Array.isArray(missing) ? missing : [])
    .slice(0, MAX_INGREDIENTS)
    .filter(isRecord)
    .flatMap(({ name, reason, share }) => {
      const text = pageText(name, MAX_INGREDIENT)
      if (text === undefined) return []
      return [
        {
          name: text,
          reason: pageText(reason, MAX_UNIT) ?? 'no_values',
          ...(typeof share === 'number' && { share }),
        },
      ]
    })

const minimumFields = (state: RecipeNutritionState, atLeast: unknown, values: NutrientFields): string[] => {
  if (state === 'at_least') return Object.keys(values)
  return (Array.isArray(atLeast) ? atLeast : []).flatMap((id) =>
    typeof id === 'string' && Object.hasOwn(BYGGVIR_NUTRIENTS, id) ? [BYGGVIR_NUTRIENTS[id]] : [],
  )
}

type ByggvirNutrition = Pick<
  RecipeRead,
  | 'minimum_fields'
  | 'nutrition_state'
  | 'per_100_g'
  | 'per_portion'
  | 'portion_weight_g'
  | 'servings'
  | 'total_weight_g'
  | 'weight_basis'
>

/** With `incomplete` even the weights are unreliable, so nothing but the ingredient list is used. */
const readNutrition = (nutrition: unknown): ByggvirNutrition => {
  const none: ByggvirNutrition = { minimum_fields: [], nutrition_state: 'none' }
  if (!isRecord(nutrition)) return none
  const state = Object.hasOwn(NUTRITION_STATES, String(nutrition.state))
    ? NUTRITION_STATES[String(nutrition.state)]
    : 'none'
  const per100g = byggvirNutrients(nutrition.per_100_g)
  if (state === 'none' || Object.keys(per100g).length === 0) return none

  const perPortion = isRecord(nutrition.per_portion) ? byggvirNutrients(nutrition.per_portion) : undefined
  const basis = nutrition.weight_basis
  return {
    minimum_fields: minimumFields(state, nutrition.at_least, perPortion ?? per100g),
    nutrition_state: state,
    per_100_g: per100g,
    per_portion: perPortion,
    portion_weight_g: positiveNumber(nutrition.portion_weight_g),
    servings: positiveNumber(nutrition.portions),
    total_weight_g: positiveNumber(nutrition.weight_g),
    weight_basis: basis === 'finished' || basis === 'ingredients' ? basis : undefined,
  }
}

/** The amount and the food are taken as Byggvir gives them; what it leaves out is read from the text. */
const ingredientRows = (ingredients: unknown): IngredientRow[] =>
  (Array.isArray(ingredients) ? ingredients : [])
    .filter(isRecord)
    .slice(0, MAX_INGREDIENTS)
    .flatMap((row) => {
      const text = pageText(row.text, MAX_INGREDIENT)
      if (text === undefined) return []
      const parsed = parseIngredientLine(text)
      const amount = positiveNumber(row.amount)
      return [
        {
          ...parsed,
          ...(amount !== undefined && withPackageSize({ amount, unit: pageText(row.unit, MAX_UNIT) }, text)),
          name: pageText(row.food, MAX_INGREDIENT) ?? parsed.name,
        },
      ]
    })

/** The recipe in Byggvir's JSON; null when it is something else or a version this cannot read. */
export const parseByggvirRecipe = (json: unknown, givenUrl: string): RecipeRead | null => {
  if (!isRecord(json) || json.format !== 'byggvir-recipe' || json.format_version !== 1) return null
  const title = pageText(json.title, MAX_TITLE)
  if (title === undefined) return null
  const given = new URL(givenUrl)
  const nutrition = readNutrition(json.nutrition)
  const ingredient_rows = ingredientRows(json.ingredients)
  return {
    ...nutrition,
    format: 'byggvir',
    host: given.host,
    image_url: httpsUrl(json.image_url, given.href),
    ingredient_rows,
    ingredients: ingredient_rows.map(({ text }) => text),
    missing_ingredients: isRecord(json.nutrition) ? missingIngredients(json.nutrition.missing) : [],
    servings: nutrition.servings ?? positiveNumber(json.servings),
    servings_text: pageText(json.servings_text, MAX_UNIT),
    site_recipe_id: pageText(json.id, MAX_TITLE),
    source_updated_at: isoTime(json.updated_at),
    title,
    url: pageAddress(json.url, given),
  }
}
