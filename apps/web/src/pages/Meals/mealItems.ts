import type { FoodItemDetail, FoodItemPortion, UpdateMealBody } from '@aurboda/api-spec'

import type { RecipeMealRow } from '../../components/recipeAmount'

export interface FoodItemRef {
  /**
   * Canonical default quantity — the denominator for legacy-path scaling
   * (`nutrient × currentQuantity / quantity`).
   */
  quantity?: number
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  fiber?: number
}

export interface FoodItemEdit {
  food_item_id?: string
  name: string
  /** Free-form quantity (legacy path) — ignored when food_item_portion_id is set. */
  quantity?: number
  unit?: string
  /**
   * When set, the row is logged via the portion path: nutrients scale by
   * `portion_count × portion.base_equivalent / canonical.default_quantity`.
   */
  food_item_portion_id?: string
  /** Count of `food_item_portion_id` portions logged. Required when portion_id is set. */
  portion_count?: number
  /**
   * Snapshot of the chosen unit's label and its base_equivalent (how many
   * base units one of this unit equals), kept on the edit row so display +
   * live scaling don't have to re-look-up the food. Cleared when the user
   * reverts to the base unit / free-form path.
   */
  portion?: { label_unit: string; base_equivalent: number }
  /**
   * True for rows added this session via the "+" button (or autocomplete
   * pick from scratch). Lets the auto-default-portion effect distinguish
   * fresh rows — which should adopt the food's effective default portion —
   * from existing meal rows loaded via mealItemsToEdit, where silently
   * re-encoding a legacy `50 g` row as `1 × default portion` would
   * silently change the meal's nutrients on open. Non-persisted; never
   * sent to the backend.
   */
  _isNew?: boolean
  /**
   * Reference values for live display scaling. Captured at row creation
   * (autocomplete pick: canonical default_quantity + canonical nutrients;
   * existing item edit: server snapshot quantity + snapshot nutrients).
   * Stripped before save — the backend re-derives the snapshot from the
   * canonical food item × quantity.
   */
  ref?: FoodItemRef
  /**
   * Nutrients of `ref` that are minimums, for display only. Undefined on a food picked just now, whose
   * search result does not tell: then the food's detail does, see `editMinimumFields`.
   */
  minimum_fields?: string[]
}

export const editMinimumFields = (
  item: Partial<FoodItemEdit>,
  detail: Pick<FoodItemDetail, 'minimum_fields'> | undefined,
): string[] | undefined => item.minimum_fields ?? detail?.minimum_fields

export const mealItemsToEdit = (
  items?: {
    name: string
    food_item_id?: string
    food_item_portion_id?: string
    portion_count?: number
    quantity?: number
    unit?: string
    calories?: number
    protein?: number
    carbs?: number
    fat?: number
    fiber?: number
    minimum_fields?: string[]
  }[],
): FoodItemEdit[] =>
  (items ?? []).map((fi) => ({
    food_item_id: fi.food_item_id,
    food_item_portion_id: fi.food_item_portion_id,
    portion_count: fi.portion_count,
    minimum_fields: fi.minimum_fields ?? [],
    name: fi.name,
    quantity: fi.quantity,
    ref: {
      calories: fi.calories,
      carbs: fi.carbs,
      fat: fi.fat,
      fiber: fi.fiber,
      protein: fi.protein,
      quantity: fi.quantity,
    },
    unit: fi.unit,
  }))

type PickedFood = Pick<FoodItemDetail, 'id' | 'name'> & {
  default_unit?: string
  default_quantity?: number
} & Omit<FoodItemRef, 'quantity'>

/** The row for a food picked just now; `_isNew` until its default amount is applied. */
export const pickedFoodToEdit = (item: FoodItemEdit, food: PickedFood): FoodItemEdit => ({
  ...item,
  _isNew: true,
  food_item_id: food.id,
  // The previous food's portions don't apply.
  food_item_portion_id: undefined,
  minimum_fields: undefined,
  name: food.name,
  portion: undefined,
  portion_count: undefined,
  quantity: food.default_quantity ?? 1,
  ref: {
    calories: food.calories,
    carbs: food.carbs,
    fat: food.fat,
    fiber: food.fiber,
    protein: food.protein,
    quantity: food.default_quantity,
  },
  unit: food.default_unit ?? item.unit,
})

/** The food's effective default amount: its default unit (portion or base) and quantity. */
export const defaultAmountPatch = (
  food: Pick<FoodItemDetail, 'effective_default_portion_id' | 'effective_default_quantity' | 'portions'>,
): Partial<FoodItemEdit> | null => {
  const count = food.effective_default_quantity
  if (!food.effective_default_portion_id) {
    return count === undefined ? null : { _isNew: false, quantity: count }
  }
  const portion = food.portions?.find((p) => p.id === food.effective_default_portion_id)
  if (!portion) return null
  return {
    _isNew: false,
    food_item_portion_id: portion.id,
    portion: portionToSnapshot(portion),
    portion_count: count ?? 1,
  }
}

/**
 * Counts the row in another unit ('' is the base unit). The number already typed follows along:
 * base to portion carries `quantity`, portion to portion carries `portion_count`.
 */
export const unitPatch = (
  item: FoodItemEdit,
  food: Pick<FoodItemDetail, 'default_quantity' | 'default_unit' | 'portions'> | undefined,
  portionId: string,
): Partial<FoodItemEdit> => {
  const carried = item.portion_count ?? item.quantity
  if (!portionId) {
    return {
      food_item_portion_id: undefined,
      portion: undefined,
      portion_count: undefined,
      quantity: carried ?? food?.default_quantity,
      unit: food?.default_unit ?? item.unit,
    }
  }
  const portion = food?.portions?.find((p) => p.id === portionId)
  if (!portion) return {}
  return {
    food_item_portion_id: portion.id,
    portion: portionToSnapshot(portion),
    portion_count: carried ?? 1,
  }
}

export const portionToSnapshot = (p: FoodItemPortion) => ({
  base_equivalent: p.base_equivalent,
  label_unit: p.label_unit,
})

/** The row for an amount of an imported recipe. Not `_isNew`, so the food's default amount is not put over it. */
export const recipeItemToEdit = (
  item: FoodItemEdit,
  food: FoodItemDetail,
  row: RecipeMealRow,
): FoodItemEdit => ({
  ...item,
  _isNew: false,
  food_item_id: food.id,
  food_item_portion_id: undefined,
  minimum_fields: food.minimum_fields ?? [],
  name: food.name,
  portion: undefined,
  portion_count: undefined,
  ref: {
    calories: food.calories,
    carbs: food.carbs,
    fat: food.fat,
    fiber: food.fiber,
    protein: food.protein,
    quantity: food.default_quantity,
  },
  ...('portion' in row
    ? {
        food_item_portion_id: row.portion.id,
        portion: portionToSnapshot(row.portion),
        portion_count: row.portion_count,
        quantity: food.default_quantity,
        unit: food.default_unit,
      }
    : { quantity: row.quantity, unit: row.unit }),
})

/**
 * The row's name when its recipe card closes without adding; undefined leaves it. An address that could not
 * be read stays, to be corrected, and so does the name while the row's food is not loaded.
 */
export const nameAfterRecipeClose = (
  reason: 'closed' | 'unread',
  foodItemId: string | undefined,
  food: Pick<FoodItemDetail, 'name'> | undefined,
): string | undefined => {
  if (reason === 'unread') return undefined
  return foodItemId ? food?.name : ''
}

type MealBodyItem = NonNullable<UpdateMealBody['food_items']>[number]

const isSaved = (item: FoodItemEdit): boolean => !!item.food_item_id && item.name.trim() !== ''

/** Counted in a portion, with the count empty or zero for now. */
export const lacksPortionCount = (item: FoodItemEdit): boolean =>
  !!item.food_item_portion_id && !(typeof item.portion_count === 'number' && item.portion_count > 0)

/**
 * The rows with the `minimum_fields` a save answered, which holds one item per saved row, in order.
 * Drafts, and rows changed to another food since, keep theirs.
 */
export const withSavedMinimumFields = (
  items: FoodItemEdit[],
  saved: { food_item_id?: string; minimum_fields?: string[] }[] | undefined,
): FoodItemEdit[] => {
  let position = 0
  return items.map((item) => {
    if (!isSaved(item)) return item
    const answer = saved?.[position++]
    if (!answer || answer.food_item_id !== item.food_item_id) return item
    return { ...item, minimum_fields: answer.minimum_fields ?? [] }
  })
}

/**
 * The meal's items as stored, plus one. An item of an old meal that is only a name is sent by its
 * name, which the server matches or adds as a food, so that adding a food never drops it.
 */
export const mealItemsPlusOne = (
  stored: Parameters<typeof mealItemsToEdit>[0],
  added: FoodItemEdit,
): MealBodyItem[] => [
  ...mealItemsToEdit(stored).flatMap((item) =>
    item.food_item_id || !item.name.trim()
      ? editItemsToBody([item])
      : [{ name: item.name, quantity: item.quantity, unit: item.unit }],
  ),
  ...editItemsToBody([added]),
]

/**
 * Build the food_items payload for an UpdateMeal request.
 *
 * Rows without `food_item_id` are treated as in-progress drafts (the user
 * is still typing in the autocomplete and hasn't picked or created a
 * canonical food item) and are excluded. This prevents the backend's
 * findOrCreate path from being triggered implicitly by autosaved keystrokes
 * — each partial name would otherwise become a new canonical food item
 * (e.g. "A", "As", "Ask", "Asko"…). Creation must go through the explicit
 * "+ Create" path in the autocomplete dropdown.
 */
export const editItemsToBody = (items: FoodItemEdit[]): MealBodyItem[] =>
  items.filter(isSaved).map((fi) =>
    fi.food_item_portion_id && typeof fi.portion_count === 'number'
      ? {
          food_item_id: fi.food_item_id,
          food_item_portion_id: fi.food_item_portion_id,
          portion_count: fi.portion_count,
          name: fi.name,
        }
      : {
          food_item_id: fi.food_item_id,
          name: fi.name,
          quantity: fi.quantity,
          unit: fi.unit,
        },
  )

/**
 * Linearly scale a reference nutrient value to the current quantity.
 *
 * Two paths, mirroring the backend:
 *   - Portion path (preferred when `portion` + `portion_count` are present):
 *     `nutrient × portion_count × portion.base_equivalent / ref.quantity`
 *     (ref.quantity is the canonical default_quantity — the denominator
 *     the canonical nutrient values are reported against.)
 *   - Legacy path: `nutrient × currentQuantity / ref.quantity` (same-unit
 *     assumption; the backend skips scaling if units don't match — the UI
 *     mirrors the simple ratio for display).
 */
export const scaleNutrient = (
  ref: FoodItemRef | undefined,
  field: keyof Omit<FoodItemRef, 'quantity'>,
  currentQuantity: number | undefined,
  portionScale?: { count: number; base_equivalent: number },
): number | undefined => {
  if (!ref) return undefined
  const baseValue = ref[field]
  if (typeof baseValue !== 'number') return undefined
  if (ref.quantity === undefined || ref.quantity === 0) return baseValue
  if (portionScale) {
    return (
      Math.round(((baseValue * portionScale.count * portionScale.base_equivalent) / ref.quantity) * 10) / 10
    )
  }
  if (currentQuantity === undefined) return baseValue
  return Math.round(((baseValue * currentQuantity) / ref.quantity) * 10) / 10
}
