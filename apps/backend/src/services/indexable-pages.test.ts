import type { SearchIndexing, SearchIndexingKind } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  createCachedLoader,
  createIndexablePagesSource,
  type IndexablePagesDeps,
  isUserPage,
  listIndexablePages,
  type PostStamp,
  type SlugStamp,
  truncationNotes,
} from './indexable-pages.ts'
import { AI_USER_PAGE_LIMIT } from './robots.ts'
import { SITEMAP_URL_LIMIT } from './sitemap.ts'

const allOff: SearchIndexing = {
  articles: false,
  challenges: false,
  dashboards: false,
  exercises: false,
  posts: false,
  profile: false,
}
const only = (kind: SearchIndexingKind): SearchIndexing => ({ ...allOff, [kind]: true })

const at = (day: number) => new Date(`2026-11-${String(day).padStart(2, '0')}T08:00:00.000Z`)
const iso = (day: number) => at(day).toISOString()

const articleId = '11111111-1111-4111-8111-111111111111'
const activityId = '22222222-2222-4222-8222-222222222222'
const posts: PostStamp[] = [
  { created_at: at(3), id: articleId, kind: 'article', updated_at: at(5) },
  { created_at: at(2), id: activityId, kind: 'activity', updated_at: at(2) },
]
const slug = (name: string, day: number): SlugStamp[] => [
  { created_at: at(1), slug: name, updated_at: at(day) },
]

const deps = (overrides: Partial<IndexablePagesDeps> = {}): IndexablePagesDeps => ({
  infoPagesIndexable: false,
  listPublicChallenges: async () => slug('race', 6),
  listPublicDashboards: async () => slug('board', 7),
  listPublicExercises: async () => slug('bench', 8),
  listPublicPosts: async () => posts,
  listUsers: async () => ['alice'],
  officialFeedOn: async () => true,
  searchIndexing: async () => allOff,
  ...overrides,
})

describe('listIndexablePages', () => {
  test.each([
    { expected: [{ path: '/u/alice' }], kind: 'profile' as const },
    {
      expected: [{ path: '/u/alice/articles' }, { lastmod: iso(5), path: `/u/alice/posts/${articleId}` }],
      kind: 'articles' as const,
    },
    { expected: [{ lastmod: iso(2), path: `/u/alice/posts/${activityId}` }], kind: 'posts' as const },
    { expected: [{ lastmod: iso(7), path: '/u/alice/board' }], kind: 'dashboards' as const },
    { expected: [{ lastmod: iso(6), path: '/u/alice/race' }], kind: 'challenges' as const },
    { expected: [{ lastmod: iso(8), path: '/u/alice/bench' }], kind: 'exercises' as const },
  ])('the $kind switch alone lists exactly its pages', async ({ expected, kind }) => {
    expect(await listIndexablePages(deps({ searchIndexing: async () => only(kind) }))).toEqual(expected)
  })

  test('every switch off lists nothing and reads no items', async () => {
    const listed: string[] = []
    const lister =
      <T>(name: string, items: T[]) =>
      async () => {
        listed.push(name)
        return items
      }
    const pages = await listIndexablePages(
      deps({
        listPublicChallenges: lister('challenges', []),
        listPublicDashboards: lister('dashboards', []),
        listPublicExercises: lister('exercises', []),
        listPublicPosts: lister('posts', []),
        listUsers: async () => ['alice', 'bob'],
      }),
    )
    expect(pages).toEqual([])
    expect(listed).toEqual([])
  })

  test('lists the pages newest first, the profile and article list ahead of the items', async () => {
    const all: SearchIndexing = {
      articles: true,
      challenges: true,
      dashboards: true,
      exercises: true,
      posts: true,
      profile: true,
    }
    const pages = await listIndexablePages(deps({ searchIndexing: async () => all }))
    expect(pages.map((page) => page.path)).toEqual([
      '/u/alice',
      '/u/alice/articles',
      '/u/alice/bench',
      '/u/alice/board',
      '/u/alice/race',
      `/u/alice/posts/${articleId}`,
      `/u/alice/posts/${activityId}`,
    ])
  })

  test('falls back to created_at when an item has no updated_at', async () => {
    const pages = await listIndexablePages(
      deps({
        listPublicDashboards: async () => [{ created_at: at(4), slug: 'board', updated_at: null }],
        searchIndexing: async () => only('dashboards'),
      }),
    )
    expect(pages).toEqual([{ lastmod: iso(4), path: '/u/alice/board' }])
  })

  test('percent-encodes a path as the canonical links do', async () => {
    const pages = await listIndexablePages(
      deps({
        listPublicDashboards: async () => slug('a&b c', 7),
        listUsers: async () => ['al ice'],
        searchIndexing: async () => only('dashboards'),
      }),
    )
    expect(pages.map((page) => page.path)).toEqual(['/u/al%20ice/a%26b%20c'])
  })

  test('a user whose pages cannot be read is skipped and the others are still listed', async () => {
    const errors: string[] = []
    const pages = await listIndexablePages(
      deps({
        listPublicDashboards: async (user) => {
          if (user === 'bob') throw new Error('database "aurboda_user_bob" does not exist')
          return slug('board', 7)
        },
        listUsers: async () => ['alice', 'bob', 'carol'],
        logError: (message) => errors.push(message),
        searchIndexing: async (user) => {
          if (user === 'carol') throw new Error('settings unreadable')
          return only('dashboards')
        },
      }),
    )
    expect(pages).toEqual([{ lastmod: iso(7), path: '/u/alice/board' }])
    expect(errors).toHaveLength(2)
  })

  test('lists the information pages first by the site rule, /blog only with the official feed on', async () => {
    const withBlog = await listIndexablePages(
      deps({ infoPagesIndexable: true, searchIndexing: async () => only('profile') }),
    )
    expect(withBlog).toEqual([
      { path: '/' },
      { path: '/blog' },
      { path: '/changelog' },
      { path: '/help' },
      { path: '/privacy' },
      { path: '/terms' },
      { path: '/u/alice' },
    ])
    expect(withBlog.filter(isUserPage)).toEqual([{ path: '/u/alice' }])

    const withoutBlog = await listIndexablePages(
      deps({ infoPagesIndexable: true, officialFeedOn: async () => false }),
    )
    expect(withoutBlog.map((page) => page.path)).toEqual(['/', '/changelog', '/help', '/privacy', '/terms'])

    let askedFeed = false
    const closed = await listIndexablePages(
      deps({
        officialFeedOn: async () => {
          askedFeed = true
          return true
        },
      }),
    )
    expect(closed).toEqual([])
    expect(askedFeed).toBe(false)
  })

  test('an unreadable official feed setting leaves /blog out', async () => {
    const pages = await listIndexablePages(
      deps({
        infoPagesIndexable: true,
        logError: () => {},
        officialFeedOn: async () => {
          throw new Error('central db down')
        },
      }),
    )
    expect(pages.map((page) => page.path)).not.toContain('/blog')
    expect(pages.map((page) => page.path)).toContain('/help')
  })
})

describe('truncationNotes', () => {
  const userPages = (count: number) => Array.from({ length: count }, (_, i) => ({ path: `/u/alice/p${i}` }))

  test('says nothing within both limits', () => {
    expect(truncationNotes([{ path: '/' }, ...userPages(AI_USER_PAGE_LIMIT)])).toEqual([])
  })

  test('names each limit the list goes past', () => {
    expect(truncationNotes(userPages(AI_USER_PAGE_LIMIT + 1))).toEqual([
      `robots.txt opens ${AI_USER_PAGE_LIMIT} of ${AI_USER_PAGE_LIMIT + 1} user pages to AI crawlers`,
    ])
    expect(truncationNotes(userPages(SITEMAP_URL_LIMIT + 1))).toHaveLength(2)
  })
})

describe('createIndexablePagesSource', () => {
  test('logs what the limits leave out as a warning', async () => {
    const many: PostStamp[] = Array.from({ length: AI_USER_PAGE_LIMIT + 1 }, (_, i) => ({
      created_at: at(1),
      id: `post-${i}`,
      kind: 'activity',
      updated_at: null,
    }))
    const warnings: string[] = []
    const pages = createIndexablePagesSource(
      deps({
        listPublicPosts: async () => many,
        logWarn: (message) => warnings.push(message),
        searchIndexing: async () => only('posts'),
      }),
    )
    expect(await pages()).toHaveLength(AI_USER_PAGE_LIMIT + 1)
    expect(warnings).toEqual([
      `Indexable pages: robots.txt opens ${AI_USER_PAGE_LIMIT} of ${AI_USER_PAGE_LIMIT + 1} user pages to AI crawlers, newest first.`,
    ])
  })
})

describe('createCachedLoader', () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, reject, resolve }
  }

  test('loads once per ttl and again after it', async () => {
    let clock = 0
    let loads = 0
    const get = createCachedLoader({ load: async () => ++loads, now: () => clock, ttlMs: 600_000 })
    expect(await get()).toBe(1)
    clock = 599_999
    expect(await get()).toBe(1)
    expect(loads).toBe(1)
    clock = 600_000
    expect(await get()).toBe(2)
    expect(await get()).toBe(2)
    expect(loads).toBe(2)
  })

  test('a call past the ttl waits for the new pass instead of answering with the old value', async () => {
    let clock = 0
    const second = deferred<string>()
    let loads = 0
    const get = createCachedLoader({
      load: () => (++loads === 1 ? Promise.resolve('yesterday') : second.promise),
      now: () => clock,
      ttlMs: 1000,
    })
    expect(await get()).toBe('yesterday')
    clock = 86_400_000
    const both = Promise.all([get(), get()])
    second.resolve('today')
    expect(await both).toEqual(['today', 'today'])
    expect(loads).toBe(2)
  })

  test('concurrent callers share one pass', async () => {
    const pass = deferred<string>()
    let loads = 0
    const get = createCachedLoader({
      load: () => {
        loads++
        return pass.promise
      },
      now: () => 0,
      ttlMs: 1000,
    })
    const both = Promise.all([get(), get(), get()])
    pass.resolve('list')
    expect(await both).toEqual(['list', 'list', 'list'])
    expect(loads).toBe(1)
  })

  test('a failed pass keeps serving the last good value', async () => {
    let clock = 0
    let fail = false
    const errors: unknown[] = []
    const get = createCachedLoader({
      load: async () => {
        if (fail) throw new Error('database down')
        return 'good'
      },
      logError: (_message, error) => errors.push(error),
      now: () => clock,
      ttlMs: 1000,
    })
    expect(await get()).toBe('good')
    fail = true
    clock = 1000
    expect(await get()).toBe('good')
    expect(errors).toHaveLength(1)
    expect(await get()).toBe('good')
    expect(errors).toHaveLength(1)
  })

  test('without a good value, a failure is the answer until the ttl passes', async () => {
    let clock = 0
    let loads = 0
    const get = createCachedLoader({
      load: async () => {
        loads++
        if (loads === 1) throw new Error('database down')
        return 'good'
      },
      now: () => clock,
      ttlMs: 1000,
    })
    await expect(get()).rejects.toThrow('database down')
    await expect(get()).rejects.toThrow('database down')
    expect(loads).toBe(1)
    clock = 1000
    expect(await get()).toBe('good')
    expect(loads).toBe(2)
  })
})
