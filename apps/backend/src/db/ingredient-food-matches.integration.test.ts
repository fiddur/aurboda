import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestDbClient, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { deleteFoodItem, mergeFoodItems, upsertFoodItem } from './food-items.ts'
import { getIngredientFoodMatches, upsertIngredientFoodMatches } from './ingredient-food-matches.ts'

const FLOUR = '11111111-1111-4111-8111-111111111111'
const RYE = '22222222-2222-4222-8222-222222222222'

const flour = { base_amount: 0.6, base_unit: 'g', food_item_id: FLOUR, measure: 'ml', name_key: 'vetemjol' }

describe('ingredient_food_matches integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers the rows by their names, with and without a measure', async () => {
    const user = getTestUser()
    const salt = { food_item_id: RYE, name_key: 'salt' }
    await upsertIngredientFoodMatches(user, [flour, salt])
    expect(await getIngredientFoodMatches(user, ['vetemjol', 'salt', 'smor'])).toEqual(
      new Map([
        ['vetemjol', flour],
        ['salt', salt],
      ]),
    )
    expect(await getIngredientFoodMatches(user, [])).toEqual(new Map())
  })

  test('a later choice replaces the whole row, and the last of a name counts within one call', async () => {
    const user = getTestUser()
    await upsertIngredientFoodMatches(user, [flour])
    await getTestDbClient().query("UPDATE ingredient_food_matches SET last_used_at = '2026-01-01'")
    await upsertIngredientFoodMatches(user, [flour, { food_item_id: RYE, name_key: 'vetemjol' }])
    expect([...(await getIngredientFoodMatches(user, ['vetemjol'])).values()]).toEqual([
      { food_item_id: RYE, name_key: 'vetemjol' },
    ])
    const { rows } = await getTestDbClient().query('SELECT last_used_at FROM ingredient_food_matches')
    expect(rows[0].last_used_at.getTime()).toBeGreaterThan(new Date('2026-01-02').getTime())
    await upsertIngredientFoodMatches(user, [])
  })

  test('the same food chosen without a measure keeps the one it has', async () => {
    const user = getTestUser()
    const again = { food_item_id: FLOUR, name_key: 'vetemjol' }
    const spoon = { base_amount: 1, base_unit: 'g', food_item_id: RYE, measure: 'ml', name_key: 'smor' }
    await upsertIngredientFoodMatches(user, [flour])
    await upsertIngredientFoodMatches(user, [again, spoon, { food_item_id: RYE, name_key: 'smor' }])
    expect(await getIngredientFoodMatches(user, ['vetemjol', 'smor'])).toEqual(
      new Map([
        ['vetemjol', flour],
        ['smor', spoon],
      ]),
    )
    const heavier = { ...flour, base_amount: 0.65 }
    await upsertIngredientFoodMatches(user, [heavier])
    expect((await getIngredientFoodMatches(user, ['vetemjol'])).get('vetemjol')).toEqual(heavier)
  })

  test('goes with its food', async () => {
    const user = getTestUser()
    const food = await upsertFoodItem(user, { name: 'Flour' })
    await upsertIngredientFoodMatches(user, [
      { ...flour, food_item_id: food.id },
      { food_item_id: RYE, name_key: 'rag' },
    ])
    await deleteFoodItem(user, food.id)
    expect([...(await getIngredientFoodMatches(user, ['vetemjol', 'rag'])).keys()]).toEqual(['rag'])
  })

  test.each([
    ['the same base unit', 'g', { base_amount: 0.6, base_unit: 'g', measure: 'ml' }],
    ['another base unit', 'dl', {}],
    ['no base unit', undefined, {}],
  ])('follows a merge into a food with %s', async (_, default_unit, measure) => {
    const user = getTestUser()
    const source = await upsertFoodItem(user, { default_unit: 'g', name: 'Flour' })
    const target = await upsertFoodItem(user, { default_unit, name: 'Wheat flour' })
    const other = { ...flour, food_item_id: RYE, name_key: 'rag' }
    await upsertIngredientFoodMatches(user, [{ ...flour, food_item_id: source.id }, other])
    await mergeFoodItems(user, source.id, target.id)
    expect(await getIngredientFoodMatches(user, ['vetemjol', 'rag'])).toEqual(
      new Map([
        ['vetemjol', { ...measure, food_item_id: target.id, name_key: 'vetemjol' }],
        ['rag', other],
      ]),
    )
  })

  test('follows a merge into a shared food by the unit that food has', async () => {
    const user = getTestUser()
    const merged = async (centralDefaultUnit: string) => {
      const source = await upsertFoodItem(user, { default_unit: 'g', name: 'Flour' })
      await upsertIngredientFoodMatches(user, [{ ...flour, food_item_id: source.id }])
      await mergeFoodItems(user, source.id, RYE, { centralDefaultUnit })
      return (await getIngredientFoodMatches(user, ['vetemjol'])).get('vetemjol')
    }
    expect(await merged('g')).toEqual({ ...flour, food_item_id: RYE })
    expect(await merged('ml')).toEqual({ food_item_id: RYE, name_key: 'vetemjol' })
  })
})
