import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { parseByggvirRecipe } from './byggvir.ts'

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', `byggvir-${name}.json`), 'utf-8'))

const PAGE = 'https://byggvir.example/r/moon-buns'

describe('parseByggvirRecipe', () => {
  test('reads a complete recipe, naming the single nutrients that are minimums', () => {
    expect(parseByggvirRecipe(fixture('complete'), PAGE)).toEqual({
      format: 'byggvir',
      host: 'byggvir.example',
      ingredient_rows: [
        { amount: 1, name: 'x', text: '500 g flour', unit: 'g' },
        { amount: 1, name: 'x', text: '2 dl milk', unit: 'g' },
      ],
      ingredients: ['500 g flour', '2 dl milk'],
      minimum_fields: ['iodine'],
      missing_ingredients: [],
      nutrition_state: 'full',
      per_100_g: { alcohol: 0, calories: 400, carbs: 50, fat: 20, iodine: 4, salt: 0.5, vitamin_a: 120 },
      per_portion: { alcohol: 0, calories: 200, carbs: 25, fat: 10, iodine: 2, salt: 0.25, vitamin_a: 60 },
      portion_weight_g: 50,
      servings: 20,
      servings_text: 'bullar',
      site_recipe_id: 'abc123',
      source_updated_at: '2026-12-20T10:00:00.500Z',
      title: 'Moon buns',
      total_weight_g: 1000,
      url: PAGE,
      weight_basis: 'ingredients',
    })
  })

  test('leaves a nutrient the site has no figure for undefined, and derives none from another', () => {
    const recipe = parseByggvirRecipe(fixture('complete'), PAGE)
    expect(recipe?.per_portion?.sodium).toBeUndefined()
    expect(recipe?.per_portion?.protein).toBeUndefined()
  })

  test('at_least makes every value a minimum', () => {
    const recipe = parseByggvirRecipe(fixture('at-least'), 'https://byggvir.example/r/star-stew')
    expect(recipe).toMatchObject({
      missing_ingredients: [{ name: 'stardust', reason: 'no_values', share: 0.05 }],
      nutrition_state: 'at_least',
      weight_basis: 'finished',
    })
    expect(recipe?.minimum_fields.toSorted()).toEqual(Object.keys(recipe?.per_portion ?? {}).toSorted())
    expect(recipe?.servings_text).toBeUndefined()
  })

  test('does not use the numbers of an incomplete recipe', () => {
    const recipe = parseByggvirRecipe(fixture('incomplete'), 'https://byggvir.example/r/fog-soup')
    expect(recipe).toMatchObject({
      ingredients: ['1 pinch fog'],
      minimum_fields: [],
      missing_ingredients: [{ name: 'fog', reason: 'no_weight' }],
      nutrition_state: 'none',
      servings: 4,
    })
    expect(recipe?.per_portion).toBeUndefined()
    expect(recipe?.per_100_g).toBeUndefined()
    expect(recipe?.portion_weight_g).toBeUndefined()
    expect(recipe?.missing_ingredients[0]?.share).toBeUndefined()
  })

  test('reads a recipe without nutrition', () => {
    expect(parseByggvirRecipe(fixture('no-nutrition'), PAGE)).toMatchObject({
      nutrition_state: 'none',
      title: 'Air pie',
    })
  })

  test('takes the amount and the food as given, and reads from the text what is left out', () => {
    const rows = (ingredients: unknown[]) =>
      parseByggvirRecipe({ ...fixture('complete'), ingredients }, PAGE)?.ingredient_rows
    expect(
      rows([
        { amount: 0.75, food: 'socker', text: 'knappt 1 dl strösocker, siktat', unit: 'dl' },
        { amount: 2, food: 'ägg', text: '2 stora ägg', unit: null },
        { amount: null, food: 'salt', text: '1 krm salt', unit: null },
        { text: '2 dl mjölk' },
        { amount: 1, food: 'jäst', text: ' ', unit: 'g' },
        'smör',
        { amount: 1, food: 'kokosmjölk', text: '1 burk kokosmjölk (400 ml)', unit: 'burk' },
        { amount: 2, food: 'tomater', text: '2 burkar tomater (400 g)', unit: 'burk' },
      ]),
    ).toEqual([
      { amount: 0.75, name: 'socker', text: 'knappt 1 dl strösocker, siktat', unit: 'dl' },
      { amount: 2, name: 'ägg', text: '2 stora ägg' },
      { amount: 1, name: 'salt', text: '1 krm salt', unit: 'krm' },
      { amount: 2, name: 'mjölk', text: '2 dl mjölk', unit: 'dl' },
      { amount: 400, name: 'kokosmjölk', text: '1 burk kokosmjölk (400 ml)', unit: 'ml' },
      { amount: 2, name: 'tomater', text: '2 burkar tomater (400 g)', unit: 'burk' },
    ])
  })

  test('has only per 100 g when the recipe does not say how many it makes', () => {
    const recipe = parseByggvirRecipe(fixture('no-portions'), PAGE)
    expect(recipe).toMatchObject({ nutrition_state: 'full', total_weight_g: 1000 })
    expect(recipe?.per_100_g?.calories).toBe(400)
    expect(recipe?.per_portion).toBeUndefined()
    expect(recipe?.servings).toBeUndefined()
  })

  test('takes the page address from the JSON, unless the given one has a key or another host', () => {
    const urlFor = (given: string) => parseByggvirRecipe(fixture('complete'), given)?.url
    expect(urlFor('https://byggvir.example/r/moon-buns.json')).toBe(PAGE)
    expect(urlFor('https://byggvir.example/r/moon-buns?key=s3cret')).toBe(`${PAGE}?key=s3cret`)
    expect(urlFor('https://mirror.example/r/moon-buns')).toBe('https://mirror.example/r/moon-buns')
  })

  test('is null for another format, another version and a recipe without a title', () => {
    expect(parseByggvirRecipe({ ...fixture('complete'), format: 'oembed' }, PAGE)).toBeNull()
    expect(parseByggvirRecipe({ ...fixture('complete'), format_version: 2 }, PAGE)).toBeNull()
    expect(parseByggvirRecipe({ ...fixture('complete'), title: ' ' }, PAGE)).toBeNull()
    expect(parseByggvirRecipe([1], PAGE)).toBeNull()
    expect(parseByggvirRecipe(undefined, PAGE)).toBeNull()
  })

  test('survives fields of the wrong type', () => {
    const nutrition = { at_least: 'fat', missing: {}, per_100_g: { fat: 'much' }, state: 'constructor' }
    expect(
      parseByggvirRecipe(
        { ...fixture('complete'), id: 5, ingredients: 'none', nutrition, servings: -1, updated_at: 'later' },
        PAGE,
      ),
    ).toMatchObject({ ingredients: [], nutrition_state: 'none', title: 'Moon buns' })
  })
})
