import {
  type FrequentFoodItem,
  type FrequentMeal,
  type JournalEntryRef,
  NUTRIENT_FIELD_NAMES,
} from '@aurboda/api-spec'

import {
  deleteMeal as dbDeleteMeal,
  findMealsContainingFoodItem,
  type FoodItemPortionRow,
  getFoodItemPortionById,
  getFoodItemSensitivityNamesBatch,
  listPortionsForFoodItem,
  getFrequentFoodItems as dbGetFrequentFoodItems,
  getFrequentMeals as dbGetFrequentMeals,
  getMealById as dbGetMealById,
  getMealFoodItems,
  getMealFoodItemsBatch,
  getMeals as dbGetMeals,
  setMealFoodItems,
  updateMeal as dbUpdateMeal,
  upsertMeal as dbUpsertMeal,
  type Meal,
  type MealFoodItem,
  type MealFoodItemLink,
  type Micros,
} from '../db/index.ts'
import { isClientFacingError } from '../http-error.ts'
import { getCentralDb } from './central-db.ts'
import { withDerivedNutrients } from './derived-nutrients.ts'
import {
  cacheCompositeNutrients,
  createFoodItemsService,
  type FoodItemDisplay,
  getEffectiveNutrients,
  type MergedFoodItem,
  resolveFoodItemDisplay,
} from './food-items.ts'
import { listJournalEntryRefs, syncNoteTimesForEntity } from './notes.ts'

interface FoodItemInput {
  food_item_id?: string
  /** When set, the row is logged as `portion_count` of this portion. */
  food_item_portion_id?: string
  /** Required when food_item_portion_id is set. */
  portion_count?: number
  name: string
  /** Legacy free-form quantity (when no portion is selected). */
  quantity?: number
  /** Legacy free-form unit (when no portion is selected). */
  unit?: string
  icon?: string
}

export interface AddMealInput {
  id?: string
  time: string // ISO 8601
  meal_type?: string
  name?: string
  source?: string
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  fiber?: number
  food_items?: FoodItemInput[]
  micros?: Micros
  notes?: string
  sensitivities?: string[]
}

export interface UpdateMealInput {
  time?: string
  meal_type?: string
  name?: string | null
  calories?: number | null
  protein?: number | null
  carbs?: number | null
  fat?: number | null
  fiber?: number | null
  food_items?: FoodItemInput[] | null
  micros?: Micros | null
  notes?: string | null
  sensitivities?: string[] | null
}

interface MealResponse {
  id: string
  time: string
  meal_type?: string
  name?: string
  source: string
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  fiber?: number
  food_items?: MealFoodItem[]
  micros?: Micros
  notes?: string
  nutrients?: Record<string, number>
  nutrient_data_incomplete?: boolean
  sensitivities?: string[]
  minimum_fields?: string[]
  created_at: string
  journal_entries?: JournalEntryRef[]
}

/**
 * Result discriminator the route layer maps to HTTP status:
 *   - 'not_found' → 404 (the meal id doesn't resolve)
 *   - 'invalid' → 400 (validation failure — bad portion id, missing
 *     portion_count, etc.)
 * Undefined `errorCode` on a successful response, or treated as 500 if
 * `success: false` arrives without one.
 */
type MealResultErrorCode = 'not_found' | 'invalid'

interface MealResult {
  success: boolean
  data?: MealResponse
  error?: string
  errorCode?: MealResultErrorCode
}

interface MealsResult {
  success: boolean
  data?: MealResponse[]
  error?: string
}

type EnrichedMeal = Meal & { nutrients?: Record<string, number>; nutrient_data_incomplete?: boolean }

/**
 * Combine the meal's directly-set flags (stored on the meal row) with the
 * flags currently set on each of its food items. Flags from items are NOT
 * snapshotted — they're resolved live, so flag changes on a food item
 * propagate automatically to every meal that references it.
 */
const computeMealSensitivities = (meal: EnrichedMeal): string[] | undefined => {
  const direct = meal.sensitivities ?? []
  const fromItems: string[] = []
  for (const item of meal.food_items ?? []) {
    if (item.sensitivities) fromItems.push(...item.sensitivities)
  }
  if (direct.length === 0 && fromItems.length === 0) return undefined
  return [...new Set([...direct, ...fromItems])]
}

/** The union of the items' snapshots: a total with a minimum in it is itself a minimum. */
const mealMinimumFields = (meal: EnrichedMeal): string[] | undefined => {
  const fields = new Set((meal.food_items ?? []).flatMap((item) => item.minimum_fields ?? []))
  return fields.size > 0 ? [...fields] : undefined
}

const formatMeal = (meal: EnrichedMeal): MealResponse => ({
  calories: meal.calories,
  carbs: meal.carbs,
  created_at: meal.created_at.toISOString(),
  fat: meal.fat,
  fiber: meal.fiber,
  food_items: meal.food_items,
  id: meal.id,
  meal_type: meal.meal_type,
  micros: meal.micros,
  minimum_fields: mealMinimumFields(meal),
  name: meal.name,
  notes: meal.notes,
  nutrient_data_incomplete: meal.nutrient_data_incomplete,
  nutrients: meal.nutrients,
  protein: meal.protein,
  sensitivities: computeMealSensitivities(meal),
  source: meal.source,
  time: meal.time.toISOString(),
})

/**
 * Name, icon, and sensitivity flag names are all resolved live (not
 * snapshotted): name/icon via `displayMap` against the canonical food
 * item, sensitivities via `sensitivityMap` against the food_item ↔ flag
 * junction. When the canonical can't be resolved (e.g. hard-deleted
 * without a merge re-pointer) we fall back to the row's legacy snapshot
 * columns for the label so historical meals still render something.
 *
 * Sensitivities have no equivalent legacy fallback — when the canonical
 * food item is gone, item-derived flags drop off the meal. This is
 * intentional: the whole point of live resolution is that flags follow
 * the food item, and a deleted food item simply has no flags. Names/
 * icons need a fallback because the meal must still render a label;
 * sensitivities are additive and gracefully degrade to nothing.
 */
const linksToFoodItems = (
  links: MealFoodItemLink[],
  displayMap: Map<string, FoodItemDisplay>,
  sensitivityMap: Map<string, string[]>,
): MealFoodItem[] =>
  links.map((link) => {
    const display = displayMap.get(link.food_item_id)
    const sensitivities = sensitivityMap.get(link.food_item_id) ?? []
    return {
      food_item_id: link.food_item_id,
      food_item_portion_id: link.food_item_portion_id,
      portion_count: link.portion_count,
      name: display?.name ?? link.legacy_food_item_name ?? '',
      icon: display?.icon ?? link.legacy_food_item_icon,
      quantity: link.quantity as number | undefined,
      unit: link.unit as string | undefined,
      calories: link.calories as number | undefined,
      protein: link.protein as number | undefined,
      carbs: link.carbs as number | undefined,
      fat: link.fat as number | undefined,
      fiber: link.fiber as number | undefined,
      sensitivities: sensitivities.length > 0 ? sensitivities : undefined,
      minimum_fields: link.minimum_fields,
    }
  })

/**
 * Each link is run through `withDerivedNutrients` first so totals include
 * vitamin A (RAE), niacin equivalents, salt/sodium cross-fill, etc. when
 * the food item only carries the precursor fields.
 */
const aggregateNutrients = (links: MealFoodItemLink[]): Record<string, number> => {
  const totals: Record<string, number> = {}
  for (const link of links) {
    const derived = withDerivedNutrients(link as Record<string, unknown>)
    for (const field of NUTRIENT_FIELD_NAMES) {
      const val = derived[field]
      if (typeof val === 'number' && val > 0) {
        totals[field] = (totals[field] ?? 0) + val
      }
    }
  }
  for (const key of Object.keys(totals)) {
    totals[key] = Math.round(totals[key] * 100) / 100
  }
  return totals
}

/**
 * Extract the macro fields the caller explicitly provided so the recompute
 * step can leave them alone (manual override wins).
 */
const pickExplicitMacros = (
  input: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat' | 'fiber', number | null | undefined>>,
): Partial<Record<'calories' | 'protein' | 'carbs' | 'fat' | 'fiber', number | null>> => {
  const out: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat' | 'fiber', number | null>> = {}
  for (const key of ['calories', 'protein', 'carbs', 'fat', 'fiber'] as const) {
    if (input[key] !== undefined) out[key] = input[key] as number | null
  }
  return out
}

export const hasIncompleteNutrients = (links: MealFoodItemLink[]): boolean =>
  links.some((link) => link.calories === undefined || link.calories === null)

const attachFoodItems = async (user: string, meals: Meal[]): Promise<EnrichedMeal[]> => {
  const mealIds = meals.map((m) => m.id)
  const junctionMap = await getMealFoodItemsBatch(user, mealIds)

  // Collect every food_item_id referenced across all meals so name/icon and
  // sensitivity flag names are resolved against the live canonical rows in a
  // single batch — junction rows don't snapshot any of these any more.
  const foodItemIds: string[] = []
  for (const links of junctionMap.values()) {
    for (const link of links) foodItemIds.push(link.food_item_id)
  }
  const [displayMap, sensitivityMap] = await Promise.all([
    resolveFoodItemDisplay(user, getCentralDb(), foodItemIds),
    getFoodItemSensitivityNamesBatch(user, foodItemIds),
  ])

  return meals.map((meal) => {
    const links = junctionMap.get(meal.id)
    if (links && links.length > 0) {
      const nutrients = aggregateNutrients(links)
      const incomplete = hasIncompleteNutrients(links)
      return {
        ...meal,
        food_items: linksToFoodItems(links, displayMap, sensitivityMap),
        nutrients,
        ...(incomplete ? { nutrient_data_incomplete: true } : {}),
      }
    }
    // Fall back to JSONB food_items if no junction rows exist (legacy data)
    return meal
  })
}

/**
 * Compute the scale factor between a request and the canonical food item's
 * default quantity. Two paths:
 *
 *   1. Portion path (preferred when `portion` is resolved): the request says
 *      "log `portion_count` of this portion" and the portion encodes how much
 *      of the base unit one entry equals. Scale becomes
 *      `portion_count × portion.base_equivalent / canonical.default_quantity`.
 *   2. Legacy path: free-form `quantity` + `unit`. Same-unit assumption — if
 *      the request unit differs from the canonical default, fall back to
 *      scale = 1 (use raw values).
 */
const isUsingPortion = (
  fi: FoodItemInput,
  portion: FoodItemPortionRow | null,
): portion is FoodItemPortionRow =>
  portion !== null && typeof fi.portion_count === 'number' && fi.portion_count > 0

const computeScale = (
  fi: FoodItemInput,
  canonical: MergedFoodItem,
  portion: FoodItemPortionRow | null,
): number => {
  const defaultQty = canonical.default_quantity as number | undefined
  if (defaultQty === undefined || defaultQty === null || defaultQty === 0) return 1
  if (isUsingPortion(fi, portion)) {
    return (fi.portion_count! * portion.base_equivalent) / defaultQty
  }
  const reqQty = fi.quantity
  if (reqQty === undefined || reqQty === null) return 1
  const canonicalUnit = canonical.default_unit as string | undefined
  if (fi.unit && canonicalUnit && fi.unit !== canonicalUnit) return 1
  return reqQty / defaultQty
}

/** An amount in a unit that is neither the food's base unit nor one of its portions cannot be scaled. */
const hasUnknownUnit = (
  { unit }: Pick<FoodItemInput, 'unit'>,
  { default_unit }: MergedFoodItem,
  portion: FoodItemPortionRow | null,
): boolean => portion === null && !!unit && !!default_unit && unit !== default_unit

/** An amount in the name of one of the food's portions, sent without the portion's id, is in that portion. */
const inNamedPortion = <T extends Omit<FoodItemInput, 'name'>>(
  fi: T,
  { default_unit }: MergedFoodItem,
  portions: FoodItemPortionRow[],
): T => {
  if (fi.food_item_portion_id || !fi.unit || fi.unit === default_unit || !fi.quantity || fi.quantity <= 0) {
    return fi
  }
  const portion = portions.find(({ label_unit }) => label_unit === fi.unit)
  return portion ? { ...fi, food_item_portion_id: portion.id, portion_count: fi.quantity } : fi
}

/** A logged row to be written again as it is. */
const passThroughLink = (link: MealFoodItemLink): Record<string, unknown> => {
  const out: Record<string, unknown> = {
    food_item_id: link.food_item_id,
    food_item_name: link.legacy_food_item_name,
    food_item_icon: link.legacy_food_item_icon,
    quantity: link.quantity,
    sort_order: link.sort_order,
    unit: link.unit,
    food_item_portion_id: link.food_item_portion_id,
    portion_count: link.portion_count,
    minimum_fields: link.minimum_fields,
  }
  for (const field of NUTRIENT_FIELD_NAMES) {
    const v = link[field]
    if (typeof v === 'number') out[field] = v
  }
  return out
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * Build a junction row by snapshotting the canonical food item's nutrient
 * values scaled by quantity. Name, icon, and sensitivity flags are resolved
 * at read time so user edits propagate to past meals; the name and icon
 * written here are only the fallback for an id that later resolves nowhere.
 *
 * `effectiveValues` carries the per-default-quantity nutrients to snapshot.
 * Callers should compute it via `getEffectiveNutrients(detail)` so composite
 * recipes use derived totals (not the stale row columns) and reference-
 * enriched atomic items inherit micronutrients.
 *
 * When a `portion` is provided AND the input carries `portion_count`, the
 * row is logged via the portion path: `portion_count` is the quantity in the
 * portion's unit, nutrients scale by `portion_count × base_equivalent /
 * default_quantity`, and the legacy `quantity` / `unit` columns store
 * `portion_count` + the portion's `label_unit` so display fallback keeps
 * working even if the portion is later deleted.
 *
 * `minimumFields` are the food's; the row keeps those it has a value for.
 */
export const buildScaledJunctionItem = (
  fi: FoodItemInput,
  canonical: MergedFoodItem,
  sortOrder: number,
  effectiveValues: Record<string, number>,
  portion: FoodItemPortionRow | null = null,
  minimumFields: string[] = [],
): Record<string, unknown> => {
  const scale = computeScale(fi, canonical, portion)
  const usingPortion = isUsingPortion(fi, portion)
  const junctionItem: Record<string, unknown> = {
    food_item_id: canonical.id,
    food_item_name: canonical.name,
    food_item_icon: canonical.icon as string | undefined,
    quantity: usingPortion ? fi.portion_count! : fi.quantity,
    sort_order: sortOrder,
    unit: usingPortion ? portion.label_unit : fi.unit,
    food_item_portion_id: usingPortion ? portion.id : undefined,
    portion_count: usingPortion ? fi.portion_count : undefined,
  }
  for (const field of NUTRIENT_FIELD_NAMES) {
    const v = effectiveValues[field]
    if (typeof v === 'number') {
      junctionItem[field] = round2(v * scale)
    }
  }
  const minimums = minimumFields.filter((field) => typeof junctionItem[field] === 'number')
  if (minimums.length > 0) junctionItem.minimum_fields = minimums
  return junctionItem
}

/**
 * Resolve a food item input to its canonical row, looking in both the user
 * DB and the central shared library.
 *
 * Prefer food_item_id when present; otherwise look up by name. When the
 * name matches a central library item (e.g. an LSV food) we bind to that
 * canonical row instead of creating a per-user duplicate.
 */
const resolveCanonical = async (
  user: string,
  fi: FoodItemInput,
  source: string,
): Promise<MergedFoodItem | null> => {
  const foodItems = createFoodItemsService(getCentralDb())
  if (fi.food_item_id) {
    const byId = await foodItems.getById(user, fi.food_item_id)
    if (byId) return byId
  }
  return foodItems.findOrCreate(user, fi.name, {
    default_quantity: fi.quantity,
    default_unit: fi.unit,
    icon: fi.icon,
    source,
  })
}

/**
 * One food-item input resolved against the canonical library and (if the
 * input carries a portion id) its portion row. Carries everything
 * `setMealFoodItems` needs so the junction write is pure mapping — no
 * further lookups that could fail mid-write.
 */
interface PreparedFoodItem {
  fi: FoodItemInput
  canonical: MergedFoodItem
  /** Effective nutrient values: composite-derived / reference-enriched / atomic. */
  effective: Record<string, number>
  portion: FoodItemPortionRow | null
  minimumFields?: string[]
}

/**
 * Resolve the portion attached to a meal-entry input, enforcing that the
 * portion belongs to the food being logged. Returns null on the legacy path
 * (no portion id provided); throws (caught by the caller) when the portion
 * id doesn't resolve or targets a different food.
 */
const resolvePortionForInput = async (
  user: string,
  fi: FoodItemInput,
  canonical: MergedFoodItem,
): Promise<FoodItemPortionRow | null> => {
  if (!fi.food_item_portion_id) return null
  const portion = await getFoodItemPortionById(user, fi.food_item_portion_id)
  if (!portion) {
    throw new Error(`Portion not found: ${fi.food_item_portion_id}`)
  }
  if (portion.food_item_id !== canonical.id) {
    throw new Error(`Portion ${fi.food_item_portion_id} does not belong to food item ${canonical.id}`)
  }
  if (typeof fi.portion_count !== 'number' || fi.portion_count <= 0) {
    throw new Error('portion_count must be a positive number when food_item_portion_id is set')
  }
  return portion
}

/**
 * Pre-resolve every food item + portion BEFORE the meal row is written, so a
 * bad portion id can't leave behind an orphan meal. Canonical-resolution
 * failures preserve legacy behavior (drop the input silently); portion
 * validation failures bubble out as Error so the caller returns
 * { success: false, error } and the route maps to 400.
 *
 * Caveat: `resolveCanonical` → `findOrCreate` can still side-effect a
 * per-user food row by name BEFORE the portion check runs. So a request
 * like `{ name: "BrandNewFood", food_item_portion_id: <bogus> }` does
 * leave a freshly-created food behind even though the meal is rejected;
 * on a retry findOrCreate sees the existing row. The meal-row guarantee
 * is the load-bearing one here — orphan food rows are silent / self-
 * healing — but worth knowing.
 */
const prepareFoodItems = async (
  user: string,
  foodItems: FoodItemInput[],
  source: string,
): Promise<PreparedFoodItem[]> => {
  const service = createFoodItemsService(getCentralDb())
  const prepared: PreparedFoodItem[] = []
  for (const input of foodItems) {
    const canonical = await resolveCanonical(user, input, source)
    if (!canonical) continue
    const detail = await service.getDetail(user, canonical.id)
    const fi = inNamedPortion(input, canonical, detail?.portions ?? [])
    const effective = detail ? getEffectiveNutrients(detail) : {}
    const portion = await resolvePortionForInput(user, fi, canonical)
    prepared.push({ fi, canonical, effective, portion, minimumFields: detail?.minimum_fields })
  }
  return prepared
}

const refusedFoodItems = (error: unknown): MealResult => {
  if (!isClientFacingError(error)) throw error
  return { error: error.message, errorCode: 'invalid', success: false }
}

/**
 * Pure mapping over already-validated inputs — never throws. A row of `former` that is sent again unchanged keeps its
 * numbers when its unit is one the food does not count in any more.
 */
const writePreparedToJunction = async (
  user: string,
  mealId: string,
  prepared: PreparedFoodItem[],
  former: MealFoodItemLink[] = [],
): Promise<void> => {
  const junctionItems = prepared.map((p, i) => {
    const kept = hasUnknownUnit(p.fi, p.canonical, p.portion)
      ? former.find(
          (link) =>
            link.food_item_id === p.canonical.id &&
            link.unit === p.fi.unit &&
            link.quantity === p.fi.quantity,
        )
      : undefined
    return kept
      ? { ...passThroughLink(kept), sort_order: i }
      : buildScaledJunctionItem(p.fi, p.canonical, i, p.effective, p.portion, p.minimumFields)
  })
  await setMealFoodItems(user, mealId, junctionItems as Parameters<typeof setMealFoodItems>[2])
}

/**
 * Recompute meal-level macros (calories/protein/carbs/fat/fiber) from the
 * current junction rows and persist them on the meal row.
 *
 * Macro keys present in `explicit` are skipped — the caller's request body
 * wins (manual override). Sensitivities are no longer touched here: the
 * meal row holds only directly-set flags, and item-derived flags are
 * resolved live at read time.
 */
const recomputeMealMacros = async (
  user: string,
  mealId: string,
  explicit: Partial<Record<'calories' | 'protein' | 'carbs' | 'fat' | 'fiber', number | null>> = {},
): Promise<Meal | null> => {
  const map = await getMealFoodItemsBatch(user, [mealId])
  const links = map.get(mealId) ?? []
  const totals = aggregateNutrients(links)
  const macroKeys = ['calories', 'protein', 'carbs', 'fat', 'fiber'] as const
  const update: Record<string, number | null> = {}
  for (const key of macroKeys) {
    if (key in explicit) continue
    update[key] = links.length === 0 ? null : (totals[key] ?? 0)
  }
  if (Object.keys(update).length === 0) return null
  return dbUpdateMeal(user, mealId, update)
}

export async function addMeal(user: string, input: AddMealInput): Promise<MealResult> {
  const mealTime = new Date(input.time)

  // Pre-validate BEFORE writing the meal row: a bad portion id must not leave
  // an orphan meal with no items behind.
  let prepared: PreparedFoodItem[] = []
  if (input.food_items && input.food_items.length > 0) {
    try {
      prepared = await prepareFoodItems(user, input.food_items, input.source ?? 'manual')
    } catch (err) {
      return refusedFoodItems(err)
    }
  }

  const initialMeal = await dbUpsertMeal(user, {
    id: input.id,
    calories: input.calories,
    carbs: input.carbs,
    fat: input.fat,
    fiber: input.fiber,
    food_items: input.food_items,
    meal_type: input.meal_type,
    micros: input.micros,
    name: input.name,
    notes: input.notes,
    protein: input.protein,
    sensitivities: input.sensitivities,
    source: input.source,
    time: mealTime,
  })

  let meal = initialMeal
  if (prepared.length > 0) {
    await writePreparedToJunction(user, meal.id, prepared)
    const recomputed = await recomputeMealMacros(user, meal.id, pickExplicitMacros(input))
    if (recomputed) meal = recomputed
  }

  const [enriched] = await attachFoodItems(user, [meal])
  return { data: formatMeal(enriched), success: true }
}

export async function updateMealById(user: string, id: string, input: UpdateMealInput): Promise<MealResult> {
  // Pre-validate food items (when provided) before any mutation, same as
  // addMeal — protects against half-applied updates when a portion id is bad.
  let prepared: PreparedFoodItem[] = []
  const hasFoodItemsUpdate = input.food_items !== undefined
  const replacingWithItems =
    input.food_items !== undefined && input.food_items !== null && input.food_items.length > 0
  if (replacingWithItems) {
    try {
      // dbUpdateMeal below does its own existence check, but we need the
      // meal's `source` here to drive canonical resolution for any
      // findOrCreate calls in prepareFoodItems. A small TOCTOU window
      // between this read and dbUpdateMeal is acceptable: a meal deleted
      // between them just makes dbUpdateMeal return null below and we
      // surface the 404 then.
      const existing = await dbGetMealById(user, id)
      if (!existing) return { error: 'Meal not found', errorCode: 'not_found', success: false }
      prepared = await prepareFoodItems(user, input.food_items!, existing.source)
    } catch (err) {
      return refusedFoodItems(err)
    }
  }

  const initialMeal = await dbUpdateMeal(user, id, {
    ...input,
    food_items: input.food_items === null ? null : input.food_items,
    micros: input.micros === null ? null : input.micros,
    time: input.time ? new Date(input.time) : undefined,
  })

  if (!initialMeal) {
    return { error: 'Meal not found', errorCode: 'not_found', success: false }
  }

  let meal = initialMeal
  if (hasFoodItemsUpdate) {
    if (!replacingWithItems) {
      await setMealFoodItems(user, id, [])
    } else {
      await writePreparedToJunction(user, id, prepared, await getMealFoodItems(user, id))
    }
    const recomputed = await recomputeMealMacros(user, id, pickExplicitMacros(input))
    if (recomputed) meal = recomputed
  }

  // Comments on a meal cache the meal's time so the Timeline can place them.
  // Moving the meal has to move its comment threads with it, or a bubble stays
  // at the old moment — and a meal moved across midnight leaves its comment
  // behind as a stray note on the old day.
  if (input.time !== undefined) {
    await syncNoteTimesForEntity(user, 'meal', id, meal.time)
  }

  const [enriched] = await attachFoodItems(user, [meal])
  return { data: formatMeal(enriched), success: true }
}

/**
 * Re-snapshot every meal that includes the given food item. For each junction
 * row pointing at `foodItemId`, replace its nutrient columns with the food
 * item's *current* effective values × the row's existing scale (quantity ÷
 * canonical default_quantity), then recompute the meal-level macros. Other
 * food items in the same meal are left untouched.
 *
 * This intentionally mutates frozen meal snapshots — it's the user's "refresh
 * historical meals after I edited the recipe" action. Other paths still treat
 * snapshots as immutable.
 */
export interface ResnapshotMealsResult {
  meals_updated: number
  rows_updated: number
}

export async function resnapshotMealsForFoodItem(
  user: string,
  foodItemId: string,
): Promise<ResnapshotMealsResult> {
  const centralDb = getCentralDb()
  // Refresh the row-level derived cache first so the search dropdown,
  // frequent-meal queries, and parent recipes pick up the same values that
  // the meal snapshots are about to be rebuilt from. No-op for atomic items.
  await cacheCompositeNutrients(user, centralDb, foodItemId)

  const service = createFoodItemsService(centralDb)
  const detail = await service.getDetail(user, foodItemId)
  if (!detail) throw new Error('Food item not found')
  const canonical = detail.item
  const effective = getEffectiveNutrients(detail)

  // Pre-fetch every current portion for this food once, instead of one
  // round-trip per refreshed link. A link whose food_item_portion_id is
  // present but absent from this map points at a portion that has since
  // been deleted — handled below by preserving the existing snapshot.
  const portions = await listPortionsForFoodItem(user, foodItemId)
  const portionsById = new Map(portions.map((p) => [p.id, p]))

  const mealIds = await findMealsContainingFoodItem(user, foodItemId)
  let rowsUpdated = 0
  for (const mealId of mealIds) {
    const links = await getMealFoodItems(user, mealId)
    const updated = links.map((logged) => {
      if (logged.food_item_id !== foodItemId) {
        return passThroughLink(logged)
      }
      const link = inNamedPortion(logged, canonical, portions)
      // Portion was logged but has since been deleted: don't rescale. The
      // recorded `quantity` is the entered count and `unit` is the portion's
      // label (e.g. 'ruta'), which doesn't match the canonical default_unit
      // (e.g. 'g') — running it through computeScale
      // would fall back to scale=1 and overwrite the row with the full
      // per-default-quantity nutrients, making it more wrong than before.
      // Preserve the frozen snapshot instead. The same holds for a unit the food
      // does not count in any more.
      const portion = link.food_item_portion_id ? (portionsById.get(link.food_item_portion_id) ?? null) : null
      if ((link.food_item_portion_id && !portion) || hasUnknownUnit(link, canonical, portion)) {
        return passThroughLink(link)
      }
      rowsUpdated++
      const fi: FoodItemInput = {
        food_item_id: foodItemId,
        food_item_portion_id: portion ? portion.id : undefined,
        portion_count: portion ? link.portion_count : undefined,
        name: canonical.name,
        quantity: link.quantity as number | undefined,
        unit: link.unit as string | undefined,
      }
      return buildScaledJunctionItem(
        fi,
        canonical,
        link.sort_order,
        effective,
        portion,
        detail.minimum_fields,
      )
    })
    await setMealFoodItems(user, mealId, updated as Parameters<typeof setMealFoodItems>[2])
    await recomputeMealMacros(user, mealId)
  }
  return { meals_updated: mealIds.length, rows_updated: rowsUpdated }
}

export async function getMeal(user: string, id: string): Promise<MealResult> {
  const meal = await dbGetMealById(user, id)
  if (!meal) {
    return { error: 'Meal not found', errorCode: 'not_found', success: false }
  }

  const [[enriched], journalEntries] = await Promise.all([
    attachFoodItems(user, [meal]),
    listJournalEntryRefs(user, 'meal', [meal.id]),
  ])
  return { data: { ...formatMeal(enriched), journal_entries: journalEntries }, success: true }
}

export async function queryMeals(
  user: string,
  filters: { meal_type?: string; start?: string; end?: string },
): Promise<MealsResult> {
  const meals = await dbGetMeals(user, {
    end: filters.end ? new Date(filters.end) : undefined,
    meal_type: filters.meal_type,
    start: filters.start ? new Date(filters.start) : undefined,
  })

  const enriched = await attachFoodItems(user, meals)
  return { data: enriched.map(formatMeal), success: true }
}

/**
 * Frequently-logged meal templates, grouped by name within a meal_type.
 *
 * Enriches each entry with the food items from the most recent occurrence so
 * the UI can re-log them with one tap. Names and icons are resolved live
 * from the canonical food item — the junction stores nutrients only.
 */
export async function queryFrequentMeals(
  user: string,
  filters: { meal_type: string; limit?: number; since_days?: number },
): Promise<{ success: true; data: FrequentMeal[] }> {
  const rows = await dbGetFrequentMeals(user, {
    limit: filters.limit ?? 6,
    meal_type: filters.meal_type,
    since_days: filters.since_days ?? 90,
  })

  if (rows.length === 0) return { data: [], success: true }

  const junctionMap = await getMealFoodItemsBatch(
    user,
    rows.map((r) => r.last_meal_id),
  )

  const foodItemIds: string[] = []
  for (const links of junctionMap.values()) {
    for (const link of links) foodItemIds.push(link.food_item_id)
  }
  const displayMap = await resolveFoodItemDisplay(user, getCentralDb(), foodItemIds)

  const data: FrequentMeal[] = rows.map((row) => {
    const links = junctionMap.get(row.last_meal_id) ?? []
    // Schema requires non-empty name on each food item — when the canonical
    // doesn't resolve (deleted food item) fall back to the row's legacy
    // snapshot, then drop entries that have neither.
    const food_items = links.flatMap((link) => {
      const display = displayMap.get(link.food_item_id)
      const name = display?.name ?? link.legacy_food_item_name
      if (!name) return []
      return [
        {
          food_item_id: link.food_item_id,
          name,
          quantity: typeof link.quantity === 'number' ? link.quantity : undefined,
          unit: typeof link.unit === 'string' ? link.unit : undefined,
          icon: display?.icon ?? link.legacy_food_item_icon,
        },
      ]
    })
    const icon = food_items[0]?.icon ?? null
    return {
      name: row.name,
      meal_type: row.meal_type,
      count: row.count,
      last_time: row.last_time.toISOString(),
      icon,
      ...(food_items.length > 0 ? { food_items } : {}),
    }
  })

  return { data, success: true }
}

/**
 * Top-N food items by usage in the user's meal log over the last
 * `since_days`. Names and icons are resolved live from the canonical food
 * items so renames and icon edits show up immediately, without needing to
 * resnapshot historical meal rows.
 */
export async function queryFrequentFoodItems(
  user: string,
  filters: { limit?: number; since_days?: number; meal_type?: string },
): Promise<{ success: true; data: FrequentFoodItem[] }> {
  const rows = await dbGetFrequentFoodItems(user, {
    limit: filters.limit ?? 10,
    meal_type: filters.meal_type,
    since_days: filters.since_days ?? 90,
  })
  const displayMap = await resolveFoodItemDisplay(
    user,
    getCentralDb(),
    rows.map((r) => r.food_item_id),
  )
  return {
    data: rows.map((row) => {
      const display = displayMap.get(row.food_item_id)
      return {
        count: row.count,
        food_item_id: row.food_item_id,
        icon: display?.icon ?? row.legacy_icon ?? null,
        last_quantity: row.last_quantity,
        last_unit: row.last_unit,
        last_used: row.last_used.toISOString(),
        name: display?.name ?? row.legacy_name ?? '',
      }
    }),
    success: true,
  }
}

export async function deleteMealById(
  user: string,
  id: string,
): Promise<{ success: boolean; error?: string }> {
  const deleted = await dbDeleteMeal(user, id)
  return deleted ? { success: true } : { error: 'Meal not found', success: false }
}
