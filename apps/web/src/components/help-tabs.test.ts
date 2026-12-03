import { describe, expect, test } from 'vitest'

import { helpTabHref, helpTabs } from './help-tabs'

describe('helpTabs', () => {
  test('lists Help and What’s new, and Blog only while the official feed is on', () => {
    expect(helpTabs(false).map((tab) => tab.path)).toEqual(['/help', '/changelog'])
    expect(helpTabs(true)).toEqual([
      { label: 'Help', path: '/help' },
      { label: "What's new", path: '/changelog' },
      { label: 'Blog', path: '/blog' },
    ])
  })
})

describe('helpTabHref', () => {
  test('keeps the embed param and drops the rest', () => {
    expect(helpTabHref('/changelog', { embed: '1', other: 'x' })).toBe('/changelog?embed=1')
    expect(helpTabHref('/blog', { other: 'x' })).toBe('/blog')
    expect(helpTabHref('/help', {})).toBe('/help')
  })
})
