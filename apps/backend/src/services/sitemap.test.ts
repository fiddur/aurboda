import { describe, expect, test } from 'vitest'

import { buildSitemapXml, SITEMAP_URL_LIMIT } from './sitemap.ts'

const urls = (xml: string): string[] =>
  [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1] ?? '')

describe('buildSitemapXml', () => {
  test('lists absolute URLs on the web host with their lastmod where known', () => {
    const xml = buildSitemapXml('https://aurboda.net/', [
      { path: '/' },
      { lastmod: '2026-11-05T08:00:00.000Z', path: '/u/alice/board' },
    ])
    expect(xml).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        '  <url><loc>https://aurboda.net/</loc></url>',
        '  <url><loc>https://aurboda.net/u/alice/board</loc><lastmod>2026-11-05T08:00:00.000Z</lastmod></url>',
        '</urlset>',
        '',
      ].join('\n'),
    )
  })

  test('escapes an ampersand in a path', () => {
    expect(buildSitemapXml('https://aurboda.net', [{ path: "/u/alice/a&b'c" }])).toContain(
      '<loc>https://aurboda.net/u/alice/a&amp;b&apos;c</loc>',
    )
  })

  test('keeps the given order and stops at the limit', () => {
    const pages = Array.from({ length: SITEMAP_URL_LIMIT + 2 }, (_, i) => ({ path: `/u/alice/p${i}` }))
    const listed = urls(buildSitemapXml('https://aurboda.net', pages))
    expect(listed).toHaveLength(SITEMAP_URL_LIMIT)
    expect(listed[0]).toBe('https://aurboda.net/u/alice/p0')
    expect(listed.at(-1)).toBe(`https://aurboda.net/u/alice/p${SITEMAP_URL_LIMIT - 1}`)
  })

  test('an empty list is an empty urlset', () => {
    const xml = buildSitemapXml('https://aurboda.net', [])
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>')
    expect(urls(xml)).toEqual([])
  })
})
