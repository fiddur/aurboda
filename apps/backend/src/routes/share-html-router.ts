/**
 * nginx proxies `/u/*` to this router so JS-less crawlers receive an
 * index.html whose <head> carries Open Graph / Twitter / description meta for
 * the resolved resource. The body is still the SPA shell — browsers hydrate it
 * as usual; only the head is enriched.
 *
 * Rich meta is emitted only for `is_public` resources. Unlisted dashboards
 * (reachable by slug but not listed) and unknown resources fall back to generic
 * site meta so a private resource's title/description is never handed to a
 * crawler. Only an unknown user or a malformed post id answers 404. A slug or
 * post that resolves to nothing public keeps 200, whether it is unlisted,
 * private or missing: a private item must answer exactly like a missing one,
 * and its owner opens it here, in the Android app too, whose WebView replaces a
 * main-frame 404 with its own error page.
 */
import type { OfficialFeedSetting, SearchIndexing, SearchIndexingKind } from '@aurboda/api-spec'

import { defaultSearchIndexing, periodLabel } from '@aurboda/api-spec'
import { type Response, Router } from 'express'

import { isValidUsername } from '../api/auth-routes.ts'
import { ROBOTS_HEADER } from '../api/robots-header.ts'
import {
  getActivityTypeDefinition,
  getChallengeBySlug,
  getFeedPostById,
  getPublicSharedDashboardBySlug,
  getSharedExerciseBySlug,
  listChallengeMembers,
  listPublicSharedDashboards,
} from '../db/index.ts'
import { officialFeedTitle } from '../services/article-atom.ts'
import { cardMembers, describeChallenge, type ResolvedChallenge } from '../services/challenge-card.ts'
import { feedActivityHeadline } from '../services/feed.ts'
import { type IndexablePage, isUserPage, postIndexingKind } from '../services/indexable-pages.ts'
import { isOfficialFeedOn } from '../services/official-feed.ts'
import { publicPeriodFor } from '../services/period-lock.ts'
import { PeriodError } from '../services/periods.ts'
import { type ResolvedPost, resolvePostWith } from '../services/post-card.ts'
import { buildRobotsTxt, INFO_PAGES, isInfoPageName, SITEMAP_PATH } from '../services/robots.ts'
import { getSearchIndexing, getUserTimezone } from '../services/settings.ts'
import {
  buildArticleShareMeta,
  buildBlogShareMeta,
  buildChallengeShareMeta,
  buildDashboardShareMeta,
  buildDefaultShareMeta,
  buildExerciseShareMeta,
  buildHomeShareMeta,
  buildInfoPageShareMeta,
  buildOfficialFeedShareMeta,
  buildPostShareMeta,
  buildProfileShareMeta,
  injectShareMeta,
  oembedDiscoveryUrl,
  renderShareMetaTags,
  type ShareMeta,
} from '../services/share-meta.ts'
import {
  buildArticlesAtomUrl,
  buildBlogUrl,
  buildChallengeObjectUrl,
  buildOfficialFeedAtomUrl,
  buildOfficialFeedUrl,
  buildPostUrl,
  buildProfileUrl,
  buildShareUrl,
} from '../services/share-urls.ts'
import { buildSitemapXml } from '../services/sitemap.ts'
import { UUID_RE } from '../utils.ts'

/**
 * Where nginx proxies the site root (`location = /`). Not `/` itself: nginx also maps
 * `/api/` onto the backend's root.
 */
export const HOME_PAGE_PATH = '/welcome-page'

/** A public resource resolved just far enough to build meta from. */
interface ResolvedResource {
  name: string
  is_public: boolean
  /** Author-provided description (dashboards only), for the meta description. */
  description?: string
  /** On a period dashboard, the label of the period a visitor sees. */
  period_label?: string
  /** ISO timestamp of the dashboard's last edit. */
  updated_at: string
}

export interface ResolvedExercise {
  id: string
  is_public: boolean
  name: string
  activity_type: string
  field: string
  value: string
  activity_type_name: string
}

export interface ShareHtmlDeps {
  /** Public base URL of the web app, used to build canonical/share URLs. */
  webHost: string
  /** Public base URL of the API, for the Atom feed discovery link. */
  apiBaseUrl: string
  /** Whether the site's information pages may be indexed (`infoPagesIndexable` in `services/robots.ts`). */
  infoPagesIndexable: boolean
  /** Loads the SPA index.html template, or null if unavailable. */
  loadTemplate: () => Promise<string | null>
  resolveDashboard: (username: string, slug: string) => Promise<ResolvedResource | null>
  resolveChallenge: (username: string, slug: string) => Promise<ResolvedChallenge | null>
  resolveExercise: (username: string, slug: string) => Promise<ResolvedExercise | null>
  /** A feed post by id, or null when unknown. */
  resolvePost: (username: string, postId: string) => Promise<ResolvedPost | null>
  /** True if the user's public profile exists (db reachable). */
  profileExists: (username: string) => Promise<boolean>
  /** Which kinds of the user's public pages the owner opened to search engines. */
  searchIndexing: (username: string) => Promise<SearchIndexing>
  /** The pages search engines may index (`services/indexable-pages.ts`), cached by the caller. */
  indexablePages: () => Promise<readonly IndexablePage[]>
  /** The instance's official feed setting; absent, `/blog` gets generic meta. */
  readOfficialFeed?: () => Promise<OfficialFeedSetting>
  now?: () => Date
}

/** Connecting to a non-existent user database fails with invalid_catalog_name. */
const isMissingDatabase = (error: unknown): boolean =>
  error instanceof Error && (error as Error & { code?: string }).code === '3D000'

const visiblePeriodLabel = async (
  dashboard: Parameters<typeof publicPeriodFor>[0],
  tz: string,
): Promise<string | undefined> => {
  try {
    const period = publicPeriodFor(dashboard, undefined, new Date(), tz)
    return period === undefined ? undefined : periodLabel(period)
  } catch (error) {
    if (error instanceof PeriodError) return undefined
    throw error
  }
}

/**
 * Concrete, missing-database-safe resolvers backed by the user databases.
 * Split out so the router can be unit-tested with fakes.
 */
export const createShareResolvers = (): Pick<
  ShareHtmlDeps,
  | 'resolveDashboard'
  | 'resolveChallenge'
  | 'resolveExercise'
  | 'resolvePost'
  | 'profileExists'
  | 'searchIndexing'
> => ({
  searchIndexing: getSearchIndexing,
  profileExists: async (username) => {
    try {
      await listPublicSharedDashboards(username)
      return true
    } catch (error) {
      if (isMissingDatabase(error)) return false
      throw error
    }
  },
  resolvePost: resolvePostWith({ getActivityHeadline: feedActivityHeadline, getRecord: getFeedPostById }),
  resolveChallenge: async (username, slug) => {
    try {
      const challenge = await getChallengeBySlug(username, slug)
      if (!challenge) return null
      const members = challenge.is_public ? await listChallengeMembers(username, challenge.id) : []
      return {
        banner_updated_at: challenge.banner_updated_at?.toISOString() ?? null,
        end_ts: challenge.end_ts.toISOString(),
        id: challenge.id,
        is_public: challenge.is_public,
        members: cardMembers(members, username, challenge.spec.aggregation),
        name: challenge.name,
        spec: {
          aggregation: challenge.spec.aggregation,
          filter_value: challenge.spec.filter_value,
          measure: challenge.spec.measure,
          pattern: challenge.spec.pattern,
          scorecard: challenge.spec.scorecard,
          source_type: challenge.spec.source_type,
          unit: challenge.spec.unit,
        },
        start_ts: challenge.start_ts.toISOString(),
        timezone: challenge.timezone,
      }
    } catch (error) {
      if (isMissingDatabase(error)) return null
      throw error
    }
  },
  resolveExercise: async (username, slug) => {
    try {
      const exercise = await getSharedExerciseBySlug(username, slug)
      if (!exercise) return null
      const definition = exercise.is_public
        ? await getActivityTypeDefinition(username, exercise.activity_type)
        : null
      return {
        activity_type: exercise.activity_type,
        activity_type_name: definition?.display_name ?? exercise.activity_type,
        field: exercise.field,
        id: exercise.id,
        is_public: exercise.is_public,
        name: exercise.name,
        value: exercise.value,
      }
    } catch (error) {
      if (isMissingDatabase(error)) return null
      throw error
    }
  },
  resolveDashboard: async (username, slug) => {
    try {
      const dashboard = await getPublicSharedDashboardBySlug(username, slug)
      if (!dashboard) return null
      const period_label = dashboard.config.period
        ? await visiblePeriodLabel(dashboard, await getUserTimezone(username))
        : undefined
      return {
        description: dashboard.config.description,
        is_public: dashboard.is_public,
        name: dashboard.name,
        updated_at: dashboard.updated_at.toISOString(),
        ...(period_label ? { period_label } : {}),
      }
    } catch (error) {
      if (isMissingDatabase(error)) return null
      throw error
    }
  },
})

/** Minimal crawler-friendly document when the SPA template is unavailable. */
const fallbackHtml = (meta: ShareMeta): string =>
  `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${meta.title.replaceAll('<', '&lt;')}</title>
    ${renderShareMetaTags(meta)}
  </head>
  <body>
    <p><a href="${meta.url.replaceAll('"', '&quot;')}">${meta.title.replaceAll('<', '&lt;')}</a></p>
  </body>
</html>`

const setRobotsHeader = (res: Response, indexable: boolean): void => {
  if (indexable) res.removeHeader(ROBOTS_HEADER)
  else res.setHeader(ROBOTS_HEADER, 'noindex')
}

const sendHtml = async (
  loadTemplate: ShareHtmlDeps['loadTemplate'],
  meta: ShareMeta,
  isRich: boolean,
  res: Response,
  status: 200 | 404 = 200,
): Promise<void> => {
  const template = await loadTemplate()
  const html = template ? injectShareMeta(template, meta) : fallbackHtml(meta)
  setRobotsHeader(res, meta.indexable)
  res.setHeader('Cache-Control', isRich ? 'public, max-age=300' : 'public, max-age=60')
  res.status(status).type('html').send(html)
}

/**
 * A page with its own meta that must pick up a new deploy's hashed chunks at once (`no-cache`).
 * Without the template a 503 lets nginx serve its static index.html rather than the bare fallback.
 */
const sendSitePage = async (
  loadTemplate: ShareHtmlDeps['loadTemplate'],
  meta: ShareMeta,
  res: Response,
): Promise<void> => {
  const template = await loadTemplate()
  if (!template) {
    res.status(503).end()
    return
  }
  setRobotsHeader(res, meta.indexable)
  res.setHeader('Cache-Control', 'no-cache')
  res.type('html').send(injectShareMeta(template, meta))
}

export const createShareHtmlRouter = (deps: ShareHtmlDeps): Router => {
  const {
    apiBaseUrl,
    indexablePages,
    infoPagesIndexable,
    loadTemplate,
    profileExists,
    readOfficialFeed,
    resolveChallenge,
    resolveDashboard,
    resolveExercise,
    resolvePost,
    searchIndexing,
    webHost,
  } = deps
  const now = deps.now ?? (() => new Date())
  const router = Router()

  // Attach the oEmbed discovery link to a public resource's meta.
  const withOembed = (meta: ShareMeta, resourceUrl: string): ShareMeta => ({
    ...meta,
    oembedUrl: oembedDiscoveryUrl(webHost, resourceUrl),
  })

  const notFound = (res: Response, url: string): Promise<void> =>
    sendHtml(loadTemplate, buildDefaultShareMeta(webHost, url), false, res, 404)

  /** Asked only once a public item resolved; a failure to read the setting keeps the page noindex. */
  const isIndexable = async (username: string, kind: SearchIndexingKind): Promise<boolean> => {
    try {
      return (await searchIndexing(username))[kind]
    } catch (error) {
      console.error(`Search indexing setting of ${username} unreadable, serving noindex:`, error)
      return defaultSearchIndexing[kind]
    }
  }

  const isKnownUser = async (username: string): Promise<boolean> =>
    isValidUsername(username) && (await profileExists(username))

  router.get('/robots.txt', async (_req, res) => {
    const pages = await indexablePages().catch(() => [])
    const userPages = pages.filter(isUserPage).map((page) => page.path)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.type('text/plain').send(buildRobotsTxt({ infoPagesIndexable, userPages, webHost }))
  })

  router.get(SITEMAP_PATH, async (_req, res) => {
    let pages: readonly IndexablePage[]
    try {
      pages = await indexablePages()
    } catch {
      res.status(503).type('text/plain').send('Sitemap not available yet')
      return
    }
    res.setHeader('Cache-Control', 'public, max-age=600')
    res.type('application/xml').send(buildSitemapXml(webHost, pages))
  })

  router.get(HOME_PAGE_PATH, (_req, res) =>
    sendSitePage(loadTemplate, buildHomeShareMeta(webHost, infoPagesIndexable), res),
  )

  // nginx proxies `/help`, `/changelog`, `/privacy` and `/terms` here; `/changelog` is the JSON API.
  router.get('/info-pages/:page', async (req, res) => {
    const { page } = req.params
    if (!isInfoPageName(page)) {
      res.status(404).json({ error: 'Page not found', success: false })
      return
    }
    return sendSitePage(
      loadTemplate,
      buildInfoPageShareMeta(webHost, INFO_PAGES[page], infoPagesIndexable),
      res,
    )
  })

  router.get('/blog', async (_req, res) => {
    const url = buildOfficialFeedUrl(webHost)
    const setting = readOfficialFeed ? await readOfficialFeed().catch(() => null) : null
    if (setting && isOfficialFeedOn(setting)) {
      const meta = buildOfficialFeedShareMeta({
        feedUrl: buildOfficialFeedAtomUrl(apiBaseUrl),
        indexable: infoPagesIndexable,
        setting,
        title: officialFeedTitle(webHost),
        url,
        webHost,
      })
      return sendHtml(loadTemplate, meta, true, res)
    }
    return sendHtml(loadTemplate, buildDefaultShareMeta(webHost, url), false, res)
  })

  router.get('/u/:username/articles', async (req, res) => {
    const { username } = req.params
    const url = buildBlogUrl(webHost, username)
    if (await isKnownUser(username)) {
      const meta = buildBlogShareMeta({
        feedUrl: buildArticlesAtomUrl(apiBaseUrl, username),
        indexable: await isIndexable(username, 'articles'),
        profileUrl: buildProfileUrl(webHost, username),
        url,
        username,
      })
      return sendHtml(loadTemplate, meta, true, res)
    }
    return notFound(res, url)
  })

  router.get('/u/:username/posts/:postId', async (req, res) => {
    const { postId, username } = req.params
    const url = buildPostUrl(webHost, username, postId)
    const post =
      isValidUsername(username) && UUID_RE.test(postId) ? await resolvePost(username, postId) : null
    if (post?.is_public) {
      const indexable = await isIndexable(username, postIndexingKind(post.kind))
      const meta =
        post.kind === 'article'
          ? buildArticleShareMeta({
              excerpt: post.description,
              feedUrl: buildArticlesAtomUrl(apiBaseUrl, username),
              indexable,
              title: post.title,
              url,
              username,
            })
          : buildPostShareMeta({
              createdAt: post.created_at,
              description: post.description,
              indexable,
              title: post.title,
              url,
              username,
            })
      return sendHtml(loadTemplate, meta, true, res)
    }
    if (!post && (!UUID_RE.test(postId) || !(await isKnownUser(username)))) return notFound(res, url)
    return sendHtml(loadTemplate, buildDefaultShareMeta(webHost, url), false, res)
  })

  router.get('/u/:username/:slug', async (req, res) => {
    const { slug, username } = req.params
    const url = buildShareUrl(webHost, username, slug)
    if (!isValidUsername(username)) return notFound(res, url)

    const dashboard = await resolveDashboard(username, slug)
    if (dashboard?.is_public) {
      return sendHtml(
        loadTemplate,
        withOembed(
          buildDashboardShareMeta({
            description: dashboard.description,
            indexable: await isIndexable(username, 'dashboards'),
            name: dashboard.name,
            periodLabel: dashboard.period_label,
            url,
            username,
          }),
          url,
        ),
        true,
        res,
      )
    }

    const challenge = dashboard ? null : await resolveChallenge(username, slug)
    if (challenge?.is_public) {
      const { joined, measure, members, phrase, range, status } = describeChallenge(challenge, now())
      return sendHtml(
        loadTemplate,
        {
          ...withOembed(
            buildChallengeShareMeta({
              details: { joined, measure, participants: members.length, phrase, range, status },
              indexable: await isIndexable(username, 'challenges'),
              name: challenge.name,
              url,
              username,
            }),
            url,
          ),
          activityUrl: buildChallengeObjectUrl(webHost, username, slug),
        },
        true,
        res,
      )
    }

    const exercise = dashboard || challenge ? null : await resolveExercise(username, slug)
    if (exercise?.is_public) {
      return sendHtml(
        loadTemplate,
        withOembed(
          buildExerciseShareMeta({
            activityTypeName: exercise.activity_type_name,
            indexable: await isIndexable(username, 'exercises'),
            name: exercise.name,
            url,
            username,
            value: exercise.value,
          }),
          url,
        ),
        true,
        res,
      )
    }

    const found = dashboard ?? challenge ?? exercise
    if (!found && !(await isKnownUser(username))) return notFound(res, url)
    // Unlisted, private or unknown: generic meta, no leak.
    return sendHtml(loadTemplate, buildDefaultShareMeta(webHost, url), false, res)
  })

  router.get('/u/:username', async (req, res) => {
    const { username } = req.params
    const url = buildProfileUrl(webHost, username)
    if (await isKnownUser(username)) {
      return sendHtml(
        loadTemplate,
        withOembed(
          buildProfileShareMeta({ indexable: await isIndexable(username, 'profile'), url, username }),
          url,
        ),
        true,
        res,
      )
    }
    return notFound(res, url)
  })

  // nginx proxies the whole /u/* subtree here, so any other shape (trailing
  // slash, a future deeper route) must still return the SPA shell — with
  // generic meta — instead of a 404, mirroring nginx's index.html fallback.
  router.get(/^\/u\//, (req, res) => {
    const url = `${webHost.replace(/\/+$/, '')}${req.path}`
    return sendHtml(loadTemplate, buildDefaultShareMeta(webHost, url), false, res)
  })

  return router
}
