import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { foldedIncludes, foldedStartsWith, searchFold } from './search-fold.ts'

describe('searchFold', () => {
  it('drops accents and case', () => {
    assert.equal(searchFold('Thérèse'), 'therese')
    assert.equal(searchFold('ÅSA Öberg'), 'asa oberg')
    assert.equal(searchFold('François Müller'), 'francois muller')
  })

  it('folds letters that do not decompose', () => {
    assert.equal(searchFold('Bjørn Ærø'), 'bjorn aero')
    assert.equal(searchFold('Łukasz Strauß'), 'lukasz strauss')
  })

  it('folds what was typed the same way, so an accented query still matches', () => {
    assert.equal(foldedStartsWith('Thérèse', searchFold('The')), true)
    assert.equal(foldedStartsWith('Therese', searchFold('Thé')), true)
    assert.equal(foldedIncludes('Anna-Thérèse', searchFold('therese')), true)
    assert.equal(foldedIncludes(null, 'a'), false)
  })
})
