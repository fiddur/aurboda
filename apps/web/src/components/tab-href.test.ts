import { describe, expect, test } from 'vitest'

import { tabHref } from './tab-href'

describe('tabHref', () => {
  test('keeps the embed param and drops the rest', () => {
    expect(tabHref('/changelog', { embed: '1', other: 'x' })).toBe('/changelog?embed=1')
    expect(tabHref('/blog', { other: 'x' })).toBe('/blog')
    expect(tabHref('/data?date=2026-12-01', { embed: '1' })).toBe('/data?date=2026-12-01&embed=1')
    expect(tabHref('/timeline#from=a', { embed: '1' })).toBe('/timeline?embed=1#from=a')
    expect(tabHref('/help', {})).toBe('/help')
  })
})
