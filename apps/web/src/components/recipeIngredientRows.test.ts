import type { FoodItemDetail, RecipeIngredientCandidate, RecipeIngredientLine } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import {
  amountHint,
  countedText,
  importIngredients,
  isCounted,
  matchedNumbers,
  rowEnergy,
  rowsFromLines,
  withPicked,
  withReadFood,
  withSearch,
} from './recipeIngredientRows'

const flour: RecipeIngredientCandidate = {
  default_quantity: 100,
  default_unit: 'g',
  food_item_id: 'flour',
  name: 'Vetemjöl',
  nutrients: { calories: 350, protein: 10 },
  portions: [{ base_equivalent: 60, id: 'dl', label_unit: 'dl' }],
  remembered: false,
  source: 'manual',
  suggested: { food_item_portion_id: 'dl', portion_count: 3 },
}
const milk: RecipeIngredientCandidate = {
  ...flour,
  default_quantity: 1,
  default_unit: 'dl',
  food_item_id: 'milk',
  name: 'Mjölk',
  nutrients: { calories: 40 },
  portions: [],
  suggested: { quantity: 6, unit: 'dl' },
}

const line = (text: string, overrides: Partial<RecipeIngredientLine> = {}): RecipeIngredientLine => ({
  adds_nothing: false,
  candidates: [],
  line: text,
  ...overrides,
})
const flourLine = line('3 dl vetemjöl', { amount: 3, candidates: [flour], name: 'vetemjöl', unit: 'dl' })
const milkLine = line('6 dl mjölk', { amount: 6, candidates: [milk], name: 'mjölk', unit: 'dl' })
const saltLine = line('salt', { name: 'salt' })
const water = line('1 dl vatten', { adds_nothing: true, amount: 1, name: 'vatten', unit: 'dl' })

const detail = (overrides: Partial<FoodItemDetail> = {}): FoodItemDetail =>
  ({
    calories: 330,
    default_quantity: 100,
    default_unit: 'g',
    id: 'rye',
    name: 'Rågmjöl',
    portions: [{ base_equivalent: 5, id: 'st', label_unit: 'st' }],
    zinc: 2,
    ...overrides,
  }) as unknown as FoodItemDetail

const picked = (from: RecipeIngredientLine, food: FoodItemDetail | undefined, id = 'rye') =>
  withReadFood(withPicked(rowsFromLines([from])[0], { id, name: 'Rågmjöl' }), id, food)

describe('rowsFromLines', () => {
  it('fills in the best candidate with its amount, and has no row for water', () => {
    expect(rowsFromLines([flourLine, water, milkLine, saltLine])).toMatchObject([
      { amount: '3', food: { id: 'flour' }, search: 'Vetemjöl', unit: 'dl' },
      { amount: '6', food: { id: 'milk' }, search: 'Mjölk', unit: '' },
      { amount: '', search: '' },
    ])
  })

  it('leaves the amount empty when it cannot be told', () => {
    const [row] = rowsFromLines([{ ...flourLine, candidates: [{ ...flour, suggested: undefined }] }])
    expect(row).toMatchObject({ amount: '', food: { id: 'flour' }, unit: '' })
    expect(isCounted(row)).toBe(false)
  })
})

describe('another food', () => {
  it('has its amount worked out from the line', () => {
    expect(picked({ ...flourLine, amount: 0.2, unit: 'kg' }, detail())).toMatchObject({
      amount: '200',
      food: { id: 'rye', nutrients: { calories: 330 } },
      search: 'Rågmjöl',
      unit: '',
    })
    expect(picked(flourLine, detail())).toMatchObject({ amount: '', food: { id: 'rye' } })
  })

  it('keeps what was suggested when it is one of the candidates', () => {
    const suggested = { quantity: 120, unit: 'g' }
    const from = { ...flourLine, candidates: [flour, { ...flour, food_item_id: 'rye', suggested }] }
    expect(picked(from, detail())).toMatchObject({ amount: '120', unit: '' })
  })

  it.each([{ calories: undefined }, { default_quantity: undefined }])('is refused with %o', (without) => {
    const row = picked(flourLine, detail(without))
    expect(row).toMatchObject({ problem: 'no_energy', search: 'Rågmjöl' })
    expect(isCounted(row)).toBe(false)
  })

  it('says when it could not be read, and the last one picked wins', () => {
    expect(picked(flourLine, undefined).problem).toBe('unread')
    const waiting = withPicked(rowsFromLines([flourLine])[0], { id: 'oats', name: 'Havre' })
    expect(withReadFood(waiting, 'rye', detail())).toBe(waiting)
  })

  it('is searched for by any other text than the name', () => {
    const [row] = rowsFromLines([flourLine])
    expect(withSearch(row, 'Vetemjöl').food).toBeDefined()
    expect(withSearch(row, 'Vetemjö')).toMatchObject({ amount: '', search: 'Vetemjö' })
  })
})

describe('matchedNumbers', () => {
  const rows = rowsFromLines([flourLine, milkLine])

  it('sums what a portion gets, by the scale of the server', () => {
    expect(rows.map(rowEnergy)).toEqual([630, 240])
    expect(matchedNumbers(rows, { servings: 4 })).toEqual({
      minimum_fields: [],
      nutrition_state: 'none',
      per_portion: { calories: 217.5, protein: 4.5 },
      servings: 4,
      servings_text: 'portion',
    })
  })

  it('is of one whole recipe without a number of servings', () => {
    expect(matchedNumbers(rows, { servings_text: 'pancakes' })).toMatchObject({
      per_portion: { calories: 870 },
      servings: undefined,
      servings_text: 'recipe',
    })
  })

  it('is a minimum while a row is not counted, and nothing without any', () => {
    const [first, second] = rows
    const partly = matchedNumbers([first, { ...second, left_out: true }], { servings: 1 })
    expect(partly?.per_portion).toEqual({ calories: 630, protein: 18 })
    expect(partly?.minimum_fields).toEqual(expect.arrayContaining(['calories', 'protein', 'fat']))
    expect(matchedNumbers([{ ...first, amount: '0' }], { servings: 1 })).toBeUndefined()
  })
})

describe('the minimums of the foods', () => {
  const soup = { ...milk, minimum_fields: ['calories'] }
  const [first, second] = rowsFromLines([flourLine, { ...milkLine, candidates: [soup] }])
  const read = picked(flourLine, detail({ minimum_fields: ['zinc', 'protein', 'calories'] }))

  it('are those of the recipe while their rows are counted', () => {
    expect(matchedNumbers([first, second], { servings: 1 })?.minimum_fields).toEqual(['calories'])
    expect(matchedNumbers([{ ...read, amount: '10' }, second], { servings: 1 })?.minimum_fields).toEqual([
      'calories',
      'protein',
    ])
    expect(matchedNumbers([first], { servings: 1 })?.minimum_fields).toEqual([])
  })
})

describe('importIngredients', () => {
  it('has the counted rows, in the unit they are counted in', () => {
    const [first, second, salt] = rowsFromLines([flourLine, milkLine, saltLine])
    expect(importIngredients([first, second, salt, { ...first, left_out: true }])).toEqual([
      { food_item_id: 'flour', food_item_portion_id: 'dl', line: '3 dl vetemjöl', portion_count: 3 },
      { food_item_id: 'milk', line: '6 dl mjölk', quantity: 6, unit: 'dl' },
    ])
  })
})

describe('texts', () => {
  const [counted] = rowsFromLines([flourLine])
  const [missing] = rowsFromLines([saltLine])
  const [atLeast] = rowsFromLines([{ ...flourLine, candidates: [{ ...flour, minimum_fields: ['protein'] }] }])

  it.each([
    [[], 'There is nothing to count in these ingredients.'],
    [[counted], 'The ingredient is counted.'],
    [[counted, counted], 'All 2 ingredients are counted.'],
    [
      [counted, atLeast],
      'All 2 ingredients are counted. A food among them has minimum values, so the numbers are at least these.',
    ],
    [[missing, missing], 'No ingredient is counted yet.'],
    [[counted, missing], '1 of 2 ingredients is not counted yet, so the numbers are at least these.'],
    [
      [counted, missing, missing],
      '2 of 3 ingredients are not counted yet, so the numbers are at least these.',
    ],
  ])('says how many are counted', (rows, text) => {
    expect(countedText(rows)).toBe(text)
  })

  it.each([
    [flourLine, 'How much is 3 dl?'],
    [line('⅓ kopp ris', { amount: 1 / 3, name: 'ris', unit: 'kopp' }), 'How much is 0.33 kopp?'],
    [line('2 ägg', { amount: 2, name: 'ägg' }), 'How much is 2?'],
    [saltLine, 'How much?'],
  ])('asks for the amount', (from, text) => {
    expect(amountHint(from)).toBe(text)
  })
})
