import { describe, expect, test } from 'vitest'

import { ffmiSourceOptions, isFfmiMetric, withSourceUsed } from './ffmiSourceOptions'

describe('isFfmiMetric', () => {
  test('is true only for the two fat-free mass index metrics', () => {
    expect(isFfmiMetric('ffmi')).toBe(true)
    expect(isFfmiMetric('ffmi_normalized')).toBe(true)
    expect(isFfmiMetric('body_fat')).toBe(false)
  })
})

describe('ffmiSourceOptions', () => {
  test('unions the observed and ignored sources, sorted, each checked unless ignored', () => {
    expect(ffmiSourceOptions(['withings', 'lab_report', 'withings'], ['old_scale', 'withings'])).toEqual([
      { source: 'lab_report', used: true },
      { source: 'old_scale', used: false },
      { source: 'withings', used: false },
    ])
  })

  test('is empty without sources', () => {
    expect(ffmiSourceOptions([], [])).toEqual([])
  })
})

describe('withSourceUsed', () => {
  test('unchecking adds the source once, checking removes it', () => {
    expect(withSourceUsed(['a'], 'b', false)).toEqual(['a', 'b'])
    expect(withSourceUsed(['a', 'b'], 'b', false)).toEqual(['a', 'b'])
    expect(withSourceUsed(['a', 'b'], 'a', true)).toEqual(['b'])
    expect(withSourceUsed([], 'a', true)).toEqual([])
  })
})
