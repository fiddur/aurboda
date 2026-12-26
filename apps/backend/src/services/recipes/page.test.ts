import { describe, expect, test } from 'vitest'

import { findJsonAlternates } from './page.ts'

const PAGE = 'https://byggvir.example/r/moon-buns?key=k'

describe('findJsonAlternates', () => {
  test('resolves the address against the page, keeping its query', () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" href="/feed">
      <link rel="Alternate" type="application/json; charset=utf-8" href="moon-buns.json?key=k"></head>`
    expect(findJsonAlternates(html, PAGE)).toEqual(['https://byggvir.example/r/moon-buns.json?key=k'])
  })

  test('none when the page has none, or one that is no address', () => {
    expect(findJsonAlternates('<link rel="stylesheet" type="application/json" href="/a">', PAGE)).toEqual([])
    expect(
      findJsonAlternates('<link rel="alternate" type="application/json" href="https://">', PAGE),
    ).toEqual([])
  })

  test('the first three, each once, in page order', () => {
    const link = (href: string) => `<link rel="alternate" type="application/json" href="${href}">`
    const html = ['/wp-json/1', '/wp-json/1', '/a.json', '/b.json', '/c.json'].map(link).join('')
    expect(findJsonAlternates(html, PAGE)).toEqual([
      'https://byggvir.example/wp-json/1',
      'https://byggvir.example/a.json',
      'https://byggvir.example/b.json',
    ])
  })
})
