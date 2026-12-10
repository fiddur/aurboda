import type { FeedPostKind, SearchIndexing, SearchIndexingKind } from '@aurboda/api-spec'

import { AI_USER_PAGE_LIMIT, INFO_PAGES } from './robots.ts'
import {
  buildBlogUrl,
  buildOfficialFeedUrl,
  buildPostUrl,
  buildProfileUrl,
  buildShareUrl,
} from './share-urls.ts'
import { SITEMAP_URL_LIMIT } from './sitemap.ts'

/** A page search engines may index: its path on the web host and, for an item, when it last changed. */
export interface IndexablePage {
  path: string
  lastmod?: string
}

interface Stamped {
  created_at: Date
  updated_at: Date | null
}

export interface SlugStamp extends Stamped {
  slug: string
}

export interface PostStamp extends Stamped {
  id: string
  kind: FeedPostKind
}

export interface IndexablePagesDeps {
  /** The site rule (`infoPagesIndexable` in `services/robots.ts`). */
  infoPagesIndexable: boolean
  officialFeedOn: () => Promise<boolean>
  listUsers: () => Promise<string[]>
  searchIndexing: (user: string) => Promise<SearchIndexing>
  /** Each lister returns only the user's public items. */
  listPublicPosts: (user: string) => Promise<PostStamp[]>
  listPublicDashboards: (user: string) => Promise<SlugStamp[]>
  listPublicChallenges: (user: string) => Promise<SlugStamp[]>
  listPublicExercises: (user: string) => Promise<SlugStamp[]>
  logError?: (message: string, error: unknown) => void
}

/** Which switch opens a post's page; the page handler and the list must agree. */
export const postIndexingKind = (kind: FeedPostKind): SearchIndexingKind =>
  kind === 'article' ? 'articles' : 'posts'

/** The URL helpers with an empty host give the path the canonical link ends in. */
const NO_HOST = ''

const lastmod = ({ created_at, updated_at }: Stamped): string => (updated_at ?? created_at).toISOString()

const infoPages = async (deps: IndexablePagesDeps): Promise<IndexablePage[]> => {
  if (!deps.infoPagesIndexable) return []
  const blogOn = await deps.officialFeedOn().catch((error: unknown) => {
    deps.logError?.('Official feed setting unreadable, leaving /blog out of the indexable pages:', error)
    return false
  })
  return [
    { path: '/' },
    ...(blogOn ? [{ path: buildOfficialFeedUrl(NO_HOST) }] : []),
    ...Object.values(INFO_PAGES).map(({ path }) => ({ path })),
  ]
}

const pagesOfUser = async (deps: IndexablePagesDeps, user: string): Promise<IndexablePage[]> => {
  const open = await deps.searchIndexing(user)
  if (!Object.values(open).some(Boolean)) return []

  const slugPages = async (on: boolean, list: (user: string) => Promise<SlugStamp[]>) =>
    on
      ? (await list(user)).map((item) => ({
          lastmod: lastmod(item),
          path: buildShareUrl(NO_HOST, user, item.slug),
        }))
      : []

  const [posts, dashboards, challenges, exercises] = await Promise.all([
    open.articles || open.posts ? deps.listPublicPosts(user) : Promise.resolve([]),
    slugPages(open.dashboards, deps.listPublicDashboards),
    slugPages(open.challenges, deps.listPublicChallenges),
    slugPages(open.exercises, deps.listPublicExercises),
  ])
  return [
    ...(open.profile ? [{ path: buildProfileUrl(NO_HOST, user) }] : []),
    ...(open.articles ? [{ path: buildBlogUrl(NO_HOST, user) }] : []),
    ...posts
      .filter((post) => open[postIndexingKind(post.kind)])
      .map((post) => ({ lastmod: lastmod(post), path: buildPostUrl(NO_HOST, user, post.id) })),
    ...dashboards,
    ...challenges,
    ...exercises,
  ]
}

/** A user's own pages (profile, article list) first, then their items newest first. */
const byNewest = (a: IndexablePage, b: IndexablePage): number => {
  if (a.lastmod === undefined || b.lastmod === undefined) {
    return (a.lastmod === undefined ? 0 : 1) - (b.lastmod === undefined ? 0 : 1)
  }
  return a.lastmod < b.lastmod ? 1 : a.lastmod > b.lastmod ? -1 : 0
}

/**
 * Every page the site rule or a user's `search_indexing` switches open to search engines: the
 * information pages first, then the users' pages newest first. A user whose pages cannot be read is
 * left out; the others are still listed.
 */
export const listIndexablePages = async (deps: IndexablePagesDeps): Promise<IndexablePage[]> => {
  const site = await infoPages(deps)
  const users = await deps.listUsers()
  const pages: IndexablePage[] = []
  for (const user of users) {
    try {
      pages.push(...(await pagesOfUser(deps, user)))
    } catch (error) {
      deps.logError?.(`Indexable pages of ${user} unreadable, leaving them out:`, error)
    }
  }
  return [...site, ...pages.toSorted(byNewest)]
}

/** Whether a page in the list is one of a user's, as opposed to an information page. */
export const isUserPage = (page: IndexablePage): boolean => page.path.startsWith('/u/')

/** What of the list `robots.txt` and the sitemap leave out for their limits, for a log line. */
export const truncationNotes = (pages: readonly IndexablePage[]): string[] => {
  const userPageCount = pages.filter(isUserPage).length
  return [
    ...(pages.length > SITEMAP_URL_LIMIT
      ? [`the sitemap lists ${SITEMAP_URL_LIMIT} of ${pages.length} indexable pages`]
      : []),
    ...(userPageCount > AI_USER_PAGE_LIMIT
      ? [`robots.txt opens ${AI_USER_PAGE_LIMIT} of ${userPageCount} user pages to AI crawlers`]
      : []),
  ]
}

/** The page list, gathered at most every ten minutes and shared by `robots.txt` and the sitemap. */
export const createIndexablePagesSource = (
  deps: IndexablePagesDeps,
  { now, ttlMs = 10 * 60_000 }: { now?: () => number; ttlMs?: number } = {},
): (() => Promise<IndexablePage[]>) =>
  createCachedLoader({
    load: async () => {
      const pages = await listIndexablePages(deps)
      for (const note of truncationNotes(pages)) console.warn(`Indexable pages: ${note}, newest first.`)
      return pages
    },
    logError: (message, error) => deps.logError?.(`Indexable pages: ${message}`, error),
    now,
    ttlMs,
  })

interface CachedLoaderOptions<T> {
  load: () => Promise<T>
  ttlMs: number
  now?: () => number
  logError?: (message: string, error: unknown) => void
}

/**
 * Runs `load` at most once per `ttlMs`, shared by every caller asking meanwhile. A call past the ttl
 * waits for the new pass rather than answer with the old value: a site read once a day would
 * otherwise always be answered with yesterday's. A failed pass is answered with the last good value,
 * or with its error when there is none, until `ttlMs` has passed.
 */
export const createCachedLoader = <T>({
  load,
  logError,
  now = Date.now,
  ttlMs,
}: CachedLoaderOptions<T>): (() => Promise<T>) => {
  let held: { value: T } | undefined
  let lastError: unknown
  let attemptedAt: number | undefined
  let inflight: Promise<{ value: T }> | undefined

  const refresh = (): Promise<{ value: T }> => {
    attemptedAt = now()
    inflight = load()
      .then(
        (value) => {
          held = { value }
          lastError = undefined
          return held
        },
        (error: unknown) => {
          lastError = error
          logError?.('Refresh failed, keeping the last good value:', error)
          if (held) return held
          throw error
        },
      )
      .finally(() => {
        inflight = undefined
      })
    return inflight
  }

  return async () => {
    const fresh = attemptedAt !== undefined && now() - attemptedAt < ttlMs
    if (inflight || !fresh) return (await (inflight ?? refresh())).value
    if (held) return held.value
    throw lastError
  }
}
