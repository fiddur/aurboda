import { searchFold } from './search-fold.ts'

/** What an amount is measured in, and how many of `measure` one of its unit is. */
export interface IngredientMeasure {
  measure: string
  factor: number
}

const units = (measure: string, factors: Record<string, number>): [string, IngredientMeasure][] =>
  Object.entries(factors).map(([word, factor]) => [word, { factor, measure }])

const PIECE = 'st'

/** By the folded word. A cup is the American one. */
const MEASURES: ReadonlyMap<string, IngredientMeasure> = new Map([
  ...units('g', {
    g: 1,
    gram: 1,
    grams: 1,
    hg: 100,
    kg: 1000,
    lb: 453.6,
    lbs: 453.6,
    mg: 0.001,
    ounce: 28.35,
    ounces: 28.35,
    oz: 28.35,
    pound: 453.6,
    pounds: 453.6,
  }),
  ...units('ml', {
    cl: 10,
    cup: 240,
    cups: 240,
    dl: 100,
    krm: 1,
    kryddmatt: 1,
    l: 1000,
    liter: 1000,
    liters: 1000,
    litre: 1000,
    litres: 1000,
    matsked: 15,
    matskedar: 15,
    ml: 1,
    msk: 15,
    tablespoon: 15,
    tablespoons: 15,
    tbsp: 15,
    teaspoon: 5,
    teaspoons: 5,
    tesked: 5,
    teskedar: 5,
    tsk: 5,
    tsp: 5,
  }),
  ...units(PIECE, { pc: 1, pcs: 1, piece: 1, pieces: 1, st: 1, styck: 1, stycken: 1 }),
])

const foldedWord = (word: string): string => searchFold(word.trim()).replace(/\.$/, '')

export const isIngredientUnit = (word: string): boolean => MEASURES.has(foldedWord(word))

/** No unit is a count of pieces, and a word that is no known unit measures only itself. */
export const ingredientMeasure = (unit: string | undefined): IngredientMeasure => {
  const word = foldedWord(unit ?? '')
  return MEASURES.get(word || PIECE) ?? { factor: 1, measure: word }
}

/** A weight of a food in grams, or a volume of one in decilitres: a conversion, for which nobody has to be asked. */
export const isSameMeasure = (unit: string | undefined, foodUnit: string): boolean => {
  const { measure } = ingredientMeasure(unit)
  return measure !== PIECE && ingredientMeasure(foodUnit).measure === measure
}

export interface IngredientLineAmount {
  amount?: number
  unit?: string
  name?: string
}

/** What a person said before: that one `measure` of the ingredient was `base_amount` of the food's base unit. */
export interface KnownIngredientMeasure {
  measure: string
  base_amount: number
  base_unit: string
}

export interface MeasuredFood {
  default_unit?: string
  portions: readonly { id: string; label_unit: string; base_equivalent: number }[]
}

export type IngredientAmount =
  | { quantity: number; unit: string }
  | { food_item_portion_id: string; portion_count: number }

const roundedAmount = (value: number): number | undefined => {
  const rounded = Math.round(value * 10_000) / 10_000
  return rounded > 0 ? rounded : undefined
}

const inBaseUnit = (value: number, unit: string): IngredientAmount | undefined => {
  const quantity = roundedAmount(value)
  return quantity === undefined ? undefined : { quantity, unit }
}

/** The amount in one of the food's own units of the same measure, or in the portion that has the line's name. */
const amountInFood = (
  { amount, name, unit }: IngredientLineAmount & { amount: number },
  { default_unit, portions }: MeasuredFood,
): IngredientAmount | undefined => {
  const { factor, measure } = ingredientMeasure(unit)
  if (default_unit) {
    const base = ingredientMeasure(default_unit)
    if (base.measure === measure) return inBaseUnit((amount * factor) / base.factor, default_unit)
  }
  const usable = portions.filter(({ base_equivalent }) => base_equivalent > 0)
  const portion =
    usable.find(({ label_unit }) => ingredientMeasure(label_unit).measure === measure) ??
    (measure === PIECE && name
      ? usable.find(({ label_unit }) => foldedWord(label_unit) === foldedWord(name))
      : undefined)
  if (!portion) return undefined
  const size = ingredientMeasure(portion.label_unit)
  const count = roundedAmount(size.measure === measure ? (amount * factor) / size.factor : amount * factor)
  return count === undefined ? undefined : { food_item_portion_id: portion.id, portion_count: count }
}

const baseAmountOf = (amount: IngredientAmount, { portions }: MeasuredFood): number =>
  'quantity' in amount
    ? amount.quantity
    : amount.portion_count *
      (portions.find(({ id }) => id === amount.food_item_portion_id)?.base_equivalent ?? 0)

/** More than what rounding to four decimals explains. */
const isOtherAmount = (a: number, b: number): boolean => Math.abs(a - b) > 0.001 * Math.max(a, b)

/**
 * How much of `food` an ingredient line is, in a unit the food has. Undefined when only a person can tell: no
 * density is guessed, so a volume becomes a weight only through the food's portion or what the person said before.
 * What they said goes before the food's units, since "a piece" of garlic can be a clove or a head; only a weight as
 * another weight, or a volume as another volume, is not a matter of opinion.
 */
export const ingredientAmountFor = (
  { amount, name, unit }: IngredientLineAmount,
  food: MeasuredFood,
  known?: KnownIngredientMeasure,
): IngredientAmount | undefined => {
  if (amount === undefined || !(amount > 0)) return undefined
  const inFood = amountInFood({ amount, name, unit }, food)
  const { default_unit } = food
  const { factor, measure } = ingredientMeasure(unit)
  if (!known || !default_unit || known.measure !== measure || known.base_unit !== default_unit) return inFood
  if (isSameMeasure(unit, default_unit)) return inFood

  const said = amount * factor * known.base_amount
  return inFood && !isOtherAmount(baseAmountOf(inFood, food), said) ? inFood : inBaseUnit(said, default_unit)
}
