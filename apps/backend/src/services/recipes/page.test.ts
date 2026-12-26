import { describe, expect, test } from 'vitest'

import { findJsonAlternate } from './page.ts'

const PAGE = 'https://byggvir.example/r/moon-buns?key=k'

describe('findJsonAlternate', () => {
  test('resolves the address against the page, keeping its query', () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" href="/feed">
      <link rel="Alternate" type="application/json; charset=utf-8" href="moon-buns.json?key=k"></head>`
    expect(findJsonAlternate(html, PAGE)).toBe('https://byggvir.example/r/moon-buns.json?key=k')
  })

  test('null when the page has none, or one that is no address', () => {
    expect(findJsonAlternate('<link rel="stylesheet" type="application/json" href="/a">', PAGE)).toBeNull()
    expect(
      findJsonAlternate('<link rel="alternate" type="application/json" href="https://">', PAGE),
    ).toBeNull()
  })
})
