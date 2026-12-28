/** Compares a saved recipe with what its page says now, without any I/O. See docs/features/recipes.md. */

import type {
  NutrientFields,
  RecipeNumbers,
  RecipeSaved,
  RecipeSourceNutritionState,
} from '@aurboda/api-spec'

import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'

import type { FoodItemPortionRow } from '../../db/food-item-portions.ts'
import type { RecipeIdentity, RecipeSourceRow } from '../../db/food-item-recipe-sources.ts'
import type { FoodItemEntity } from '../../db/types.ts'
import type { RecipeRead } from './types.ts'

import {
  DEFAULT_UNIT,
  digest,
  GRAM,
  recipeContentHash,
  type RecipeFoodItem,
  recipeFoodItem,
  rounded,
} from './food-item.ts'
import { MAX_UNIT, withSuffix } from './text.ts'

type StoredFood = Partial<Record<string, unknown>> &
  Pick<FoodItemEntity, 'default_portion_id' | 'default_quantity' | 'default_unit' | 'is_composite'>

type StoredPortion = Pick<FoodItemPortionRow, 'base_equivalent' | 'id' | 'label_unit'>

type Sizing = Omit<StoredPortion, 'id'>

type SourceNumbers = Pick<RecipeSourceRow, 'minimum_fields' | 'nutrition_state'>

/** The page of such a food had no numbers when it was read; any the food has came from the person. */
const isWithoutPageNumbers = (state: RecipeSourceNutritionState): state is 'matched' | 'none' | 'typed' =>
  state === 'none' || state === 'typed' || state === 'matched'

/** Two values closer than this are the same number, written with different rounding. */
const RELATIVE_TOLERANCE = 1e-5

const sizeOf = (portions: Sizing[], label: string): number | undefined => {
  const size = portions.find(({ label_unit }) => label_unit === label)?.base_equivalent
  return size !== undefined && size > 0 ? size : undefined
}

const scaledNutrients = (food: Partial<Record<string, unknown>>, factor: number): NutrientFields =>
  Object.fromEntries(
    NUTRIENT_FIELD_NAMES.flatMap((field) => {
      const value = food[field]
      return typeof value === 'number' ? [[field, value * factor]] : []
    }),
  )

export const storedNumbers = (
  food: StoredFood,
  portions: Sizing[],
  { minimum_fields, nutrition_state }: SourceNumbers,
): RecipeNumbers => {
  const isInGrams = food.default_unit === GRAM
  const base = isInGrams ? 100 : 1
  const quantity =
    food.default_quantity !== undefined && food.default_quantity > 0 ? food.default_quantity : base
  const nutrients = scaledNutrients(food, base / quantity)
  const values = Object.keys(nutrients).length > 0 ? nutrients : undefined
  const shared = {
    minimum_fields,
    nutrition_state: isWithoutPageNumbers(nutrition_state) ? ('none' as const) : nutrition_state,
  }
  const wholeRecipe = sizeOf(portions, 'recipe')
  if (isInGrams) return { ...shared, per_100_g: values, total_weight_g: wholeRecipe }
  const gram = sizeOf(portions, GRAM)
  return {
    ...shared,
    per_portion: values,
    portion_weight_g: gram && 1 / gram,
    servings: wholeRecipe,
    servings_text: food.default_unit,
  }
}

const roundedOrNull = (value: number | undefined): number | null =>
  value === undefined ? null : rounded(value)

/** Changes when the food's values, base or weights are edited; a new name for its unit is no such edit. */
export const storedNumbersHash = ({
  per_100_g,
  per_portion,
  portion_weight_g,
  servings,
  total_weight_g,
}: RecipeNumbers): string => {
  const values = Object.entries(per_100_g ?? per_portion ?? {}).map(([field, value]) => [
    field,
    rounded(value),
  ])
  return digest([
    per_100_g ? 'per_100_g' : 'per_portion',
    values,
    [portion_weight_g, servings, total_weight_g].map(roundedOrNull),
  ])
}

const isSameValue = (a: number | undefined, b: number | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    Math.abs(a - b) <= RELATIVE_TOLERANCE * Math.max(Math.abs(a), Math.abs(b)))

const changedFields = (stored: RecipeNumbers, fresh: RecipeNumbers): string[] => {
  const before = stored.per_portion ?? stored.per_100_g ?? {}
  const after = fresh.per_portion ?? fresh.per_100_g ?? {}
  const hasOtherBase =
    (stored.per_portion !== undefined && fresh.per_100_g !== undefined) ||
    (stored.per_100_g !== undefined && fresh.per_portion !== undefined)
  return NUTRIENT_FIELD_NAMES.filter(
    (field) =>
      (before[field] !== undefined || after[field] !== undefined) &&
      (hasOtherBase || !isSameValue(before[field], after[field])),
  ).toSorted()
}

export const isEditedByHand = (
  numbers: RecipeNumbers,
  { stored_numbers_hash }: Pick<RecipeSourceRow, 'stored_numbers_hash'>,
): boolean => stored_numbers_hash !== undefined && stored_numbers_hash !== storedNumbersHash(numbers)

/** The numbers the food would have after a refresh. */
const freshNumbers = (fresh: RecipeRead): RecipeNumbers => {
  const { default_quantity, default_unit, nutrients, portions } = recipeFoodItem(fresh)
  return storedNumbers({ ...nutrients, default_quantity, default_unit }, portions, fresh)
}

export const compareRecipe = ({
  food,
  fresh,
  numbers,
  source,
}: {
  food: Pick<StoredFood, 'is_composite'>
  fresh: RecipeRead
  /** The food's own, from `storedNumbers`. */
  numbers: RecipeNumbers
  source: Pick<RecipeSourceRow, 'content_hash' | 'nutrition_state' | 'stored_numbers_hash'>
}): Pick<RecipeSaved, 'changed' | 'changed_fields' | 'edited_by_hand'> => {
  // A composite's values are its ingredients', and a page that never had any numbers has none to give.
  const hadNoNumbers = isWithoutPageNumbers(source.nutrition_state)
  const hasNothingToReplace = food.is_composite === true || (hadNoNumbers && fresh.nutrition_state === 'none')
  const changed = !hasNothingToReplace && source.content_hash !== recipeContentHash(fresh)
  return {
    changed,
    changed_fields: changed ? changedFields(numbers, freshNumbers(fresh)) : [],
    edited_by_hand: isEditedByHand(numbers, source),
  }
}

/** False when the site has given the address of the saved recipe to another one. */
export const isSameRecipe = (
  row: Pick<RecipeSourceRow, 'site_recipe_id'>,
  { site_recipe_id }: Pick<RecipeIdentity, 'site_recipe_id'>,
): boolean =>
  row.site_recipe_id === undefined || site_recipe_id === undefined || row.site_recipe_id === site_recipe_id

export interface RefreshedPortions {
  /** The food's base unit from now on. */
  default_unit: string | undefined
  /** True when the food goes from per portion to per 100 g, or the other way, or from a measure edited by hand. */
  has_new_base: boolean
  /** With a new base also the old base unit, when its size in it is known. */
  inserted: Sizing[]
  /** By id. Their size cannot be told in the new base. */
  removed: string[]
  /** The id of the portion that is what the new base unit is, in name and size. */
  same_as_base: string | undefined
  /** With a name when it gets another, since the new base unit has the one it had. */
  updated: (Omit<StoredPortion, 'label_unit'> & Partial<Pick<StoredPortion, 'label_unit'>>)[]
}

/** Another name for a portion that shares its name with a base unit, with its size: "bullar (50 g)". */
const nameWithSize = (
  { base_equivalent, label_unit }: StoredPortion,
  others: StoredPortion[],
  base_weight_g: number | undefined,
): string => {
  const size =
    base_weight_g === undefined
      ? `×${Number(base_equivalent.toPrecision(3))}`
      : `${Number((base_equivalent * base_weight_g).toPrecision(3))} g`
  const suffixes = [` (${size})`, ...others.map((_, i) => ` (${size}) ${i + 2}`)]
  const names = suffixes.map((suffix) => withSuffix(label_unit, suffix, MAX_UNIT))
  return names.find((name) => !others.some((other) => other.label_unit === name)) ?? names[0]
}

const WEIGHT_IN_NAME = /\((\d+(?:[.,]\d+)?) g\)(?: \d+)?$/
/** Of a weight written with three digits, as `nameWithSize` does. */
const NAME_TOLERANCE = 0.005

/** What a portion weighs when its name says so, as "bullar (50 g)" does; undefined for any other. */
const weightInName = (
  { base_equivalent, label_unit }: StoredPortion,
  gram: number | undefined,
): number | undefined => {
  const named = Number(WEIGHT_IN_NAME.exec(label_unit)?.[1].replace(',', '.'))
  const weight = gram && base_equivalent / gram
  return weight !== undefined && Math.abs(weight - named) <= NAME_TOLERANCE * named ? weight : undefined
}

/**
 * How many of its base unit one portion of the recipe is in a food whose base was edited by hand to another measure,
 * as "3 dl". Undefined for any other: one of "4 bullar" is still counted in what the recipe calls a portion.
 */
const baseUnitsInPortion = (
  { default_quantity, default_unit }: Pick<StoredFood, 'default_quantity' | 'default_unit'>,
  portionNames: string[],
): number | undefined =>
  default_unit !== undefined &&
  default_unit !== GRAM &&
  !portionNames.includes(default_unit) &&
  default_quantity !== undefined &&
  default_quantity > 0 &&
  default_quantity !== 1
    ? default_quantity
    : undefined

/** Such a food was made of its ingredients when the page did not say how many portions it makes. */
const isWholeRecipe = ({ default_unit }: Pick<StoredFood, 'default_unit'>, portionNames: string[]): boolean =>
  default_unit === 'recipe' && !portionNames.includes(default_unit)

/** What one old base unit is in new ones; undefined when that cannot be told. */
const baseFactor = (
  { food, fresh, portion_weight_g, portions }: Omit<PortionsToRefresh, 'servings_text'>,
  portionNames: string[],
): number | undefined => {
  if (isWholeRecipe(food, portionNames)) return sizeOf(fresh.portions, 'recipe')
  if (food.default_unit === GRAM) return portion_weight_g && 1 / portion_weight_g
  const unitsInPortion = baseUnitsInPortion(food, portionNames) ?? 1
  if (fresh.default_unit !== GRAM) return 1 / unitsInPortion
  const gram = sizeOf(portions, GRAM)
  return gram === undefined ? portion_weight_g && portion_weight_g / unitsInPortion : 1 / gram
}

interface PortionsToRefresh {
  food: Pick<StoredFood, 'default_quantity' | 'default_unit'>
  fresh: Pick<RecipeFoodItem, 'default_unit' | 'portions'>
  /** Of the fresh read. */
  portion_weight_g: number | undefined
  portions: StoredPortion[]
  /** What the recipe called a portion when it was stored. */
  servings_text: string | undefined
}

/** How the food's units follow a fresh read. Those the person added are kept while their size can be told. */
export const refreshedPortions = ({
  servings_text = DEFAULT_UNIT,
  ...given
}: PortionsToRefresh): RefreshedPortions => {
  const { food, fresh, portions } = given
  const portionNames = [servings_text, fresh.default_unit]
  const has_new_base =
    (food.default_unit === GRAM) !== (fresh.default_unit === GRAM) ||
    isWholeRecipe(food, portionNames) ||
    baseUnitsInPortion(food, portionNames) !== undefined
  const default_unit = has_new_base ? fresh.default_unit : food.default_unit

  const matched = fresh.portions
    .filter(({ label_unit }) => label_unit !== default_unit)
    .map((sizing) => ({ known: portions.find((p) => p.label_unit === sizing.label_unit), sizing }))
  const updated = matched.flatMap(({ known, sizing }) =>
    known ? [{ base_equivalent: sizing.base_equivalent, id: known.id }] : [],
  )
  const inserted = matched.flatMap(({ known, sizing }) => (known ? [] : [sizing]))
  const refreshed = new Set(updated.map(({ id }) => id))
  const others = portions.filter(({ id }) => !refreshed.has(id))

  const base_weight_g = default_unit === GRAM ? 1 : given.portion_weight_g
  const gram = sizeOf(portions, GRAM)
  const inNewBase = (portion: StoredPortion, factor: number): StoredPortion => {
    const weight = weightInName(portion, gram)
    const base_equivalent =
      weight !== undefined && base_weight_g !== undefined
        ? weight / base_weight_g
        : portion.base_equivalent * factor
    return { ...portion, base_equivalent }
  }

  if (!has_new_base) {
    const resized = others.flatMap((portion) => {
      const { base_equivalent, id } = inNewBase(portion, 1)
      return isSameValue(base_equivalent, portion.base_equivalent) ? [] : [{ base_equivalent, id }]
    })
    return {
      default_unit,
      has_new_base,
      inserted,
      removed: [],
      same_as_base: undefined,
      updated: [...updated, ...resized],
    }
  }

  const factor = baseFactor(given, portionNames)
  if (factor === undefined) {
    return {
      default_unit,
      has_new_base,
      inserted,
      removed: others.map(({ id }) => id),
      same_as_base: undefined,
      updated,
    }
  }
  const converted = others.map((portion) => inNewBase(portion, factor))
  // A gram is a gram, also when the food's weight changed meanwhile.
  const same = converted.find(
    ({ base_equivalent, label_unit }) =>
      label_unit === default_unit && (label_unit === GRAM || isSameValue(base_equivalent, 1)),
  )
  /** The food had a portion of another size with the name of its base unit. */
  const isBesideFormerUnit = ({ base_equivalent, label_unit }: StoredPortion): boolean =>
    label_unit === food.default_unit && !isSameValue(base_equivalent, factor)
  const kept = converted
    .filter((portion) => portion !== same)
    .map((portion) => ({
      base_equivalent: portion.base_equivalent,
      id: portion.id,
      ...((portion.label_unit === default_unit || isBesideFormerUnit(portion)) && {
        label_unit: nameWithSize(portion, converted, base_weight_g),
      }),
    }))
  const hasFormerUnit = [
    ...inserted,
    ...portions.filter(({ id }) => refreshed.has(id)),
    ...converted.filter((portion) => !isBesideFormerUnit(portion)),
  ].some(({ label_unit }) => label_unit === food.default_unit)
  const formerUnit =
    food.default_unit === undefined || hasFormerUnit
      ? []
      : [{ base_equivalent: factor, label_unit: food.default_unit }]
  return {
    default_unit,
    has_new_base,
    inserted: [...inserted, ...formerUnit],
    removed: [],
    same_as_base: same?.id,
    updated: [...updated, ...kept],
  }
}
