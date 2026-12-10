import { describe, expect, test } from 'vitest'

import {
  AI_CRAWLERS,
  AI_USER_PAGE_LIMIT,
  buildRobotsTxt,
  INFO_PAGES,
  infoPagesIndexable,
  isInfoPageName,
} from './robots.ts'

const webHost = 'https://aurboda.net'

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

/** The AI crawler group, the `*` group and the sitemap line, whatever their order in the file. */
const groups = (text: string): string[][] => {
  const [everyone = [], sitemap = [], ai = []] = text
    .trim()
    .split('\n\n')
    .map((group) => group.split('\n'))
  return [ai, everyone, sitemap]
}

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
    const [ai, everyone] = groups(buildRobotsTxt({ infoPagesIndexable: indexable, webHost }))
    expect(ai?.at(-1)).toBe('Disallow: /')
    expect(everyone?.at(-1)).toBe('Disallow: /')
  })

  test('gives the AI crawlers their own group', () => {
    const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: true, webHost }))
    expect(ai?.filter((line) => line.startsWith('User-agent: '))).toEqual(
      AI_CRAWLERS.map((agent) => `User-agent: ${agent}`),
    )
  })

  test('the AI group has the information pages only when they are indexable', () => {
    const [indexable] = groups(buildRobotsTxt({ infoPagesIndexable: true, webHost }))
    expect(indexable).toEqual(expect.arrayContaining([...infoPageAllows, 'Allow: /assets/']))
    const [closed] = groups(buildRobotsTxt({ infoPagesIndexable: false, webHost }))
    expect(closed?.filter((line) => line.startsWith('Allow'))).toEqual(['Allow: /sitemap.xml'])
  })

  test('without opened user pages, the AI group never reaches /u/ or /api/', () => {
    for (const indexable of [true, false]) {
      const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: indexable, webHost }))
      expect(ai?.some((line) => line.includes('/u/') || line.includes('/api/'))).toBe(false)
    }
  })

  test('the * group is the same either way and lets crawlers fetch the public pages', () => {
    const [, open] = groups(buildRobotsTxt({ infoPagesIndexable: true, webHost }))
    const [, closed] = groups(buildRobotsTxt({ infoPagesIndexable: false, webHost }))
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
      const text = buildRobotsTxt({ infoPagesIndexable: indexable, userPages: ['/u/bob'], webHost })
      for (const path of ['/feed', '/timeline', '/settings', '/journal', '/admin', '/data']) {
        expect(text).not.toContain(`: ${path}`)
      }
    }
  })

  test('both groups may fetch the sitemap, and the file names it', () => {
    const text = buildRobotsTxt({ infoPagesIndexable: false, webHost: 'https://health.example.com/' })
    const [ai, everyone, sitemap] = groups(text)
    expect(ai).toContain('Allow: /sitemap.xml')
    expect(everyone).toContain('Allow: /sitemap.xml')
    expect(sitemap).toEqual(['Sitemap: https://health.example.com/sitemap.xml'])
  })

  test('the AI crawler group, the one that grows, comes last', () => {
    const text = buildRobotsTxt({ infoPagesIndexable: true, userPages: ['/u/bob'], webHost })
    expect(text.startsWith('User-agent: *\n')).toBe(true)
    expect(text.indexOf('Sitemap: ')).toBeLessThan(text.indexOf('User-agent: GPTBot'))
    expect(text.endsWith('\nDisallow: /\n')).toBe(true)
  })

  test('the AI group allows each opened user page exactly, newest first as given', () => {
    const userPages = ['/u/alice/posts/11111111-1111-4111-8111-111111111111', '/u/al%20ice/a%26b', '/u/bob']
    const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: false, userPages, webHost }))
    expect(ai?.filter((line) => line.startsWith('Allow: /u/'))).toEqual([
      'Allow: /u/alice/posts/11111111-1111-4111-8111-111111111111$',
      'Allow: /u/al%20ice/a%26b$',
      'Allow: /u/bob$',
    ])
    expect(ai).not.toEqual(expect.arrayContaining([expect.stringMatching(/^Allow: \/(blog|help)\$/)]))
    expect(ai?.some((line) => line.includes('/api/'))).toBe(false)
    expect(ai?.at(-1)).toBe('Disallow: /')
  })

  test('the AI group allows at most the limit of user pages', () => {
    const userPages = Array.from({ length: AI_USER_PAGE_LIMIT + 3 }, (_, i) => `/u/alice/p${i}`)
    const [ai] = groups(buildRobotsTxt({ infoPagesIndexable: true, userPages, webHost }))
    const allowed = ai?.filter((line) => line.startsWith('Allow: /u/')) ?? []
    expect(allowed).toHaveLength(AI_USER_PAGE_LIMIT)
    expect(allowed.at(-1)).toBe(`Allow: /u/alice/p${AI_USER_PAGE_LIMIT - 1}$`)
  })

  test('user pages leave the * group as it was', () => {
    const [, plain] = groups(buildRobotsTxt({ infoPagesIndexable: true, webHost }))
    const [, withPages] = groups(buildRobotsTxt({ infoPagesIndexable: true, userPages: ['/u/bob'], webHost }))
    expect(withPages).toEqual(plain)
  })
})
