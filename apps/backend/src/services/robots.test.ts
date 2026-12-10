import { describe, expect, test } from 'vitest'

import { AI_CRAWLERS, buildRobotsTxt, INFO_PAGES, infoPagesIndexable, isInfoPageName } from './robots.ts'

describe('infoPagesIndexable', () => {
  test('without the env, only aurboda.net is indexable', () => {
    expect(infoPagesIndexable(undefined, 'https://aurboda.net')).toEqual({ indexable: true })
    expect(infoPagesIndexable(undefined, 'https://aurboda.net/')).toEqual({ indexable: true })
    for (const host of ['https://www.aurboda.net', 'http://localhost:5173', 'https://health.example.com']) {
      expect(infoPagesIndexable(undefined, host)).toEqual({ indexable: false })
    }
  })

  test('an empty env counts as unset', () => {
    expect(infoPagesIndexable('  ', 'https://aurboda.net')).toEqual({ indexable: true })
  })

  test('the env overrides the host both ways', () => {
    for (const value of ['true', '1', 'yes', 'ON']) {
      expect(infoPagesIndexable(value, 'https://health.example.com')).toEqual({ indexable: true })
    }
    for (const value of ['false', '0', 'no', 'Off']) {
      expect(infoPagesIndexable(value, 'https://aurboda.net')).toEqual({ indexable: false })
    }
  })

  test('an unrecognised value is not indexable and warns', () => {
    const result = infoPagesIndexable('maybe', 'https://aurboda.net')
    expect(result.indexable).toBe(false)
    expect(result.warning).toContain('INDEX_INFO_PAGES=maybe')
  })
})

describe('INFO_PAGES', () => {
  test('names the four pages by their web path', () => {
    expect(Object.values(INFO_PAGES).map((page) => page.path)).toEqual([
      '/changelog',
      '/help',
      '/privacy',
      '/terms',
    ])
    expect(isInfoPageName('help')).toBe(true)
    expect(isInfoPageName('toString')).toBe(false)
    expect(isInfoPageName('settings')).toBe(false)
  })
})

const groups = (text: string): string[][] =>
  text
    .trim()
    .split('\n\n')
    .map((group) => group.split('\n'))

describe('buildRobotsTxt', () => {
  const infoPageAllows = [
    'Allow: /$',
    'Allow: /blog$',
    'Allow: /changelog$',
    'Allow: /help$',
    'Allow: /privacy$',
    'Allow: /terms$',
  ]

  test.each([true, false])('ends each group with Disallow: / (indexable %s)', (indexable) => {
    const [ai, everyone] = groups(buildRobotsTxt({ infoPagesIndexable: indexable }))
    expect(ai?.at(-1)).toBe('Disallow: /')
    expect(everyone?.at(-1)).toBe('Disallow: /')
  })

  test('gives the AI crawlers their own group', () => {
    const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: true }))
    expect(ai?.filter((line) => line.startsWith('User-agent: '))).toEqual(
      AI_CRAWLERS.map((agent) => `User-agent: ${agent}`),
    )
  })

  test('the AI group has the information pages only when they are indexable', () => {
    const [indexable] = groups(buildRobotsTxt({ infoPagesIndexable: true }))
    expect(indexable).toEqual(expect.arrayContaining([...infoPageAllows, 'Allow: /assets/']))
    const [closed] = groups(buildRobotsTxt({ infoPagesIndexable: false }))
    expect(closed?.filter((line) => line.startsWith('Allow'))).toEqual([])
  })

  test('the AI group never reaches /u/ or /api/', () => {
    for (const indexable of [true, false]) {
      const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: indexable }))
      expect(ai?.some((line) => line.includes('/u/') || line.includes('/api/'))).toBe(false)
    }
  })

  test('the * group is the same either way and lets crawlers fetch the public pages', () => {
    const [, open] = groups(buildRobotsTxt({ infoPagesIndexable: true }))
    const [, closed] = groups(buildRobotsTxt({ infoPagesIndexable: false }))
    expect(open).toEqual(closed)
    expect(open?.[0]).toBe('User-agent: *')
    expect(open).toEqual(
      expect.arrayContaining([
        ...infoPageAllows,
        'Allow: /login$',
        'Allow: /signup$',
        'Allow: /u/',
        'Allow: /tags/',
        'Allow: /api/',
        'Allow: /users/',
        'Allow: /favicon',
        'Disallow: /api/welcome-page',
        'Disallow: /api/info-pages/',
      ]),
    )
  })

  test('names no logged-in page', () => {
    for (const indexable of [true, false]) {
      const text = buildRobotsTxt({ infoPagesIndexable: indexable })
      for (const path of ['/feed', '/timeline', '/settings', '/journal', '/admin', '/data']) {
        expect(text).not.toContain(`: ${path}`)
      }
    }
  })

  test('has no sitemap yet', () => {
    expect(buildRobotsTxt({ infoPagesIndexable: true })).not.toContain('Sitemap')
  })
})
