import { describe, expect, test } from 'vitest'

import { tabHref } from './tab-href'

describe('tabHref', () => {
  test('keeps the embed param and drops the rest', () => {
    expect(tabHref('/changelog', { embed: '1', other: 'x' })).toBe('/changelog?embed=1')
    expect(tabHref('/blog', { other: 'x' })).toBe('/blog')
    expect(tabHref('/help', {})).toBe('/help')
  })
})
