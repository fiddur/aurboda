/**
 * The data types only the Personal API key serves. Their shapes come from Garmin's OpenAPI document,
 * not from answers seen here: every processor stores the raw answer before reading it, and a field
 * that is missing or differently typed reads as nothing.
 */

import type { NutrientValue } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/types.ts'
import type { AddMealInput } from '../../services/meals.ts'
import type { GarminKeyOnlyDataType } from './key-only-types.ts'
import type { GarminProcessDeps } from './process.ts'

import { uuidFromText } from '../../services/cronometer-parse.ts'
import { dayStartInTz, shiftDayKey } from '../../services/day-keys.ts'
import { garminHrZoneThresholds } from './hr-zones.ts'
import { dateAt, isEmptyPayload, makeRaw, rawData, recordUnplaced, warnUnplaced } from './process-shared.ts'
import { isCalendarDate, isPlainObject } from './push-adapters.ts'
import { toEpochMs } from './sleep-stages.ts'

type Item = Record<string, unknown>

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const itemsOf = (data: unknown): Item[] =>
  (Array.isArray(data) ? data : [data]).filter((entry): entry is Item => isPlainObject(entry))

const round = (n: number, decimals: number): number => Math.round(n * 10 ** decimals) / 10 ** decimals

const point = (metric: string, time: Date, unit: string, value: number): TimeSeriesPoint => ({
  metric,
  source: 'garmin',
  time,
  unit,
  value,
})

const timeOf = (value: unknown): Date | null => {
  const ms = toEpochMs(value)
  return ms === null || !Number.isFinite(ms) ? null : new Date(ms)
}

/** The document says kilograms; Garmin's other APIs send grams, so a value from `gramsFrom` up is read as grams. */
const kilograms = (value: unknown, gramsFrom: number): number | undefined => {
  const v = num(value)
  if (v === undefined || v <= 0) return undefined
  return v >= gramsFrom ? v / 1000 : v
}

const weightEntryTime = (entry: Item): Date | null =>
  timeOf(entry.timestampGMT) ??
  timeOf(entry.date) ??
  (isCalendarDate(entry.calendarDate) ? dateAt(entry.calendarDate) : null)

const weightPoints = (entry: Item, time: Date): TimeSeriesPoint[] => {
  const weight = kilograms(entry.weight, 1000)
  if (weight === undefined) return []
  const points = [point('weight', time, 'kg', weight)]
  const bodyFat = num(entry.bodyFat)
  if (bodyFat !== undefined && bodyFat > 0 && bodyFat <= 100) {
    points.push(point('body_fat', time, 'percent', bodyFat))
  }
  const boneMass = kilograms(entry.boneMass, 100)
  if (boneMass !== undefined) points.push(point('bone_mass', time, 'kg', boneMass))
  const bodyWater = num(entry.bodyWater)
  if (bodyWater !== undefined && bodyWater > 0 && bodyWater <= 100) {
    points.push(point('body_water_mass', time, 'kg', round((weight * bodyWater) / 100, 3)))
  }
  return points
}

/** The day's weigh-ins; BMI, muscle mass, visceral fat, metabolic age and physique rating stay in the raw record. */
export const processWeight = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  if (!Array.isArray(data)) {
    return recordUnplaced(user, 'weight', 'garmin_weight', 'garmin-weight', data, requestedDate, deps)
  }
  const entries = itemsOf(data)
  const date = requestedDate ?? entries.map((entry) => entry.calendarDate).find(isCalendarDate)
  if (!date) {
    warnUnplaced(user, 'weight', data, undefined, deps)
    return 0
  }
  await deps.insertRawRecord(
    user,
    makeRaw('garmin_weight', `garmin-weight-${date}`, dateAt(date), { entries: data }),
  )

  if (!entries.some((entry) => 'weight' in entry)) {
    warnUnplaced(user, 'weight', data, date, deps)
    return 0
  }
  const points: TimeSeriesPoint[] = []
  let weighed = 0
  for (const entry of entries) {
    const time = weightEntryTime(entry)
    const entryPoints = time ? weightPoints(entry, time) : []
    if (entryPoints.length === 0) continue
    points.push(...entryPoints)
    weighed++
  }
  if (points.length > 0) await deps.insertTimeSeries(user, points)
  return weighed
}

const HYDRATION_INTAKE_KEYS = ['valueInML', 'activityIntakeInML', 'sweatLossInML'] as const

/** One point a day of what was drunk; the goal, sweat loss and activity intake stay in the raw record. */
export const processHydration = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  const entries = itemsOf(data)
  const dated = entries.filter((entry): entry is Item & { calendarDate: string } =>
    isCalendarDate(entry.calendarDate),
  )
  if (dated.length === 0) {
    return recordUnplaced(
      user,
      'hydration',
      'garmin_hydration',
      'garmin-hydration',
      data,
      requestedDate,
      deps,
    )
  }
  let stored = 0
  for (const entry of dated) {
    if (!HYDRATION_INTAKE_KEYS.some((key) => (num(entry[key]) ?? 0) > 0)) continue
    const time = dateAt(entry.calendarDate)
    await deps.insertRawRecord(
      user,
      makeRaw('garmin_hydration', `garmin-hydration-${entry.calendarDate}`, time, entry),
    )
    const drunk = num(entry.valueInML)
    if (drunk !== undefined && drunk > 0) {
      await deps.insertTimeSeries(user, [point('hydration', time, 'mL', drunk)])
    }
    stored++
  }
  return stored
}

/** Noon of the UTC day Garmin last updated the value, so an answer repeated for every requested day is one point. */
const lastUpdatedNoon = (value: unknown): Date | null => {
  const updated = timeOf(value)
  return updated ? dateAt(updated.toISOString().slice(0, 10)) : null
}

export const processFitnessAge = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  const entries = itemsOf(data)
  if (entries.length === 0 || !requestedDate) {
    return recordUnplaced(
      user,
      'fitnessAge',
      'garmin_fitness_age',
      'garmin-fitness-age',
      data,
      requestedDate,
      deps,
    )
  }
  await deps.insertRawRecord(
    user,
    makeRaw(
      'garmin_fitness_age',
      `garmin-fitness-age-${requestedDate}`,
      dateAt(requestedDate),
      rawData(data),
    ),
  )

  if (!entries.some((entry) => 'fitnessAge' in entry || 'invalidReason' in entry)) {
    warnUnplaced(user, 'fitnessAge', data, requestedDate, deps)
    return 1
  }
  const entry = entries.find((e) => (num(e.fitnessAge) ?? 0) > 0 && e.invalidReason == null)
  if (entry) {
    const time = lastUpdatedNoon(entry.lastUpdated) ?? dateAt(requestedDate)
    await deps.insertTimeSeries(user, [point('fitness_age', time, 'years', num(entry.fitnessAge)!)])
  }
  return 1
}

/**
 * Kept as Garmin sends them, and the account-wide zones are stored in the settings, where they are a zone source the
 * user can choose; a custom choice is not changed, and an unreadable answer keeps the zones stored before.
 */
export const processHeartRateZones = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  await deps.insertRawRecord(
    user,
    makeRaw(
      'garmin_heart_rate_zones',
      'garmin-hr-zones',
      new Date(),
      Array.isArray(data) ? { entries: data } : rawData(data),
    ),
  )
  const zones = garminHrZoneThresholds(data)
  if (zones) await deps.storeGarminHrZones(user, zones)
  return 1
}

/** A Garmin meal on a day is always the same Aurboda meal, so syncing the day again replaces it. */
export const garminMealId = (date: string, key: string | number): string =>
  uuidFromText(`garmin-meal:${date}:${key}`)

const MACROS = ['calories', 'protein', 'carbs', 'fat'] as const

/** Garmin's nutrient → the key and unit the Cronometer import writes for it; vitamin D arrives in µg and is kept in IU. */
const MICROS: Record<string, { key: string; unit: string; factor?: number }> = {
  calcium: { key: 'calcium', unit: 'mg' },
  cholesterol: { key: 'cholesterol', unit: 'mg' },
  iron: { key: 'iron', unit: 'mg' },
  monounsaturatedFat: { key: 'monounsaturated', unit: 'g' },
  polyunsaturatedFat: { key: 'polyunsaturated', unit: 'g' },
  potassium: { key: 'potassium', unit: 'mg' },
  saturatedFat: { key: 'saturated', unit: 'g' },
  sodium: { key: 'sodium', unit: 'mg' },
  sugar: { key: 'sugars', unit: 'g' },
  transFat: { key: 'trans_fats', unit: 'g' },
  vitaminA: { key: 'vitamin_a', unit: 'µg' },
  vitaminC: { key: 'vitamin_c', unit: 'mg' },
  vitaminD: { factor: 40, key: 'vitamin_d', unit: 'iu' },
}

interface LoggedFood {
  item: Item
  nutrition: Item
  quantity: number
}

const loggedFoodsOf = (meal: Item): LoggedFood[] =>
  itemsOf(Array.isArray(meal.loggedFoods) ? meal.loggedFoods : []).map((item) => {
    const quantity = num(item.servingQty)
    return {
      item,
      nutrition: isPlainObject(item.nutritionContent) ? item.nutritionContent : {},
      quantity: quantity !== undefined && quantity > 0 ? quantity : 1,
    }
  })

/**
 * Whether a food's nutrients are per serving, to be multiplied by its `servingQty`: the document does not
 * say. Whichever reading lands nearer the meal's own calorie total wins; without a total they are taken as given.
 */
const perServing = (foods: LoggedFood[], mealCalories: number | undefined): boolean => {
  if (mealCalories === undefined) return false
  const asGiven = foods.reduce((sum, food) => sum + (num(food.nutrition.calories) ?? 0), 0)
  const multiplied = foods.reduce((sum, food) => sum + (num(food.nutrition.calories) ?? 0) * food.quantity, 0)
  return Math.abs(multiplied - mealCalories) < Math.abs(asGiven - mealCalories)
}

const foodsSum = (foods: LoggedFood[], key: string, multiply: boolean): number | undefined => {
  const values = foods.flatMap((food) => {
    const value = num(food.nutrition[key])
    return value === undefined ? [] : [value * (multiply ? food.quantity : 1)]
  })
  return values.length === 0 ? undefined : values.reduce((a, b) => a + b, 0)
}

const foodName = (food: LoggedFood): string | undefined => {
  const meta = isPlainObject(food.item.foodMetaData) ? food.item.foodMetaData : {}
  const name = text(meta.foodName)
  if (!name) return undefined
  const brand = text(meta.brandName)
  return (brand ? `${brand} ${name}` : name).slice(0, 255)
}

const mealTypeOf = (meal: Item): string | undefined => {
  const name = text(meal.defaultMealName) ?? text(meal.mealName)
  if (!name) return undefined
  const type = name.toLowerCase().slice(0, 50)
  return type === 'snacks' ? 'snack' : type
}

const mealTime = async (
  user: string,
  date: string,
  meal: Item,
  foods: LoggedFood[],
  deps: GarminProcessDeps,
): Promise<string> => {
  const logged = foods
    .map((food) => text(food.item.mealDateTimeWithOffset))
    .find((value) => value !== undefined)
  const loggedMs = logged === undefined ? Number.NaN : Date.parse(logged)
  if (Number.isFinite(loggedMs)) return new Date(loggedMs).toISOString()

  const start = isPlainObject(meal.startTime) ? meal.startTime : {}
  const hour = num(start.hour)
  const minute = num(start.minute) ?? 0
  if (hour !== undefined && hour >= 0 && hour < 24 && minute >= 0 && minute < 60) {
    const tz = await deps.getUserTimezone(user)
    const zoned = Temporal.PlainDate.from(date)
      .toPlainDateTime({ hour: Math.trunc(hour), minute: Math.trunc(minute) })
      .toZonedDateTime(tz)
    return new Date(zoned.epochMilliseconds).toISOString()
  }
  return dateAt(date).toISOString()
}

const micronutrients = (foods: LoggedFood[], multiply: boolean): Record<string, NutrientValue> => {
  const micros: Record<string, NutrientValue> = {}
  for (const [garminKey, { factor = 1, key, unit }] of Object.entries(MICROS)) {
    const total = foodsSum(foods, garminKey, multiply)
    if (total !== undefined && total > 0) micros[key] = { unit, value: round(total * factor, 4) }
  }
  return micros
}

const buildMeal = async (
  user: string,
  date: string,
  id: string,
  detail: Item,
  foods: LoggedFood[],
  deps: GarminProcessDeps,
): Promise<AddMealInput> => {
  const meal = isPlainObject(detail.meal) ? detail.meal : {}
  const total = isPlainObject(detail.mealNutritionContent) ? detail.mealNutritionContent : undefined
  const multiply = perServing(foods, num(total?.calories))
  const names = foods.map(foodName).filter((name): name is string => name !== undefined)

  const input: AddMealInput = {
    food_items: foods.flatMap((food) => {
      const name = foodName(food)
      if (!name) return []
      const unit = text(food.nutrition.servingUnit)?.slice(0, 100) ?? 'serving'
      return [{ name, quantity: food.quantity, unit }]
    }),
    id,
    source: 'garmin',
    time: await mealTime(user, date, meal, foods, deps),
  }
  const mealType = mealTypeOf(meal)
  if (mealType) input.meal_type = mealType
  if (names.length > 0) input.name = names.join(', ').slice(0, 255)
  for (const macro of MACROS) {
    const value = num(total?.[macro]) ?? foodsSum(foods, macro, multiply)
    if (value !== undefined && value >= 0) input[macro] = round(value, 2)
  }
  const fiber = foodsSum(foods, 'fiber', multiply)
  if (fiber !== undefined && fiber >= 0) input.fiber = round(fiber, 2)
  const micros = micronutrients(foods, multiply)
  if (Object.keys(micros).length > 0) input.micros = micros
  return input
}

/**
 * Each Garmin meal of the day as one Aurboda meal. A meal whose foods were all removed in Garmin
 * removes the Aurboda meal it had become.
 */
export const processNutrition = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  if (!isPlainObject(data) || !('mealDate' in data || 'mealDetails' in data)) {
    return recordUnplaced(
      user,
      'nutrition',
      'garmin_nutrition',
      'garmin-nutrition',
      data,
      requestedDate,
      deps,
    )
  }
  const date = isCalendarDate(data.mealDate) ? data.mealDate : requestedDate
  const details = itemsOf(Array.isArray(data.mealDetails) ? data.mealDetails : [])
  if (!date || details.length === 0) return 0

  const meals = details.map((detail, index) => {
    const meal = isPlainObject(detail.meal) ? detail.meal : {}
    const key = num(meal.mealId) ?? index
    return { detail, foods: loggedFoodsOf(detail), id: garminMealId(date, key) }
  })
  if (meals.some(({ foods }) => foods.length > 0)) {
    await deps.insertRawRecord(
      user,
      makeRaw('garmin_nutrition', `garmin-nutrition-${date}`, dateAt(date), data),
    )
  }

  let stored = 0
  for (const { detail, foods, id } of meals) {
    if (foods.length === 0) {
      await deps.deleteMeal(user, id)
      continue
    }
    const result = await deps.addMeal(user, await buildMeal(user, date, id, detail, foods, deps))
    if (result.success) stored++
    else {
      deps.auditError(user, 'sync', 'Failed to store a Garmin meal', { date, error: result.error })
    }
  }
  return stored
}

/** A ConnectDate: a `YYYY-MM-DD` string, or an object with the user's `localDate` or a UTC `date`. */
const connectDay = (value: unknown): string | undefined => {
  if (isCalendarDate(value)) return value
  if (!isPlainObject(value)) return undefined
  if (isCalendarDate(value.localDate)) return value.localDate
  const day = typeof value.date === 'string' ? value.date.slice(0, 10) : undefined
  return isCalendarDate(day) ? day : undefined
}

const MENSTRUATION = 'menstruation'

/** The logged period the day's cycle summary names; a predicted cycle or a pregnancy is not one. */
const storePeriod = async (user: string, summary: Item, deps: GarminProcessDeps): Promise<void> => {
  if (summary.predictedCycle === true || summary.pregnancyCycle === true) return
  const start = connectDay(summary.startDate)
  const days = num(summary.periodLength)
  if (!start || days === undefined || days <= 0) return
  const activityType = await deps.landCatalogActivityType(user, MENSTRUATION)
  if (!activityType) return

  const tz = await deps.getUserTimezone(user)
  const cycleType = text(summary.cycleType)
  const predictedLength = num(summary.predictedCycleLength)
  await deps.insertActivity(user, {
    activity_type: activityType,
    data: {
      ...(cycleType ? { cycle_type: cycleType } : {}),
      period_length_days: days,
      ...(predictedLength !== undefined ? { predicted_cycle_length_days: predictedLength } : {}),
    },
    end_time: dayStartInTz(shiftDayKey(start, Math.round(days)), tz),
    external_id: `garmin-period-${start}`,
    source: 'garmin',
    start_time: dayStartInTz(start, tz),
    title: 'Menstruation',
  })
}

/** The day's log (flow, symptoms) has no documented shape and stays in the raw record. */
export const processMenstrualCycle = async (
  user: string,
  data: unknown,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  if (!isPlainObject(data) || !('dayLog' in data || 'daySummary' in data) || !requestedDate) {
    return recordUnplaced(
      user,
      'menstrualCycle',
      'garmin_menstrual_cycle',
      'garmin-menstrual',
      data,
      requestedDate,
      deps,
    )
  }
  if (isEmptyPayload(data.dayLog) && isEmptyPayload(data.daySummary)) return 0

  await deps.insertRawRecord(
    user,
    makeRaw('garmin_menstrual_cycle', `garmin-menstrual-${requestedDate}`, dateAt(requestedDate), data),
  )
  if (isPlainObject(data.daySummary)) await storePeriod(user, data.daySummary, deps)
  return 1
}

export const keyOnlyProcessors: Record<
  GarminKeyOnlyDataType,
  (user: string, data: unknown, deps: GarminProcessDeps, requestedDate?: string) => Promise<number>
> = {
  fitnessAge: processFitnessAge,
  heartRateZones: (user, data, deps) => processHeartRateZones(user, data, deps),
  hydration: processHydration,
  menstrualCycle: processMenstrualCycle,
  nutrition: processNutrition,
  weight: processWeight,
}
