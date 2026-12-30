import {
  APP_ONLY_LINKS,
  HELP_LINK,
  keepPinnableMenuPaths,
  MAX_PINNED_PAGES,
  MENU_ALWAYS_SHOWN,
  NAV_SECTIONS,
  NAV_TOP_LINKS,
  type NavLink,
  type NavSectionId,
  type NavSection,
  PINNABLE_MENU_PATHS,
} from '@aurboda/api-spec'

import { isPublicPage } from '../shell'

export {
  APP_ONLY_LINKS,
  CUSTOMIZE_MENU_LINK,
  HELP_LINK,
  MAX_PINNED_PAGES,
  MENU_ALWAYS_SHOWN,
  NAV_SECTIONS,
  NAV_TOP_LINKS,
  NOTIFICATIONS_LINK,
  type NavLink,
  type NavSection,
  type NavSectionId,
  SETTINGS_LINK,
} from '@aurboda/api-spec'

export const MENU_PAGE_LINKS: NavLink[] = [
  ...NAV_TOP_LINKS,
  ...NAV_SECTIONS.flatMap((s) => s.links.filter((l) => !l.adminOnly)),
]

export const menuPath = (url: string): string => url.split(/[?#]/)[0].replace(/(.)\/+$/, '$1') || '/'

export const isLinkActive = (href: string, url: string): boolean => {
  const path = menuPath(url)
    .replace(/^\/shared-dashboards(?=\/|$)/, '/dashboards')
    .replace(/^\/(changelog|blog)(?=\/|$)/, '/help')
    .replace(/^\/(detail\/)?metric(?=\/|$)/, '/metric-types')
    .replace(/^\/activity-type(?=\/|$)/, '/activity-types')
  return path === href || (href !== '/' && path.startsWith(`${href}/`))
}

export const sectionForUrl = (url: string): NavSectionId | undefined =>
  NAV_SECTIONS.find((s) => s.links.some((l) => isLinkActive(l.href, url)))?.id

export const visibleSections = (hidden: readonly string[], isAdmin: boolean): NavSection[] =>
  NAV_SECTIONS.map((s) => ({
    ...s,
    links: visibleLinks(s.links, hidden).filter((l) => isAdmin || !l.adminOnly),
  })).filter((s) => s.links.length > 0)

/** The pinned pages that show at the top of the menu, in the order they were pinned. */
export const pinnedLinks = (
  pinned: readonly string[],
  hidden: readonly string[],
  isAdmin: boolean,
): NavLink[] => {
  const links = visibleSections(hidden, isAdmin).flatMap((s) => s.links)
  return keepPinnableMenuPaths(pinned).flatMap((path) => links.find((l) => l.href === path) ?? [])
}

const BOTTOM_BAR_FALLBACKS = ['/strength', '/meals', '/feed']

/** The pages beside Home and + in the bottom bar, at most two: the Timeline, then a pinned page or one of the usual ones. */
export const bottomBarLinks = (
  pinned: readonly string[],
  hidden: readonly string[],
  isAdmin: boolean,
): NavLink[] => {
  const links = visibleSections(hidden, isAdmin).flatMap((s) => s.links)
  const pins = pinnedLinks(pinned, hidden, isAdmin).map((l) => l.href)
  return [...new Set(['/timeline', ...pins, ...BOTTOM_BAR_FALLBACKS])]
    .flatMap((path) => links.find((l) => l.href === path) ?? [])
    .slice(0, 2)
}

export type MenuEntry = { kind: 'section'; section: NavSection } | { kind: 'link'; link: NavLink }

/** The sections as the menus list them: one with a single page is that page's link, or nothing when the page shows pinned. */
export const menuEntries = (sections: readonly NavSection[], pinned: readonly NavLink[]): MenuEntry[] =>
  sections.flatMap((section): MenuEntry[] => {
    if (section.links.length > 1) return [{ kind: 'section', section }]
    return section.links
      .filter((link) => !pinned.some((p) => p.href === link.href))
      .map((link) => ({ kind: 'link', link }))
  })

export const holdsPage = (links: readonly NavLink[], url: string): boolean =>
  links.some((l) => isLinkActive(l.href, url))

/** Whether a closed section is marked for the current page: a page that shows pinned is marked there instead. */
export const marksSection = (section: NavSection, pinned: readonly NavLink[], url: string): boolean =>
  holdsPage(section.links, url) && !holdsPage(pinned, url)

const SECTION_IDS = NAV_SECTIONS.map((s) => s.id)

const isSectionId = (value: unknown): value is NavSectionId =>
  typeof value === 'string' && (SECTION_IDS as string[]).includes(value)

export const parseOpenSections = (raw: string | null): NavSectionId[] => {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? [...new Set(parsed.filter(isSectionId))] : []
  } catch {
    return []
  }
}

export const withSectionOpen = (open: readonly NavSectionId[], id: NavSectionId): NavSectionId[] =>
  open.includes(id) ? [...open] : [...open, id]

export const toggleSection = (open: readonly NavSectionId[], id: NavSectionId): NavSectionId[] =>
  open.includes(id) ? open.filter((s) => s !== id) : [...open, id]

export const DATA_SOURCE_LINKS = [
  {
    label: 'Overview',
    path: '/data-sources',
    icon: '📡',
    description: 'Every source at a glance, and how to connect one.',
  },
  {
    label: 'Aurboda (Web / API)',
    path: '/data-sources/aurboda',
    description: 'Send data from scripts and AI assistants.',
  },
  {
    label: 'Aurboda Android',
    path: '/data-sources/android-app',
    description: 'Health Connect data from your phone.',
  },
  {
    label: 'Apple Health (Health Bridge)',
    path: '/data-sources/health-bridge',
    description: 'Your iPhone and Apple Watch data, through the Health Bridge app.',
  },
  {
    label: 'Oura Ring',
    path: '/data-sources/oura',
    description: 'Sleep, readiness and heart rate from Oura.',
  },
  {
    label: 'Garmin',
    path: '/data-sources/garmin',
    description: 'Workouts, sleep and health data from Garmin.',
  },
  { label: 'Strava', path: '/data-sources/strava', description: 'Workouts from Strava.' },
  { label: 'Gravl', path: '/data-sources/gravl', description: 'Strength workouts from Gravl.' },
  {
    label: 'Dropbox',
    path: '/data-sources/dropbox',
    description: 'Activity files (Wahoo and others) from a Dropbox folder.',
  },
  {
    label: 'Withings',
    path: '/data-sources/withings',
    description: 'Weight, body composition and blood pressure from Withings.',
  },
  { label: 'Wahoo', path: '/data-sources/wahoo', description: 'Workouts from your Wahoo account.' },
  {
    label: 'ActivityWatch (Desktop)',
    path: '/data-sources/activitywatch-desktop',
    description: 'Time spent in apps on your computer.',
  },
  {
    label: 'ActivityWatch (Android)',
    path: '/data-sources/activitywatch-android',
    description: 'Time spent in apps on your phone.',
  },
  { label: 'RescueTime', path: '/data-sources/rescue-time', description: 'Screen time from RescueTime.' },
  { label: 'Last.fm', path: '/data-sources/lastfm', description: 'The music you listen to.' },
  {
    label: 'OwnTracks',
    path: '/data-sources/owntracks',
    description: 'Your location from the OwnTracks app.',
  },
  {
    label: 'Home Assistant',
    path: '/data-sources/home-assistant',
    description: 'Your location from Home Assistant.',
  },
  {
    label: 'Weather',
    path: '/data-sources/weather',
    description: 'The weather where you were, from Open-Meteo.',
  },
  { label: 'Calendars', path: '/data-sources/calendars', description: 'Events from your calendars.' },
  {
    label: 'Nextcloud',
    path: '/data-sources/nextcloud',
    description: 'Events, birthdays and activity files from your Nextcloud.',
  },
]

const isAlwaysShown = (path: string): boolean =>
  (MENU_ALWAYS_SHOWN as readonly string[]).includes(path) || path.startsWith('/admin/')

type MenuLink = { href: string } | { path: string }

const linkPath = (link: MenuLink): string => ('href' in link ? link.href : link.path)

export const isPageHidden = (path: string, hidden: readonly string[]): boolean =>
  !isAlwaysShown(path) && hidden.includes(path)

export const visibleLinks = <T extends MenuLink>(links: readonly T[], hidden: readonly string[]): T[] =>
  links.filter((link) => !isPageHidden(linkPath(link), hidden))

export interface MenuSwitch {
  path: string
  label: string
  description: string
  hideable: boolean
  pinnable: boolean
}

export interface MenuSwitchGroup {
  id: string
  label: string
  switches: MenuSwitch[]
}

const toSwitches = (links: readonly NavLink[], isAdmin: boolean): MenuSwitch[] =>
  links
    .filter((link) => !isAlwaysShown(link.href) || (isAdmin && link.adminOnly))
    .map((link) => ({
      description: link.description ?? '',
      hideable: !isAlwaysShown(link.href),
      label: link.label,
      path: link.href,
      pinnable: PINNABLE_MENU_PATHS.includes(link.href),
    }))

/** The pages the Settings → Menu section has a row for, grouped as the menus show them. */
export const menuSwitches = (isAdmin: boolean): MenuSwitchGroup[] => [
  { id: 'main', label: 'Main', switches: toSwitches(NAV_TOP_LINKS, isAdmin) },
  ...NAV_SECTIONS.map((s) => ({ id: s.id, label: s.label, switches: toSwitches(s.links, isAdmin) })),
  { id: 'app', label: 'Only in the Android app', switches: toSwitches(APP_ONLY_LINKS, isAdmin) },
]

/** `hidden` with `path` added or removed, keeping every other entry (unknown paths included). */
export const toggleHiddenPage = (hidden: readonly string[], path: string, show: boolean): string[] =>
  show ? hidden.filter((p) => p !== path) : hidden.includes(path) ? [...hidden] : [...hidden, path]

/** How many pins count towards the limit; a hidden page's pin does, a path no longer in the menu does not. */
export const countPinnedPages = (pinned: readonly string[]): number => keepPinnableMenuPaths(pinned).length

export const isPinLimitReached = (pinned: readonly string[]): boolean =>
  countPinnedPages(pinned) >= MAX_PINNED_PAGES

/** `pinned` with `path` added last or removed, without the paths no menu has any more. */
export const togglePinnedPage = (pinned: readonly string[], path: string): string[] => {
  const kept = keepPinnableMenuPaths(pinned)
  return kept.includes(path) ? kept.filter((p) => p !== path) : [...kept, path]
}

const OTHER_PAGE_TITLES = [
  { href: '/shared-dashboards', label: 'Dashboards' },
  { href: '/recipe-sites', label: 'Recipe sites' },
  { href: '/settings', label: 'Settings' },
  { href: '/notifications', label: 'Notifications' },
  { href: '/strength/live', label: 'Strength session' },
  { href: '/strength/log', label: 'Strength session' },
  { href: '/strength/hold', label: 'Hold timer' },
  { href: '/strength/session', label: 'Strength session' },
  { href: '/strength/plan', label: 'Strength plan' },
  { href: '/metric', label: 'Metric types' },
  { href: '/detail', label: 'Activity' },
  { href: '/detail/metric', label: 'Metric types' },
  { href: '/detail/productivity', label: 'Screen time' },
  { href: '/detail/media', label: 'Media' },
  { href: '/activity-type', label: 'Activity types' },
  { href: '/meal-type', label: 'Meals' },
  { href: '/food-items', label: 'Food items' },
  { href: '/reports/add', label: 'Add lab report' },
  { href: '/reports/import', label: 'Import lab results' },
  { href: '/sleep', label: 'Sleep' },
  { href: '/authorize_interaction', label: 'Open a link' },
  { href: '/tags', label: 'Tag' },
  { href: '/data-sources/import/cronometer', label: 'Import from Cronometer' },
  { href: '/fitness/edit', label: 'Edit scorecard' },
  { href: '/fitness/test', label: 'Fitness test' },
  { href: '/media/kinds', label: 'Sort artists by kind' },
  { href: '/journal/tags', label: 'Journal tags' },
  { href: '/admin/users', label: 'Users' },
  HELP_LINK,
  { href: '/changelog', label: "What's new" },
  { href: '/blog', label: 'Blog' },
  { href: '/privacy', label: 'Privacy policy' },
  { href: '/terms', label: 'Terms of service' },
  { href: '/login', label: 'Login' },
  { href: '/signup', label: 'Sign up' },
  { href: '/recover-request', label: 'Recover your account' },
  { href: '/recover', label: 'Recover your account' },
  { href: '/verify-email', label: 'Confirm email' },
]

const SHARED_PAGE_TITLES: [RegExp, string][] = [
  [/^\/u\/[^/]+$/, 'Profile'],
  [/^\/u\/[^/]+\/articles$/, 'Articles'],
  [/^\/u\/[^/]+\/posts\/[^/]+$/, 'Post'],
  [/^\/u\/[^/]+\/[^/]+$/, 'Shared page'],
]

const PAGE_TITLES: { href: string; title: string }[] = [
  ...NAV_TOP_LINKS,
  ...NAV_SECTIONS.flatMap((s) => s.links),
  ...DATA_SOURCE_LINKS.filter((l) => l.path !== '/data-sources').map((l) => ({
    href: l.path,
    label: l.label,
  })),
  ...APP_ONLY_LINKS,
  ...OTHER_PAGE_TITLES,
].map((l) => ({ href: l.href, title: l.label }))

/** The current page's name for the narrow top bar: the nav label of the route or its parent section. */
export const pageTitleForPath = (url: string): string => {
  const path = menuPath(url)
  const exact = PAGE_TITLES.find((p) => p.href === path)
  if (exact) return exact.title
  const section = PAGE_TITLES.filter((p) => p.href !== '/' && path.startsWith(`${p.href}/`)).sort(
    (a, b) => b.href.length - a.href.length,
  )[0]
  return section?.title ?? SHARED_PAGE_TITLES.find(([pattern]) => pattern.test(path))?.[1] ?? 'Aurboda'
}

const MENU_PATHS = [...NAV_TOP_LINKS, ...NAV_SECTIONS.flatMap((s) => s.links)].map((l) => l.href)

/** Pages in no menu that are still no sub-page: alternative addresses and tabs of a menu page. */
const OTHER_TOP_LEVEL_PATHS = [
  '/settings',
  '/notifications',
  '/shared-dashboards',
  '/data-sources/import',
  '/strength/progress',
  '/strength/exercises',
  '/strength/workouts',
  '/strength/muscles',
]

/** Sub-pages whose parent is not simply the menu page their address starts with; the first match wins. */
const PARENT_RULES: [RegExp, string][] = [
  [/^\/detail\/metric\/.+$/, '/metric-types'],
  [/^\/detail\/.+$/, '/timeline'],
  [/^\/metric\/.+$/, '/metric-types'],
  [/^(\/activity-type\/[^/]+)\/.+$/, '$1'],
  [/^\/activity-type\/.+$/, '/activity-types'],
  [/^\/meal-type\/.+$/, '/meals'],
  [/^(\/meals\/[^/]+)\/add$/, '$1'],
  [/^(\/check-ins\/[^/]+)\/edit$/, '$1'],
  [/^(\/data-sources\/import)\/.+$/, '$1'],
  [/^(\/fitness)\/test\/.+$/, '$1/edit'],
  [/^\/strength\/hold$/, '/fitness'],
  [/^(\/admin\/users)\/.+$/, '$1'],
  [/^\/recipe-sites$/, '/meals'],
  [/^\/food-items$/, '/meals'],
  [/^(\/food-items)\/.+$/, '$1'],
  [/^\/audit-log$/, '/settings'],
  [/^(\/settings)\/.+$/, '$1'],
  [/^\/sleep$/, '/'],
]

const isOwnDashboard = (path: string, username: string | undefined): boolean => {
  const [, owner, slug] = /^\/u\/([^/]+)\/([^/]+)$/.exec(path) ?? []
  if (!username || !slug || slug === 'articles') return false
  try {
    return decodeURIComponent(owner) === username
  } catch {
    return false
  }
}

/** The page the narrow top bar's back control leads to without in-app history; null for a top-level page. */
export const parentPathFor = (url: string, username?: string): string | null => {
  const path = menuPath(url)
  if (isOwnDashboard(path, username)) return '/dashboards'
  if (MENU_PATHS.includes(path) || OTHER_TOP_LEVEL_PATHS.includes(path) || isPublicPage(path)) return null
  const rule = PARENT_RULES.find(([pattern]) => pattern.test(path))
  if (rule) return path.replace(rule[0], rule[1])
  return (
    MENU_PATHS.filter((p) => p !== '/' && path.startsWith(`${p}/`)).sort((a, b) => b.length - a.length)[0] ??
    null
  )
}
