import type { FoodItemDetail } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  editItemsToBody,
  editMinimumFields,
  mealItemsToEdit,
  nameAfterRecipeClose,
  recipeItemToEdit,
  scaleNutrient,
} from './mealItems'

describe('editItemsToBody', () => {
  test('drops draft rows without food_item_id so autosave never implicitly creates items', () => {
    // The bug this guards against: every autosave keystroke without a
    // food_item_id was hitting backend findOrCreate and minting a new
    // canonical food item per partial name ("A", "As", "Ask"…).
    const body = editItemsToBody([
      { food_item_id: 'abc-123', name: 'Banana', quantity: 1, unit: 'piece' },
      { name: 'Asko' }, // user mid-type, no canonical pick yet
      { name: 'Askorbi' },
    ])
    expect(body).toEqual([{ food_item_id: 'abc-123', name: 'Banana', quantity: 1, unit: 'piece' }])
  })

  test('drops rows with food_item_id but empty/whitespace name', () => {
    expect(editItemsToBody([{ food_item_id: 'abc', name: '   ' }])).toEqual([])
  })

  test('keeps all rows that have both an id and a name', () => {
    const body = editItemsToBody([
      { food_item_id: 'a', name: 'A', quantity: 1 },
      { food_item_id: 'b', name: 'B', quantity: 2, unit: 'g' },
    ])
    expect(body).toHaveLength(2)
  })
})

describe('mealItemsToEdit', () => {
  test('handles undefined input as empty list', () => {
    expect(mealItemsToEdit(undefined)).toEqual([])
  })

  test('snapshots nutrient ref values for live scaling', () => {
    const [row] = mealItemsToEdit([{ calories: 100, food_item_id: 'a', name: 'Apple', quantity: 50 }])
    expect(row.ref).toEqual({
      calories: 100,
      carbs: undefined,
      fat: undefined,
      fiber: undefined,
      protein: undefined,
      quantity: 50,
    })
  })
})

describe('scaleNutrient', () => {
  test('scales linearly to current quantity', () => {
    expect(scaleNutrient({ calories: 100, quantity: 100 }, 'calories', 250)).toBe(250)
  })

  test('returns base value when reference quantity is 0 or missing', () => {
    expect(scaleNutrient({ calories: 100, quantity: 0 }, 'calories', 50)).toBe(100)
    expect(scaleNutrient({ calories: 100 }, 'calories', 50)).toBe(100)
  })

  test('returns undefined when ref or field is missing', () => {
    expect(scaleNutrient(undefined, 'calories', 50)).toBeUndefined()
    expect(scaleNutrient({ quantity: 100 }, 'calories', 50)).toBeUndefined()
  })

  test('portion path: scales by count × base_equivalent / canonical default_quantity', () => {
    // 100 g chocolate base, 500 kcal/100 g. "3 ruta" where ruta = 3.4 g →
    // 500 × 3 × 3.4 / 100 = 51 kcal.
    const canonicalRef = { calories: 500, quantity: 100 }
    expect(
      scaleNutrient(canonicalRef, 'calories', undefined, { count: 3, base_equivalent: 3.4 }),
    ).toBeCloseTo(51, 2)
  })

  test('portion path ignores currentQuantity in favor of portion math', () => {
    // currentQuantity should be irrelevant when portionScale is supplied —
    // the bug this guards: pre-fix the formula used the row's `quantity`
    // (which for portion-pinned rows is the entered portion_count, not the
    // canonical default_quantity), causing wrong-scale display on load.
    const canonicalRef = { calories: 500, quantity: 100 }
    const withQty = scaleNutrient(canonicalRef, 'calories', 9999, { count: 1, base_equivalent: 10 })
    const withoutQty = scaleNutrient(canonicalRef, 'calories', undefined, { count: 1, base_equivalent: 10 })
    expect(withQty).toBe(withoutQty)
    expect(withQty).toBe(50) // 500 × 1 × 10 / 100
  })
})

describe('mealItemsToEdit + editItemsToBody portion round-trip', () => {
  test('portion-pinned input survives the load → save cycle', () => {
    // The meal response carries food_item_portion_id + portion_count for
    // portion-pinned rows. mealItemsToEdit must preserve both so that
    // editItemsToBody emits the portion-path payload on save.
    const [row] = mealItemsToEdit([
      {
        food_item_id: 'food-a',
        food_item_portion_id: 'portion-a',
        portion_count: 3,
        name: 'Choklad',
        quantity: 3, // server stored the entered count
        unit: 'ruta',
        calories: 51,
      },
    ])
    expect(row.food_item_portion_id).toBe('portion-a')
    expect(row.portion_count).toBe(3)

    const body = editItemsToBody([row])
    expect(body).toHaveLength(1)
    expect(body![0]).toEqual({
      food_item_id: 'food-a',
      food_item_portion_id: 'portion-a',
      portion_count: 3,
      name: 'Choklad',
    })
  })

  test('legacy row (no portion fields) round-trips through the legacy payload', () => {
    const [row] = mealItemsToEdit([
      { food_item_id: 'food-b', name: 'B', quantity: 200, unit: 'g', calories: 80 },
    ])
    expect(row.food_item_portion_id).toBeUndefined()
    expect(row.portion_count).toBeUndefined()

    const body = editItemsToBody([row])
    expect(body![0]).toEqual({ food_item_id: 'food-b', name: 'B', quantity: 200, unit: 'g' })
  })
})

describe('recipeItemToEdit', () => {
  const food = {
    calories: 150,
    default_quantity: 1,
    default_unit: 'buns',
    id: 'buns-id',
    name: 'Buns',
  } as FoodItemDetail
  const whole = {
    base_equivalent: 12,
    food_item_id: 'buns-id',
    id: 'recipe-id',
    label_unit: 'recipe',
    sort_order: 0,
    created_at: '2026-12-26T10:00:00.000Z',
    updated_at: '2026-12-26T10:00:00.000Z',
  }

  test('replaces the typed address with a share of the recipe', () => {
    const row = recipeItemToEdit({ _isNew: true, name: 'https://site.example/buns' }, food, {
      portion: whole,
      portion_count: 0.25,
    })
    expect(row._isNew).toBe(false)
    expect(editItemsToBody([row])).toEqual([
      { food_item_id: 'buns-id', food_item_portion_id: 'recipe-id', name: 'Buns', portion_count: 0.25 },
    ])
    expect(scaleNutrient(row.ref, 'calories', row.quantity, { base_equivalent: 12, count: 0.25 })).toBe(450)
  })

  test("drops the previous food's portion when counted in the base unit", () => {
    const row = recipeItemToEdit(
      {
        food_item_id: 'old',
        food_item_portion_id: 'old-portion',
        name: 'Old',
        portion: { base_equivalent: 5, label_unit: 'slice' },
        portion_count: 3,
      },
      food,
      { quantity: 2, unit: 'buns' },
    )
    expect(editItemsToBody([row])).toEqual([
      { food_item_id: 'buns-id', name: 'Buns', quantity: 2, unit: 'buns' },
    ])
    expect(scaleNutrient(row.ref, 'calories', row.quantity)).toBe(300)
  })
})

describe('minimum fields of an edit row', () => {
  const detail = { minimum_fields: ['iron'] }

  test('a logged row keeps its own, also when it has none and the food now does', () => {
    const [marked, unmarked] = mealItemsToEdit([
      { food_item_id: 'a', minimum_fields: ['fat'], name: 'A' },
      { food_item_id: 'b', name: 'B' },
    ])
    expect(editMinimumFields({ ...marked, quantity: 3 }, detail)).toEqual(['fat'])
    expect(editMinimumFields(unmarked, detail)).toEqual([])
  })

  test("a food picked just now has its detail's, once loaded", () => {
    expect(editMinimumFields({}, detail)).toEqual(['iron'])
    expect(editMinimumFields({}, undefined)).toBeUndefined()
  })

  test("an imported recipe has the food's, and they are not sent back", () => {
    const food = { id: 'buns-id', minimum_fields: ['fat'], name: 'Buns' } as FoodItemDetail
    const row = recipeItemToEdit({ name: '' }, food, { quantity: 1, unit: 'buns' })
    expect(row.minimum_fields).toEqual(['fat'])
    expect(editItemsToBody([row])?.[0]).not.toHaveProperty('minimum_fields')
  })
})

describe('nameAfterRecipeClose', () => {
  const food = { name: 'Buns' }

  test('an address that could not be read stays', () => {
    expect(nameAfterRecipeClose('unread', 'buns-id', food)).toBeUndefined()
    expect(nameAfterRecipeClose('unread', undefined, undefined)).toBeUndefined()
  })

  test('a row without a food is emptied', () => {
    expect(nameAfterRecipeClose('closed', undefined, undefined)).toBe('')
  })

  test("a row with a food gets the food's name back", () => {
    expect(nameAfterRecipeClose('closed', 'buns-id', food)).toBe('Buns')
  })

  test('a row whose food is not loaded is left alone', () => {
    expect(nameAfterRecipeClose('closed', 'buns-id', undefined)).toBeUndefined()
  })
})
