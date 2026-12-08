import type { AddMealBody, NutrientValue } from '@aurboda/api-spec'

import { parseDelimited, stripBom } from '@aurboda/api-spec'
import { createHash } from 'node:crypto'

export type CronometerMeal = AddMealBody & { id: string; food_items: NonNullable<AddMealBody['food_items']> }

/** A meal with the diary day and group it is made from. */
export interface CronometerDiaryMeal {
  day: string
  group: string
  meal: CronometerMeal
}

export interface CronometerServings {
  meals: CronometerDiaryMeal[]
  food_items: number
  errors: string[]
}

type Row = Record<string, string>
type Micros = Record<string, NutrientValue>

const SOURCE = 'cronometer'
const DAY = /^\d{4}-\d{2}-\d{2}$/

const isDay = (text: string): boolean => {
  if (!DAY.test(text)) return false
  try {
    Temporal.PlainDate.from(text)
    return true
  } catch {
    return false
  }
}

const MEAL_HOURS: Record<string, number> = { breakfast: 7, dinner: 18, lunch: 12, snack: 15 }
const DEFAULT_MEAL_HOUR = 12

const MACROS = {
  calories: 'Energy (kcal)',
  carbs: 'Carbs (g)',
  fat: 'Fat (g)',
  fiber: 'Fiber (g)',
  protein: 'Protein (g)',
} as const
type Macro = keyof typeof MACROS

/** Nutrient columns kept as the meal's macros rather than among its micronutrients. */
const MACRO_KEYS = new Set(['energy', 'protein', 'fat', 'carbs', 'net_carbs', 'fiber'])

const NOT_NUTRIENTS = new Set([
  'Day',
  'Time',
  'Group',
  'Food Name',
  'Amount',
  'Category',
  'Completed',
  'Date',
])

const round = (n: number, decimals: number): number => Math.round(n * 10 ** decimals) / 10 ** decimals

/** Each row with its record number in the file, the header being 1. */
const rowsOf = (text: string): { headers: string[]; rows: { line: number; row: Row }[] } => {
  const [headers = [], ...records] = parseDelimited(stripBom(text), ',').map((record) =>
    record.map((cell) => cell.trim()),
  )
  const rows = records.flatMap((record, i) =>
    record.some((cell) => cell !== '')
      ? [{ line: i + 2, row: Object.fromEntries(headers.map((header, j) => [header, record[j] ?? ''])) }]
      : [],
  )
  return { headers, rows }
}

/** `B12 (Cobalamin) (µg)` is `b12_cobalamin` in µg: the last parenthesis is the unit. */
export const nutrientColumn = (header: string): { key: string; unit: string } | undefined => {
  const match = /^(.+)\s+\(([^()\s]+)\)$/.exec(header.trim())
  if (!match) return undefined
  const key = match[1]
    .replaceAll(/[()]/g, '')
    .trim()
    .replaceAll(/[\s-]+/g, '_')
    .toLowerCase()
  return { key, unit: match[2].toLowerCase() }
}

const columns = (names: string[]): string => `${names.join(', ')} column${names.length > 1 ? 's' : ''}`

const numberIn = (text: string | undefined): number | undefined => {
  if (text === undefined || text.trim() === '') return undefined
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

/** `1.50 cup` is 1.5 cup; an amount without a unit is that many servings. */
export const parseAmount = (amount: string): { quantity: number; unit: string } => {
  const match = /^([\d.]+)\s+(.+)$/.exec(amount.trim())
  const quantity = match ? Number(match[1]) : Number(amount)
  if (match && Number.isFinite(quantity)) return { quantity, unit: match[2].slice(0, 100) }
  return { quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 1, unit: 'serving' }
}

const mealTypeOf = (group: string): string => {
  const type = group.trim().toLowerCase().slice(0, 50) || 'uncategorized'
  return type === 'snacks' ? 'snack' : type
}

/** A UUID made from the sha256 of `text`: the same text is always the same id. */
export const uuidFromText = (text: string): string => {
  const hex = createHash('sha256').update(text).digest('hex')
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** A diary group on a day is always the same meal, so importing an export again replaces it. */
export const cronometerMealId = (day: string, group: string): string =>
  uuidFromText(`${SOURCE}|${day}|${group}`)

const mealTime = (day: string, mealType: string, tz: string): string => {
  const hour = MEAL_HOURS[mealType] ?? DEFAULT_MEAL_HOUR
  const zoned = Temporal.PlainDate.from(day).toPlainDateTime({ hour }).toZonedDateTime(tz)
  return new Date(zoned.epochMilliseconds).toISOString()
}

const microsOf = (row: Row, headers: string[]): Micros => {
  const micros: Micros = {}
  for (const header of headers) {
    if (NOT_NUTRIENTS.has(header)) continue
    const column = nutrientColumn(header)
    if (!column || MACRO_KEYS.has(column.key)) continue
    const value = numberIn(row[header])
    if (value !== undefined && value !== 0) micros[column.key] = { unit: column.unit, value }
  }
  return micros
}

const addMicros = (into: Micros, from: Micros) => {
  for (const [key, { unit, value }] of Object.entries(from)) {
    into[key] = { unit, value: (into[key]?.value ?? 0) + value }
  }
}

const mealOf = (day: string, group: string, rows: Row[], headers: string[], tz: string): CronometerMeal => {
  const meal_type = mealTypeOf(group)
  const meal: CronometerMeal = {
    food_items: rows.map((row) => ({
      name: row['Food Name'].slice(0, 255),
      ...parseAmount(row.Amount ?? ''),
    })),
    id: cronometerMealId(day, group),
    meal_type,
    source: SOURCE,
    time: mealTime(day, meal_type, tz),
  }
  for (const macro of Object.keys(MACROS) as Macro[]) {
    const total = rows.reduce((sum, row) => sum + (numberIn(row[MACROS[macro]]) ?? 0), 0)
    if (total > 0) meal[macro] = round(total, 2)
  }
  const micros: Micros = {}
  for (const row of rows) addMicros(micros, microsOf(row, headers))
  for (const value of Object.values(micros)) value.value = round(value.value, 4)
  if (Object.keys(micros).length > 0) meal.micros = micros
  return meal
}

/**
 * Cronometer's Food & Recipe Entries export (servings.csv) as meals: the foods of one diary group on one day are
 * one meal, at the group's usual hour in `tz`, with its macros and micronutrients summed from its foods.
 */
export const parseCronometerServings = (text: string, tz: string): CronometerServings | { error: string } => {
  const { headers, rows } = rowsOf(text)
  const missing = ['Day', 'Group', 'Food Name'].filter((column) => !headers.includes(column))
  if (missing.length > 0) {
    return { error: `Not a Cronometer servings export: no ${columns(missing)}` }
  }
  const errors: string[] = []
  const groups = new Map<string, { day: string; group: string; rows: Row[] }>()
  for (const { line, row } of rows) {
    if (!isDay(row.Day)) {
      errors.push(`Row ${line}: no date in Day ("${row.Day}")`)
      continue
    }
    if (row['Food Name'] === '') {
      errors.push(`Row ${line}: no Food Name`)
      continue
    }
    const key = `${row.Day}|${row.Group}`
    const entry = groups.get(key) ?? { day: row.Day, group: row.Group, rows: [] }
    entry.rows.push(row)
    groups.set(key, entry)
  }
  const meals = [...groups.values()]
    .map(({ day, group, rows: groupRows }) => ({
      day,
      group,
      meal: mealOf(day, group, groupRows, headers, tz),
    }))
    .toSorted((a, b) => a.meal.time.localeCompare(b.meal.time))
  return { errors, food_items: meals.reduce((sum, { meal }) => sum + meal.food_items.length, 0), meals }
}

/** The days Cronometer's Daily Nutrition export (dailysummary.csv) has as Completed. */
export const parseCronometerCompletedDays = (text: string): { days: string[] } | { error: string } => {
  const { headers, rows } = rowsOf(text)
  const missing = ['Date', 'Completed'].filter((column) => !headers.includes(column))
  if (missing.length > 0) {
    return { error: `Not a Cronometer daily summary export: no ${columns(missing)}` }
  }
  const days = rows
    .filter(({ row }) => row.Completed.toLowerCase() === 'true' && isDay(row.Date))
    .map(({ row }) => row.Date)
  return { days: [...new Set(days)].toSorted() }
}
