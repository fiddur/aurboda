import { NUTRIENT_FIELDS, type NutrientFields } from '@aurboda/api-spec'

import type { NutrientFieldName } from './types.ts'

import { isRecord, MAX_UNIT, pageText, positiveNumber } from './text.ts'

const KJ_PER_KCAL = 4.184

export const SCHEMA_ORG_NUTRIENTS: Readonly<Record<string, NutrientFieldName>> = {
  calories: 'calories',
  carbohydrateContent: 'carbs',
  cholesterolContent: 'cholesterol',
  fatContent: 'fat',
  fiberContent: 'fiber',
  proteinContent: 'protein',
  saturatedFatContent: 'saturated_fat',
  sodiumContent: 'sodium',
  sugarContent: 'sugars',
  transFatContent: 'trans_fat',
}

interface Unit {
  kind: 'energy' | 'mass'
  /** How many kcal or grams one of it is. */
  factor: number
}

const units = (kind: Unit['kind'], factor: number, names: string[]): [string, Unit][] =>
  names.map((name) => [name, { factor, kind }])

const UNITS: ReadonlyMap<string, Unit> = new Map([
  ...units('energy', 1, ['kcal', 'kcals', 'cal', 'cals', 'calorie', 'calories', 'kalorier']),
  ...units('energy', 1 / KJ_PER_KCAL, ['kj', 'kilojoule', 'kilojoules']),
  ...units('mass', 1, ['g', 'gr', 'gram', 'grams', 'gramme', 'grammes']),
  ...units('mass', 0.001, ['mg', 'milligram', 'milligrams', 'milligramme', 'milligrammes']),
  ...units('mass', 0.000_001, ['mcg', 'microgram', 'micrograms', '\u00B5g', '\u03BCg']),
])

const FIELD_UNITS: ReadonlyMap<string, string> = new Map(
  NUTRIENT_FIELDS.map(({ name, unit }) => [name, unit]),
)

const NUMBER = String.raw`\d{1,3}(?:[ \u00A0\u202F]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)*`
/** Nothing before the number may turn it into a bound or a negative. */
const AMOUNT = new RegExp(String.raw`^[^\d<>\u2264\u2265-]*(${NUMBER})\s*(\p{L}+)?`, 'u')

/** "0,5" and "0.5" are decimals, "1,200" and "1 200.5" have a thousands separator. */
const toNumber = (raw: string): number => {
  const compact = raw.replaceAll(/\s/g, '')
  return Number(
    /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(compact) ? compact.replaceAll(',', '') : compact.replace(',', '.'),
  )
}

/** A schema.org value in the unit of `field`; undefined when it is not one to be sure of. */
export const parseNutritionValue = (value: unknown, field: NutrientFieldName): number | undefined => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined
  if (typeof value !== 'string') return undefined
  const [, amount, unitName] = AMOUNT.exec(value.slice(0, 200)) ?? []
  if (amount === undefined) return undefined
  const parsed = toNumber(amount)
  if (!Number.isFinite(parsed)) return undefined
  if (unitName === undefined) return parsed
  const from = UNITS.get(unitName.toLowerCase())
  const to = UNITS.get(FIELD_UNITS.get(field) ?? '')
  if (!from || !to || from.kind !== to.kind) return undefined
  return from.factor === to.factor ? parsed : (parsed * from.factor) / to.factor
}

export const schemaOrgNutrients = (nutrition: unknown): NutrientFields => {
  const information = Array.isArray(nutrition) ? nutrition.find(isRecord) : nutrition
  if (!isRecord(information)) return {}
  return Object.fromEntries(
    Object.entries(SCHEMA_ORG_NUTRIENTS).flatMap(([property, field]) => {
      const value = parseNutritionValue(information[property], field)
      return value === undefined ? [] : [[field, value]]
    }),
  )
}

export interface Servings {
  servings?: number
  servings_text?: string
}

/** A yield by weight or volume ("500 g") counts no portions. */
const MEASURE = /^(?:g|gr|gram|grams|kg|ml|cl|dl|l|liter|litre|liters|litres|oz|lb|lbs)(?!\p{L})/iu

const parseYield = (value: unknown): Servings => {
  if (typeof value === 'number') return { servings: positiveNumber(value) }
  const text = pageText(value, MAX_UNIT)
  const match = text && /(\d+(?:[.,]\d+)?)(?:\s*[-\u2013]\s*\d+)?\s*(.*)$/u.exec(text)
  if (!match) return {}
  const [, amount, rest] = match
  if (MEASURE.test(rest)) return {}
  const servings = positiveNumber(Number(amount.replace(',', '.')))
  return servings === undefined ? {} : { servings, servings_text: /^\p{L}/u.test(rest) ? rest : undefined }
}

/** `recipeYield`: a number, a text ("4 servings") or a list of both, where the text says more. */
export const parseRecipeYield = (value: unknown): Servings => {
  const yields = (Array.isArray(value) ? value : [value])
    .map(parseYield)
    .filter(({ servings }) => servings !== undefined)
  const [first] = yields
  if (!first) return {}
  return yields.find(({ servings, servings_text }) => servings === first.servings && servings_text) ?? first
}
