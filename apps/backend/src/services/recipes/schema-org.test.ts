import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { parseNutritionValue, parseRecipeYield } from './schema-org-values.ts'
import { parseSchemaOrgRecipe } from './schema-org.ts'

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '__fixtures__', `schema-org-${name}.html`), 'utf-8')

const PAGE = 'https://recipes.example/lemon'

const ldPage = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`

describe('parseSchemaOrgRecipe', () => {
  test('reads a recipe with nutrition past a broken block, leaving out what does not parse', () => {
    const recipe = parseSchemaOrgRecipe(fixture('nutrition'), PAGE)
    expect(recipe).toEqual({
      format: 'schema_org',
      host: 'recipes.example',
      image_url: 'https://recipes.example/img/cloud.jpg',
      ingredient_rows: [
        { amount: 2, name: 'lemons', text: '2 lemons' },
        { amount: 100, name: 'sugar', text: '100 g sugar', unit: 'g' },
      ],
      ingredients: ['2 lemons', '100 g sugar'],
      minimum_fields: [],
      missing_ingredients: [],
      nutrition_state: 'main_only',
      per_portion: { calories: 240, carbs: 30, cholesterol: 15, fat: 12, protein: 0.5, sodium: 300 },
      servings: 4,
      servings_text: 'servings',
      source_updated_at: '2026-11-01T00:00:00.000Z',
      title: 'Lemon cloud',
      url: PAGE,
    })
    expect(recipe?.per_portion?.saturated_fat).toBeUndefined()
    expect(recipe?.per_portion?.fiber).toBeUndefined()
  })

  test('reads a recipe without nutrition', () => {
    const recipe = parseSchemaOrgRecipe(fixture('no-nutrition'), PAGE)
    expect(recipe).toMatchObject({
      image_url: 'https://img.example/toast.jpg',
      nutrition_state: 'none',
      servings: 2,
    })
    expect(recipe?.per_portion).toBeUndefined()
  })

  test('finds the recipe in an @graph, and converts kJ', () => {
    const recipe = parseSchemaOrgRecipe(fixture('graph'), PAGE)
    expect(recipe).toMatchObject({
      ingredients: ['potatoes'],
      servings: 30,
      servings_text: 'st',
      title: 'Graph gratin',
    })
    expect(recipe?.per_portion?.calories).toBeCloseTo(239.006, 3)
  })

  test('takes a @type list inside an array, and no portions from a yield by weight', () => {
    const recipe = parseSchemaOrgRecipe(fixture('type-list'), PAGE)
    expect(recipe).toMatchObject({ per_portion: { calories: 1200 }, title: 'Listed loaf' })
    expect(recipe?.per_portion?.fat).toBeUndefined()
    expect(recipe?.servings).toBeUndefined()
  })

  test('null without a named recipe, and for nesting without end', () => {
    expect(parseSchemaOrgRecipe('<p>Hello</p>', PAGE)).toBeNull()
    expect(parseSchemaOrgRecipe(ldPage({ '@type': 'Recipe' }), PAGE)).toBeNull()
    const deep = `${'['.repeat(50_000)}${']'.repeat(50_000)}`
    expect(parseSchemaOrgRecipe(`<script type="application/ld+json">${deep}</script>`, PAGE)).toBeNull()
  })

  test('caps the title and drops control characters, keeping markup as text', () => {
    const title = parseSchemaOrgRecipe(ldPage({ '@type': 'Recipe', name: 'a\u0000b &amp; c' }), PAGE)?.title
    expect(title).toBe('a b &amp; c')
    const long = parseSchemaOrgRecipe(ldPage({ '@type': 'Recipe', name: 'x'.repeat(400) }), PAGE)
    expect(long?.title).toHaveLength(255)
  })
})

describe('parseNutritionValue', () => {
  test.each([
    ['240 calories', 240],
    ['240', 240],
    [240, 240],
    ['about 240 kcal', 240],
    ['1,200 kcal', 1200],
    ['1 200 kcal', 1200],
    ['1,200.5 kcal', 1200.5],
    ['1004.16 kJ (240 kcal)', 240],
    ['240 g', undefined],
    ['240 per serving', undefined],
    ['', undefined],
    [null, undefined],
    [-1, undefined],
  ])('calories %j is %j', (value, expected) => {
    const parsed = parseNutritionValue(value, 'calories')
    if (expected === undefined) expect(parsed).toBeUndefined()
    else expect(parsed).toBeCloseTo(expected, 6)
  })

  test.each([
    ['0,5 g', 0.5],
    ['0,500 g', 0.5],
    ['12g', 12],
    ['500 mg', 0.5],
    ['0 g', 0],
    ['<1 g', undefined],
    ['-3 g', undefined],
  ])('protein %j is %j', (value, expected) => {
    expect(parseNutritionValue(value, 'protein')).toBe(expected)
  })

  test('sodium is in mg', () => {
    expect(parseNutritionValue('300 mg', 'sodium')).toBe(300)
    expect(parseNutritionValue('300', 'sodium')).toBe(300)
    expect(parseNutritionValue('0.3 g', 'sodium')).toBeCloseTo(300, 6)
    expect(parseNutritionValue('500 \u00B5g', 'sodium')).toBeCloseTo(0.5, 6)
  })
})

describe('parseRecipeYield', () => {
  test.each([
    [4, { servings: 4 }],
    ['4', { servings: 4 }],
    ['4 servings', { servings: 4, servings_text: 'servings' }],
    ['4-6 portioner', { servings: 4, servings_text: 'portioner' }],
    ['Serves 4', { servings: 4 }],
    [['4', '4 buns'], { servings: 4, servings_text: 'buns' }],
    ['500 g', {}],
    ['0', {}],
    ['a few', {}],
    [undefined, {}],
  ])('%j', (value, expected) => {
    expect(parseRecipeYield(value)).toEqual(expected)
  })
})
