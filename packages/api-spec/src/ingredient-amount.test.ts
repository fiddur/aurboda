import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { ingredientAmountFor, ingredientMeasure, isIngredientUnit } from './ingredient-amount.ts'

describe('ingredientMeasure', () => {
  for (const [unit, measure, factor] of [
    ['g', 'g', 1],
    ['Gram', 'g', 1],
    ['kg', 'g', 1000],
    ['hg', 'g', 100],
    ['mg', 'g', 0.001],
    ['oz.', 'g', 28.35],
    ['lbs', 'g', 453.6],
    ['dl', 'ml', 100],
    ['litre', 'ml', 1000],
    ['tsk', 'ml', 5],
    ['Matskedar', 'ml', 15],
    ['kryddmått', 'ml', 1],
    ['tbsp', 'ml', 15],
    ['cups', 'ml', 240],
    [undefined, 'st', 1],
    [' ', 'st', 1],
    ['pcs', 'st', 1],
    ['Klyfta', 'klyfta', 1],
    ['kopp', 'kopp', 1],
  ] as const) {
    it(`measures ${unit ?? 'no unit'} in ${measure}`, () => {
      assert.deepEqual(ingredientMeasure(unit), { factor, measure })
    })
  }

  it('knows the words that are units', () => {
    assert.deepEqual(['msk', 'Tbsp.', 'KRYDDMÅTT', 'klyfta', ''].map(isIngredientUnit), [
      true,
      true,
      true,
      false,
      false,
    ])
  })
})

describe('ingredientAmountFor', () => {
  const portion = (label_unit: string, base_equivalent = 1) => ({
    base_equivalent,
    id: `${label_unit}-id`,
    label_unit,
  })
  const flour = { default_unit: 'g', portions: [] }
  const known = { base_amount: 0.6, base_unit: 'g', measure: 'ml' }

  it("converts to the food's base unit when that has the measure", () => {
    assert.deepEqual(ingredientAmountFor({ amount: 1.5, unit: 'kg' }, flour), { quantity: 1500, unit: 'g' })
    assert.deepEqual(ingredientAmountFor({ amount: 2, unit: 'msk' }, { default_unit: 'dl', portions: [] }), {
      quantity: 0.3,
      unit: 'dl',
    })
    assert.deepEqual(ingredientAmountFor({ amount: 2 }, { default_unit: 'st', portions: [] }), {
      quantity: 2,
      unit: 'st',
    })
    assert.deepEqual(
      ingredientAmountFor({ amount: 2, unit: 'klyftor' }, { default_unit: 'Klyftor', portions: [] }),
      { quantity: 2, unit: 'Klyftor' },
    )
  })

  it('counts in a portion with the measure', () => {
    assert.deepEqual(
      ingredientAmountFor({ amount: 2, unit: 'msk' }, { default_unit: 'g', portions: [portion('dl', 60)] }),
      { food_item_portion_id: 'dl-id', portion_count: 0.3 },
    )
    assert.deepEqual(
      ingredientAmountFor(
        { amount: 200, unit: 'g' },
        { default_unit: 'bullar', portions: [portion('g', 0.02)] },
      ),
      { food_item_portion_id: 'g-id', portion_count: 200 },
    )
  })

  it('counts pieces in a piece, else in a portion called what the line names', () => {
    const portions = [portion('Ägg', 58), portion('st', 55)]
    const line = { amount: 3, name: 'ägg' }
    assert.deepEqual(ingredientAmountFor(line, { default_unit: 'g', portions }), {
      food_item_portion_id: 'st-id',
      portion_count: 3,
    })
    assert.deepEqual(ingredientAmountFor(line, { default_unit: 'g', portions: portions.slice(0, 1) }), {
      food_item_portion_id: 'Ägg-id',
      portion_count: 3,
    })
    assert.equal(
      ingredientAmountFor({ ...line, unit: 'dl' }, { default_unit: 'g', portions: portions.slice(0, 1) }),
      undefined,
    )
  })

  it('uses what was said before only for the same measure and base unit', () => {
    const line = { amount: 2, unit: 'dl' }
    assert.deepEqual(ingredientAmountFor(line, flour, known), { quantity: 120, unit: 'g' })
    assert.equal(ingredientAmountFor({ amount: 2 }, flour, known), undefined)
    assert.equal(ingredientAmountFor(line, { ...flour, default_unit: 'portion' }, known), undefined)
  })

  it('uses what was said before rather than a portion of another size', () => {
    const dl = (size: number) => ({ ...flour, portions: [portion('dl', size)] })
    const line = { amount: 2, unit: 'dl' }
    assert.deepEqual(ingredientAmountFor(line, dl(55), known), { quantity: 120, unit: 'g' })
    assert.deepEqual(ingredientAmountFor(line, dl(60), known), {
      food_item_portion_id: 'dl-id',
      portion_count: 2,
    })
  })

  it('uses what a piece was said to be, but converts a weight as it is', () => {
    const clove = { base_amount: 0.1, base_unit: 'st', measure: 'st' }
    assert.deepEqual(ingredientAmountFor({ amount: 3 }, { default_unit: 'st', portions: [] }, clove), {
      quantity: 0.3,
      unit: 'st',
    })
    const drained = { base_amount: 0.6, base_unit: 'g', measure: 'g' }
    assert.deepEqual(ingredientAmountFor({ amount: 400, unit: 'g' }, flour, drained), {
      quantity: 400,
      unit: 'g',
    })
  })

  it('guesses nothing', () => {
    assert.equal(ingredientAmountFor({ amount: 2, unit: 'dl' }, flour), undefined)
    assert.equal(ingredientAmountFor({ name: 'salt' }, flour), undefined)
    assert.equal(ingredientAmountFor({ amount: 0, unit: 'g' }, flour), undefined)
    assert.equal(ingredientAmountFor({ amount: 2 }, { portions: [] }), undefined)
    assert.equal(ingredientAmountFor({ amount: 2 }, { portions: [portion('st', 0)] }), undefined)
  })

  it('rounds to four decimals', () => {
    assert.deepEqual(ingredientAmountFor({ amount: 1 / 3, unit: 'g' }, flour), {
      quantity: 0.3333,
      unit: 'g',
    })
  })
})
