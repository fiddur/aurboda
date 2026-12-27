import type {
  FoodItemDetail,
  ImportRecipeIngredient,
  IngredientAmount,
  NutrientFields,
  RecipeIngredientCandidate,
  RecipeIngredientLine,
  RecipeIngredients,
  RecipeNumbers,
} from '@aurboda/api-spec'

import { ingredientAmountFor, NUTRIENT_FIELDS } from '@aurboda/api-spec'

const MACROS = NUTRIENT_FIELDS.filter(({ category }) => category === 'macro').map(({ name }) => name)

/** The unit of an amount that is counted in the food's base unit and not in one of its portions. */
export const BASE_UNIT = ''

/** A food that can be counted: it has an energy value and a base quantity. */
export interface RowFood {
  id: string
  name: string
  default_quantity: number
  default_unit?: string
  /** Those of `nutrients` that are minimums. */
  minimum_fields: string[]
  nutrients: NutrientFields
  portions: { base_equivalent: number; id: string; label_unit: string }[]
}

/** An ingredient line as the person has matched it so far. */
export interface IngredientRow {
  line: RecipeIngredientLine
  /** What the food field says. */
  search: string
  food?: RowFood
  amount: string
  /** The id of one of the food's portions, or `BASE_UNIT`. */
  unit: string
  left_out: boolean
  /** The food that was picked and is being read. */
  picked?: string
  problem?: 'no_energy' | 'unread'
}

const macrosOf = (values: Partial<Record<string, unknown>>): NutrientFields =>
  Object.fromEntries(
    MACROS.flatMap((field) => {
      const value = values[field]
      return typeof value === 'number' ? [[field, value]] : []
    }),
  )

const foodFromCandidate = (candidate: RecipeIngredientCandidate): RowFood | undefined => {
  const {
    default_quantity,
    default_unit,
    food_item_id,
    minimum_fields = [],
    name,
    nutrients,
    portions,
  } = candidate
  if (!default_quantity || nutrients.calories === undefined) return undefined
  return {
    default_quantity,
    default_unit,
    id: food_item_id,
    minimum_fields,
    name,
    nutrients: macrosOf(nutrients),
    portions,
  }
}

/** Undefined for a food without an energy value or a base quantity, which cannot be counted. */
const foodFromDetail = (detail: FoodItemDetail): RowFood | undefined => {
  const { calories, default_quantity, default_unit, id, minimum_fields = [], name, portions = [] } = detail
  if (!default_quantity || typeof calories !== 'number') return undefined
  return { default_quantity, default_unit, id, minimum_fields, name, nutrients: macrosOf(detail), portions }
}

const withFood = (
  { left_out, line }: IngredientRow,
  food: RowFood,
  amount: IngredientAmount | undefined,
): IngredientRow => {
  const shared = { food, left_out, line, search: food.name }
  if (!amount) return { ...shared, amount: '', unit: BASE_UNIT }
  return 'quantity' in amount
    ? { ...shared, amount: String(amount.quantity), unit: BASE_UNIT }
    : { ...shared, amount: String(amount.portion_count), unit: amount.food_item_portion_id }
}

const suggestedAmount = ({ suggested }: RecipeIngredientCandidate): IngredientAmount | undefined => {
  if (!suggested) return undefined
  const { food_item_portion_id, portion_count, quantity, unit = '' } = suggested
  if (food_item_portion_id !== undefined && portion_count !== undefined) {
    return { food_item_portion_id, portion_count }
  }
  return quantity === undefined ? undefined : { quantity, unit }
}

/** A row for each line there is something to count in, with the best candidate filled in. */
export const rowsFromLines = (lines: RecipeIngredientLine[]): IngredientRow[] =>
  lines
    .filter(({ adds_nothing }) => !adds_nothing)
    .map((line) => {
      const empty: IngredientRow = { amount: '', left_out: false, line, search: '', unit: BASE_UNIT }
      const [candidate] = line.candidates
      const food = candidate && foodFromCandidate(candidate)
      return food ? withFood(empty, food, suggestedAmount(candidate)) : empty
    })

/** Another text in the food field than the name of the row's food is a search for another one. */
export const withSearch = (row: IngredientRow, search: string): IngredientRow =>
  row.food?.name === search
    ? { ...row, search }
    : { amount: '', left_out: row.left_out, line: row.line, search, unit: BASE_UNIT }

export const withPicked = (row: IngredientRow, picked: { id: string; name: string }): IngredientRow => ({
  amount: '',
  left_out: row.left_out,
  line: row.line,
  picked: picked.id,
  search: picked.name,
  unit: BASE_UNIT,
})

/** The row with the food that was picked, once it is read; unchanged when another was picked meanwhile. */
export const withReadFood = (
  row: IngredientRow,
  picked: string,
  detail: FoodItemDetail | undefined,
): IngredientRow => {
  if (row.picked !== picked) return row
  const { picked: _, ...rest } = row
  if (!detail) return { ...rest, problem: 'unread' }
  const food = foodFromDetail(detail)
  if (!food) return { ...rest, problem: 'no_energy' }
  const candidate = row.line.candidates.find(({ food_item_id }) => food_item_id === picked)
  return withFood(
    rest,
    food,
    (candidate && suggestedAmount(candidate)) ?? ingredientAmountFor(row.line, food),
  )
}

const numberOf = ({ amount }: IngredientRow): number | undefined => {
  const value = parseFloat(amount)
  return value > 0 ? value : undefined
}

export const isCounted = (row: IngredientRow): boolean =>
  !row.left_out && row.food !== undefined && numberOf(row) !== undefined

/** How many times the food's values the row is: the scale the server uses for an ingredient of a composite. */
const scaleOf = (row: IngredientRow): number => {
  const amount = numberOf(row)
  const { food, unit } = row
  if (!food || amount === undefined || !isCounted(row)) return 0
  const size = unit === BASE_UNIT ? 1 : food.portions.find(({ id }) => id === unit)?.base_equivalent
  return size === undefined ? 0 : (amount * size) / food.default_quantity
}

/** Undefined for a row that is not counted. */
export const rowEnergy = (row: IngredientRow): number | undefined =>
  isCounted(row) ? (row.food?.nutrients.calories ?? 0) * scaleOf(row) : undefined

/** The numbers a portion gets, or the whole recipe when it does not say how many it makes. */
export const matchedNumbers = (
  rows: IngredientRow[],
  { servings, servings_text }: Pick<RecipeIngredients, 'servings' | 'servings_text'>,
): RecipeNumbers | undefined => {
  const counted = rows.filter(isCounted)
  if (counted.length === 0) return undefined
  const parts = counted.map((row) => ({ nutrients: row.food?.nutrients ?? {}, scale: scaleOf(row) }))
  const per_portion = Object.fromEntries(
    MACROS.flatMap((field) => {
      const values = parts.flatMap(({ nutrients, scale }) => {
        const value = nutrients[field]
        return typeof value === 'number' ? [value * scale] : []
      })
      return values.length === 0
        ? []
        : [[field, values.reduce((sum, value) => sum + value, 0) / (servings ?? 1)]]
    }),
  )
  return {
    minimum_fields: MACROS.filter(
      (field) =>
        counted.length < rows.length || counted.some(({ food }) => food?.minimum_fields.includes(field)),
    ),
    nutrition_state: 'none',
    per_portion,
    servings,
    servings_text: servings === undefined ? 'recipe' : (servings_text ?? 'portion'),
  }
}

/** The counted rows as the import takes them. */
export const importIngredients = (rows: IngredientRow[]): ImportRecipeIngredient[] =>
  rows.flatMap((row): ImportRecipeIngredient[] => {
    const amount = numberOf(row)
    const { food, line, unit } = row
    if (!food || amount === undefined || !isCounted(row)) return []
    const shared = { food_item_id: food.id, line: line.line }
    return unit === BASE_UNIT
      ? [{ ...shared, quantity: amount, unit: food.default_unit }]
      : [{ ...shared, food_item_portion_id: unit, portion_count: amount }]
  })

export const countedText = (rows: IngredientRow[]): string => {
  const total = rows.length
  const missing = total - rows.filter(isCounted).length
  if (total === 0) return 'There is nothing to count in these ingredients.'
  if (missing === total) return 'No ingredient is counted yet.'
  if (missing === 0) {
    const counted = total === 1 ? 'The ingredient is counted.' : `All ${total} ingredients are counted.`
    return rows.some(({ food }) => food && food.minimum_fields.length > 0)
      ? `${counted} A food among them has minimum values, so the numbers are at least these.`
      : counted
  }
  const are = missing === 1 ? 'is' : 'are'
  return `${missing} of ${total} ingredients ${are} not counted yet, so the numbers are at least these.`
}

/** What to ask for when the amount cannot be told from the line. */
export const amountHint = ({ amount, unit }: RecipeIngredientLine): string => {
  if (amount === undefined) return 'How much?'
  return `How much is ${Math.round(amount * 100) / 100}${unit ? ` ${unit}` : ''}?`
}
