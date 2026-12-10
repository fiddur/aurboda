const INDEX_INFO_PAGES_ON = ['true', '1', 'yes', 'on']
const INDEX_INFO_PAGES_OFF = ['false', '0', 'no', 'off']

/** The host whose information pages search engines may index unless `INDEX_INFO_PAGES` says otherwise. */
export const PROJECT_SITE_HOSTNAME = 'aurboda.net'

/**
 * Whether the site's information pages (`/`, `/blog` and `INFO_PAGES`) may be indexed. Every install
 * serves the same welcome and help text, so only the project's own site is indexable by default.
 */
export const infoPagesIndexable = (
  env: string | undefined,
  webHost: string,
): { indexable: boolean; warning?: string } => {
  const value = (env ?? '').trim().toLowerCase()
  if (value === '') return { indexable: new URL(webHost).hostname === PROJECT_SITE_HOSTNAME }
  if (INDEX_INFO_PAGES_ON.includes(value)) return { indexable: true }
  if (INDEX_INFO_PAGES_OFF.includes(value)) return { indexable: false }
  return {
    indexable: false,
    warning: `INDEX_INFO_PAGES=${env} is not recognised and keeps the information pages out of search engines; accepted values are ${INDEX_INFO_PAGES_ON.join(', ')} (indexable) and ${INDEX_INFO_PAGES_OFF.join(', ')} (not indexable).`,
  }
}

export interface InfoPage {
  /** Path on the web host, e.g. `/help`. */
  path: string
  title: string
  description: string
}

/** The web app's information pages besides `/` and `/blog`, served by the backend at `/info-pages/<name>`. */
export const INFO_PAGES = {
  changelog: {
    description: 'What changed in each release of Aurboda, newest first.',
    path: '/changelog',
    title: "What's new — Aurboda",
  },
  help: {
    description:
      'Where to find answers about Aurboda: getting started, the documentation, asking a question and reporting a bug.',
    path: '/help',
    title: 'Help & support — Aurboda',
  },
  privacy: {
    description:
      'How Aurboda handles your data: it stays on the server you or your administrator control and is never sold or shared.',
    path: '/privacy',
    title: 'Privacy Policy — Aurboda',
  },
  terms: {
    description:
      'The terms for using Aurboda, open-source software under the GNU AGPL-3.0 license, and for the data you store in it.',
    path: '/terms',
    title: 'Terms of Service — Aurboda',
  },
} as const satisfies Record<string, InfoPage>

export type InfoPageName = keyof typeof INFO_PAGES

export const isInfoPageName = (name: string): name is InfoPageName => Object.hasOwn(INFO_PAGES, name)

/** Crawlers that collect for AI models or answers. They honour robots.txt but not `noindex`. */
export const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-SearchBot',
  'anthropic-ai',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
  'PerplexityBot',
  'meta-externalagent',
  'Bytespider',
  'Amazonbot',
  'cohere-ai',
  'Diffbot',
  'DuckAssistBot',
  'Google-CloudVertexBot',
] as const

const INFO_PAGE_PATHS = ['/', '/blog', ...Object.values(INFO_PAGES).map((page) => page.path)]

/** What a page needs to render: the files the web app serves from `apps/web/public/` and its build. */
const STATIC_FILE_PREFIXES = [
  '/assets/',
  '/config.js',
  '/screenshots/',
  '/favicon',
  '/logo.svg',
  '/og-default.png',
  '/apple-touch-icon.png',
  '/android-chrome-',
]

/**
 * Public pages, and what they need, that a crawler may fetch. Everything here but the information
 * pages answers `noindex`: a crawler must be allowed to fetch a page to see that.
 */
const CRAWLABLE_PREFIXES = [
  '/login$',
  '/signup$',
  '/u/',
  '/tags/',
  '/oembed',
  '/api/',
  '/.well-known/',
  '/nodeinfo/',
  '/users/',
]

/** The HTML pages' backend addresses, which `/api/` would otherwise let a crawler fetch a second time. */
const BACKEND_PAGE_PREFIXES = ['/api/welcome-page', '/api/info-pages/']

const exactPath = (path: string): string => `${path}$`

export const SITEMAP_PATH = '/sitemap.xml'

/** The most user pages the AI crawler group allows one by one; the rest stay out. */
export const AI_USER_PAGE_LIMIT = 5_000

/**
 * An allow list that ends in `Disallow: /`, so it never names a logged-in page. The `*` group is the
 * same whatever `infoPagesIndexable` is: `noindex` decides indexing there. The AI crawler group,
 * which does not honour `noindex`, gets each of `userPages` (paths, newest first) as an exact allow.
 */
export const buildRobotsTxt = ({
  infoPagesIndexable: indexable,
  userPages = [],
  webHost,
}: {
  infoPagesIndexable: boolean
  userPages?: readonly string[]
  webHost: string
}): string => {
  const allow = (paths: readonly string[]) => paths.map((path) => `Allow: ${path}`)
  const aiGroup = [
    ...AI_CRAWLERS.map((agent) => `User-agent: ${agent}`),
    ...allow([SITEMAP_PATH]),
    ...(indexable ? allow(INFO_PAGE_PATHS.map(exactPath)) : []),
    ...allow(userPages.slice(0, AI_USER_PAGE_LIMIT).map(exactPath)),
    ...(indexable || userPages.length > 0 ? allow(STATIC_FILE_PREFIXES) : []),
    'Disallow: /',
  ]
  const everyoneGroup = [
    'User-agent: *',
    ...allow([SITEMAP_PATH]),
    ...allow(INFO_PAGE_PATHS.map(exactPath)),
    ...allow(CRAWLABLE_PREFIXES),
    ...allow(STATIC_FILE_PREFIXES),
    ...BACKEND_PAGE_PREFIXES.map((path) => `Disallow: ${path}`),
    'Disallow: /',
  ]
  const sitemap = `Sitemap: ${webHost.replace(/\/+$/, '')}${SITEMAP_PATH}`
  // The AI group is the one that grows, so it goes last: a crawler that reads only the start of a
  // long file (Google stops at 500 KiB) still gets the `*` group, without which all is allowed.
  return `${everyoneGroup.join('\n')}\n\n${sitemap}\n\n${aiGroup.join('\n')}\n`
}
