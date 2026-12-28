import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getIngredients, setIngredients } from './food-item-ingredients.ts'
import {
  countBaseUnitInPortion,
  countPortionIn,
  deleteFoodItemPortion,
  deletePortionsForFoodItem,
  getFoodItemPortionById,
  getPortionsByFoodItemIds,
  insertFoodItemPortion,
  listPortionsForFoodItem,
  nameBaseUnitInAmounts,
  updateFoodItemPortion,
} from './food-item-portions.ts'
import { deleteFoodItem, getFoodItemById, updateFoodItem, upsertFoodItem } from './food-items.ts'
import { getMealFoodItems, setMealFoodItems } from './meal-food-items.ts'
import { upsertMeal } from './meals.ts'

const CONTAINER_TIMEOUT = 120_000

describe('food_item_portions integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insert + list returns rows ordered by sort_order', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Choklad', default_quantity: 100, default_unit: 'g' })

    const rad = await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'rad',
      base_equivalent: 13.6,
      sort_order: 1,
    })
    const ruta = await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'ruta',
      base_equivalent: 3.4,
      sort_order: 0,
    })

    const list = await listPortionsForFoodItem(user, food.id)
    expect(list.map((p) => p.id)).toEqual([ruta.id, rad.id])
    expect(list[0].base_equivalent).toBe(3.4)
    expect(list[1].label_unit).toBe('rad')
  })

  test('countBaseUnitInPortion moves the rows in the base unit, and only those of the food', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Bun', default_quantity: 1, default_unit: 'st' })
    const other = await upsertFoodItem(user, { name: 'Bread', default_quantity: 1, default_unit: 'st' })
    const parent = await upsertFoodItem(user, { name: 'Tray' })
    const tin = await insertFoodItemPortion(user, {
      base_equivalent: 6,
      food_item_id: food.id,
      label_unit: 'tin',
    })
    await setIngredients(user, parent.id, [
      { ingredient_food_item_id: food.id, quantity: 3, unit: 'st' },
      { ingredient_food_item_id: food.id, quantity: 4 },
      { ingredient_food_item_id: food.id, quantity: 5, unit: 'g' },
      {
        food_item_portion_id: tin.id,
        ingredient_food_item_id: food.id,
        portion_count: 1,
        quantity: 1,
        unit: 'tin',
      },
      { ingredient_food_item_id: other.id, quantity: 2, unit: 'st' },
    ])
    const { id: mealId } = await upsertMeal(user, { name: 'Fika', time: new Date('2026-12-26T14:00:00Z') })
    await setMealFoodItems(user, mealId, [
      { calories: 500, food_item_id: food.id, quantity: 2, unit: 'st' },
      { calories: 90, food_item_id: other.id, quantity: 1, unit: 'st' },
    ])
    const piece = await insertFoodItemPortion(user, {
      base_equivalent: 60,
      food_item_id: food.id,
      label_unit: 'st',
    })

    await countBaseUnitInPortion(user, piece, 1)
    expect(
      (await getIngredients(user, parent.id)).map((r) => [
        r.food_item_portion_id,
        r.portion_count,
        r.quantity,
        r.unit,
      ]),
    ).toEqual([
      [piece.id, 3, 3, 'st'],
      [piece.id, 4, 4, 'st'],
      [undefined, undefined, 5, 'g'],
      [tin.id, 1, 1, 'tin'],
      [undefined, undefined, 2, 'st'],
    ])
    expect(await getMealFoodItems(user, mealId)).toMatchObject([
      { calories: 500, food_item_portion_id: piece.id, portion_count: 2, quantity: 2, unit: 'st' },
      { calories: 90, food_item_portion_id: undefined, quantity: 1, unit: 'st' },
    ])
  })

  test('a row without an amount stood for the base quantity', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { default_quantity: 100, default_unit: 'g', name: 'Bun' })
    const { id: mealId } = await upsertMeal(user, { name: 'Fika', time: new Date('2026-12-26T14:00:00Z') })
    await setMealFoodItems(user, mealId, [{ calories: 500, food_item_id: food.id }])
    const gram = await insertFoodItemPortion(user, {
      base_equivalent: 0.02,
      food_item_id: food.id,
      label_unit: 'g',
    })
    await countBaseUnitInPortion(user, gram, undefined)
    expect(await getMealFoodItems(user, mealId)).toMatchObject([{ food_item_portion_id: undefined }])
    await countBaseUnitInPortion(user, gram, 100)
    expect(await getMealFoodItems(user, mealId)).toMatchObject([
      { calories: 500, food_item_portion_id: gram.id, portion_count: 100, quantity: 100, unit: 'g' },
    ])
  })

  test('countPortionIn moves the rows of a portion to its new name, or to the base unit', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { default_quantity: 1, default_unit: 'st', name: 'Bun' })
    const parent = await upsertFoodItem(user, { name: 'Tray' })
    const portionOf = (label_unit: string) =>
      insertFoodItemPortion(user, { base_equivalent: 1, food_item_id: food.id, label_unit })
    const bun = await portionOf('bun')
    const tin = await portionOf('tin')
    const by = ({ id, label_unit }: typeof bun, portion_count: number) => ({
      food_item_portion_id: id,
      portion_count,
      quantity: portion_count,
      unit: label_unit,
    })
    await setIngredients(user, parent.id, [
      { ingredient_food_item_id: food.id, ...by(bun, 3) },
      { ingredient_food_item_id: food.id, ...by(tin, 1) },
    ])
    const { id: mealId } = await upsertMeal(user, { name: 'Fika', time: new Date('2026-12-26T14:00:00Z') })
    await setMealFoodItems(user, mealId, [{ calories: 500, food_item_id: food.id, ...by(bun, 2) }])

    await countPortionIn(user, bun, { id: bun.id, label_unit: 'bun (50 g)' })
    expect(await getIngredients(user, parent.id)).toMatchObject([
      { food_item_portion_id: bun.id, portion_count: 3, quantity: 3, unit: 'bun (50 g)' },
      by(tin, 1),
    ])
    await countPortionIn(user, bun, { label_unit: 'st' })
    const inBase = { food_item_portion_id: undefined, portion_count: undefined, unit: 'st' }
    expect(await getIngredients(user, parent.id)).toMatchObject([{ ...inBase, quantity: 3 }, by(tin, 1)])
    expect(await getMealFoodItems(user, mealId)).toMatchObject([{ ...inBase, calories: 500, quantity: 2 }])
  })

  test('nameBaseUnitInAmounts names the unit of the rows without one', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { default_quantity: 1, default_unit: 'st', name: 'Bun' })
    const parent = await upsertFoodItem(user, { name: 'Tray' })
    await setIngredients(user, parent.id, [
      { ingredient_food_item_id: food.id, quantity: 4 },
      { ingredient_food_item_id: food.id, quantity: 5, unit: 'g' },
    ])
    const { id: mealId } = await upsertMeal(user, { name: 'Fika', time: new Date('2026-12-26T14:00:00Z') })
    await setMealFoodItems(user, mealId, [{ calories: 500, food_item_id: food.id }])
    await nameBaseUnitInAmounts(user, food.id, 'st')
    expect((await getIngredients(user, parent.id)).map(({ unit }) => unit)).toEqual(['st', 'g'])
    const [row] = await getMealFoodItems(user, mealId)
    expect(row).toMatchObject({ calories: 500, unit: 'st' })
    expect(row.quantity).toBeUndefined()
  })

  test('update changes only provided fields', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Lantmjölk', default_quantity: 100, default_unit: 'g' })
    const inserted = await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'glas',
      base_equivalent: 200,
    })

    const updated = await updateFoodItemPortion(user, inserted.id, { base_equivalent: 515 })
    expect(updated?.base_equivalent).toBe(515)
    expect(updated?.label_unit).toBe('glas')
    expect(updated?.updated_at.getTime()).toBeGreaterThanOrEqual(inserted.updated_at.getTime())
  })

  test('delete removes the row and clears default_portion_id pointer', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Wraps', default_quantity: 1, default_unit: 'wrap' })
    const portion = await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'wrap',
      base_equivalent: 2,
    })
    // Set it as the food's default
    await updateFoodItem(user, food.id, { default_portion_id: portion.id })
    const before = await getFoodItemById(user, food.id)
    expect(before?.default_portion_id).toBe(portion.id)

    const deleted = await deleteFoodItemPortion(user, portion.id)
    expect(deleted).toBe(true)
    expect(await getFoodItemPortionById(user, portion.id)).toBeNull()
    const after = await getFoodItemById(user, food.id)
    expect(after?.default_portion_id).toBeUndefined()
  })

  test('getPortionsByFoodItemIds groups by food id', async () => {
    const user = getTestUser()
    const a = await upsertFoodItem(user, { name: 'A' })
    const b = await upsertFoodItem(user, { name: 'B' })
    const c = await upsertFoodItem(user, { name: 'C-no-portions' })
    await insertFoodItemPortion(user, {
      food_item_id: a.id,
      label_unit: 'x',
      base_equivalent: 1,
    })
    await insertFoodItemPortion(user, {
      food_item_id: b.id,
      label_unit: 'y',
      base_equivalent: 1,
    })
    await insertFoodItemPortion(user, {
      food_item_id: b.id,
      label_unit: 'y',
      base_equivalent: 2,
    })

    const map = await getPortionsByFoodItemIds(user, [a.id, b.id, c.id])
    expect(map.get(a.id)?.length).toBe(1)
    expect(map.get(b.id)?.length).toBe(2)
    expect(map.has(c.id)).toBe(false)
  })

  test('deleteFoodItem also cascade-deletes its portions', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Doomed', default_quantity: 1, default_unit: 'unit' })
    await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'big',
      base_equivalent: 2,
    })

    await deleteFoodItem(user, food.id)

    const remaining = await listPortionsForFoodItem(user, food.id)
    expect(remaining).toEqual([])
  })

  test('deletePortionsForFoodItem returns count and removes rows', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Bulk' })
    await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'a',
      base_equivalent: 1,
    })
    await insertFoodItemPortion(user, {
      food_item_id: food.id,
      label_unit: 'b',
      base_equivalent: 2,
    })
    const removed = await deletePortionsForFoodItem(user, food.id)
    expect(removed).toBe(2)
    expect(await listPortionsForFoodItem(user, food.id)).toEqual([])
  })
})
