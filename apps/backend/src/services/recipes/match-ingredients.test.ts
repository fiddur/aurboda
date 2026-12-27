import { describe, expect, test, vi } from 'vitest'

import type { FoodItemPortionRow } from '../../db/food-item-portions.ts'
import type { IngredientFoodMatchRow } from '../../db/ingredient-food-matches.ts'
import type { MergedFoodItem } from '../food-items.ts'

import { parseIngredientLine } from './ingredient-rows.ts'
import { matchIngredients, type MatchIngredientsDeps } from './match-ingredients.ts'

const food = (id: string, overrides: Partial<MergedFoodItem> = {}): MergedFoodItem =>
  ({
    calories: 350,
    default_quantity: 100,
    default_unit: 'g',
    id,
    iron: 1,
    name: id,
    protein: 10,
    source: 'manual',
    ...overrides,
  }) as MergedFoodItem

const portion = (food_item_id: string, label_unit: string, base_equivalent: number): FoodItemPortionRow => ({
  base_equivalent,
  created_at: new Date(0),
  food_item_id,
  id: `${food_item_id}-${label_unit}`,
  label_unit,
  sort_order: 0,
  updated_at: new Date(0),
})

const depsWith = ({
  known = [],
  matches = [],
  minimums = {},
  portions = [],
  results = {},
}: {
  known?: MergedFoodItem[]
  matches?: IngredientFoodMatchRow[]
  minimums?: Record<string, string[]>
  portions?: FoodItemPortionRow[]
  results?: Record<string, MergedFoodItem[]>
} = {}) => ({
  getById: vi.fn<MatchIngredientsDeps['getById']>(async (_, id) => known.find((f) => f.id === id) ?? null),
  minimumFieldsOf: vi.fn<MatchIngredientsDeps['minimumFieldsOf']>(
    async () => new Map(Object.entries(minimums)),
  ),
  portionsOf: vi.fn<MatchIngredientsDeps['portionsOf']>(async () =>
    Map.groupBy(portions, (p) => p.food_item_id),
  ),
  rememberedMatches: vi.fn<MatchIngredientsDeps['rememberedMatches']>(
    async () => new Map(matches.map((match) => [match.name_key, match])),
  ),
  search: vi.fn<MatchIngredientsDeps['search']>(async (_, words) => results[words] ?? []),
})

const match = (lines: string[], deps: MatchIngredientsDeps, recipeFoodId?: string) =>
  matchIngredients('tester', lines.map(parseIngredientLine), recipeFoodId, deps)

const idsOf = (lines: Awaited<ReturnType<typeof match>>) =>
  lines.map(({ candidates }) => candidates.map(({ food_item_id }) => food_item_id))

describe('matchIngredients', () => {
  test('answers a line with the main nutrients of the foods found and the amount in their unit', async () => {
    const deps = depsWith({
      minimums: { bag: ['iron', 'protein', 'calories'], flour: ['iron'] },
      portions: [portion('flour', 'dl', 60)],
      results: {
        vetemjöl: [
          food('flour', { icon: '🌾', name: 'Vetemjöl' }),
          food('bag', { default_unit: 'påse', name: 'Vetemjöl special' }),
        ],
      },
    })
    expect(await match(['3 dl vetemjöl'], deps)).toEqual([
      {
        adds_nothing: false,
        amount: 3,
        candidates: [
          {
            default_quantity: 100,
            default_unit: 'g',
            food_item_id: 'flour',
            icon: '🌾',
            name: 'Vetemjöl',
            nutrients: { calories: 350, protein: 10 },
            portions: [{ base_equivalent: 60, id: 'flour-dl', label_unit: 'dl' }],
            remembered: false,
            source: 'manual',
            suggested: { food_item_portion_id: 'flour-dl', portion_count: 3 },
          },
          {
            default_quantity: 100,
            default_unit: 'påse',
            food_item_id: 'bag',
            minimum_fields: ['calories', 'protein'],
            name: 'Vetemjöl special',
            nutrients: { calories: 350, protein: 10 },
            portions: [],
            remembered: false,
            source: 'manual',
          },
        ],
        line: '3 dl vetemjöl',
        name: 'vetemjöl',
        unit: 'dl',
      },
    ])
    expect(deps.minimumFieldsOf).toHaveBeenCalledTimes(1)
  })

  test('puts the remembered food first, once, with the amount it was then', async () => {
    const deps = depsWith({
      known: [food('rye')],
      matches: [
        { base_amount: 0.6, base_unit: 'g', food_item_id: 'rye', measure: 'ml', name_key: 'vetemjol' },
        { food_item_id: 'gone', name_key: 'salt' },
      ],
      results: { salt: [food('salt')], vetemjöl: [food('flour', { name: 'Vetemjöl' }), food('rye')] },
    })
    const lines = await match(['2 dl vetemjöl', 'salt'], deps)
    expect(deps.rememberedMatches).toHaveBeenCalledWith('tester', ['vetemjol', 'salt'])
    expect(idsOf(lines)).toEqual([['rye', 'flour'], ['salt']])
    expect(lines[0].candidates).toMatchObject([
      { remembered: true, suggested: { quantity: 120, unit: 'g' } },
      { remembered: false, suggested: undefined },
    ])
    expect(lines[1].candidates).toMatchObject([{ remembered: false }])
  })

  test('leaves out foods that cannot be counted and the food the recipe is', async () => {
    const uncounted = [
      food('no-energy', { calories: undefined, name: 'Mjöl' }),
      food('no-base', { default_quantity: undefined, name: 'Mjöl' }),
    ]
    const deps = depsWith({
      known: [...uncounted, food('self')],
      matches: [
        { food_item_id: 'no-energy', name_key: 'mjol' },
        { food_item_id: 'self', name_key: 'bullar' },
      ],
      results: {
        bullar: [food('self', { name: 'Bullar' }), food('buns', { name: 'Bullar' })],
        mjöl: [...uncounted, food('flour', { name: 'Mjöl' })],
      },
    })
    expect(idsOf(await match(['mjöl', '2 bullar'], deps, 'self'))).toEqual([['flour'], ['buns']])
  })

  test('looks for the last word when the whole name finds nothing, unless it is short', async () => {
    const deps = depsWith({
      results: { lök: [food('onion', { name: 'Lök gul' })], te: [food('tea', { name: 'Te' })] },
    })
    expect(idsOf(await match(['1 finhackad lök', '1 gott te', 'ost'], deps))).toEqual([['onion'], [], []])
    expect(deps.search.mock.calls.map(([, words]) => words).toSorted()).toEqual([
      'finhackad lök',
      'gott te',
      'lök',
      'ost',
    ])
  })

  test('looks for the last word when the name finds only something else', async () => {
    const pastry = food('pastry', { name: 'Pytt i panna' })
    const deps = depsWith({
      results: {
        jäst: [food('pudding', { name: 'Gästabud' }), food('yeast', { name: 'Jäst färsk' })],
        'pkt jäst': [pastry],
        svartpeppar: [food('salsify', { name: 'Svartrot' })],
      },
    })
    expect(idsOf(await match(['1 pkt jäst', '1 krm svartpeppar'], deps))).toEqual([['yeast'], []])
  })

  test('has the remembered food first whatever it is called', async () => {
    const deps = depsWith({
      known: [food('soup', { name: 'Linssoppa' })],
      matches: [{ food_item_id: 'soup', name_key: 'roda linser' }],
      results: { 'röda linser': [food('lentils', { name: 'Linser torkade' })] },
    })
    expect(idsOf(await match(['3 dl röda linser'], deps))).toEqual([['soup', 'lentils']])
  })

  test('answers five at the most, and searches the same name once and water never', async () => {
    const many = Array.from({ length: 8 }, (_, i) => food(`f${i}`, { name: `Smör ${i}` }))
    const deps = depsWith({ results: { smör: many } })
    const lines = await match(['50 g smör', '2 dl kallt vatten', '1 msk Smör'], deps)
    expect(lines.map(({ adds_nothing, candidates }) => [adds_nothing, candidates.length])).toEqual([
      [false, 5],
      [true, 0],
      [false, 5],
    ])
    expect(deps.search).toHaveBeenCalledTimes(1)
    expect(lines[2].candidates[0].suggested).toBeUndefined()
  })

  test('answers every line and searches the first sixty', async () => {
    const names = Array.from({ length: 70 }, (_, i) => `sak${String.fromCodePoint(97 + (i % 26))}${i}`)
    const deps = depsWith({ results: Object.fromEntries(names.map((name) => [name, [food(name)]])) })
    const lines = await match([...names, names[0]], deps)
    expect(lines).toHaveLength(71)
    expect(lines.filter(({ candidates }) => candidates.length > 0)).toHaveLength(60)
    expect(deps.search).toHaveBeenCalledTimes(60)
  })
})
