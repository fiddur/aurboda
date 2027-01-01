import { describe, expect, it } from 'vitest'

import { sameData } from './sameData'

describe('sameData', () => {
  it.each<[unknown, unknown, boolean]>([
    [{ a: [1, { b: null }], c: 'x' }, { c: 'x', a: [1, { b: null }] }, true],
    [{ a: 1, b: undefined }, { a: 1 }, true],
    [{ at: new Date(5) }, { at: new Date(5) }, true],
    [{ at: new Date(5) }, { at: new Date(6) }, false],
    [[1, 2], [1], false],
    [[], {}, false],
    [{ a: null }, { a: {} }, false],
    [new Map([[1, 2]]), new Map([[1, 2]]), false],
    [undefined, undefined, true],
  ])('%j and %j: %s', (a, b, expected) => {
    expect(sameData(a, b)).toBe(expected)
  })
})
