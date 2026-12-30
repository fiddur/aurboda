import { APP_SCREENS, connectableSources } from '@aurboda/api-spec'
import { readFileSync } from 'node:fs'
import { exec } from 'preact-iso/router'
import { describe, expect, test } from 'vitest'

import { shouldShowNav } from '../shell'
import {
  APP_ONLY_LINKS,
  bottomBarLinks,
  countPinnedPages,
  CUSTOMIZE_MENU_LINK,
  DATA_SOURCE_LINKS,
  HELP_LINK,
  isLinkActive,
  isPinLimitReached,
  marksSection,
  MENU_ALWAYS_SHOWN,
  MENU_PAGE_LINKS,
  menuEntries,
  menuPath,
  menuSwitches,
  NAV_SECTIONS,
  NAV_TOP_LINKS,
  type NavSectionId,
  NOTIFICATIONS_LINK,
  pageTitleForPath,
  parentPathFor,
  parseOpenSections,
  pinnedLinks,
  sectionForUrl,
  SETTINGS_LINK,
  toggleHiddenPage,
  togglePinnedPage,
  toggleSection,
  visibleLinks,
  visibleSections,
  withSectionOpen,
} from './nav-links'

const sectionLinks = (id: NavSectionId) => NAV_SECTIONS.find((s) => s.id === id)?.links ?? []

describe('NAV_TOP_LINKS and NAV_SECTIONS', () => {
  test('put Home and Add on top and five sections below', () => {
    expect(NAV_TOP_LINKS.map((l) => l.href)).toEqual(['/', '/add'])
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual(['Log', 'Training', 'Explore', 'Sharing', 'Setup'])
  })

  test('list Strength first under Training', () => {
    expect(sectionLinks('training').map((l) => l.href)).toEqual([
      '/strength',
      '/fitness',
      '/training-load',
      '/routes',
      '/segments',
    ])
  })

  test('list Data sources once, as one link, with Admin last and admin-only', () => {
    const setup = sectionLinks('setup')
    expect(setup.map((l) => l.href)).toEqual([
      '/data-sources',
      '/activity-types',
      '/metric-types',
      '/screentime-categories',
      '/deduction-rules',
      '/reminders',
      '/admin',
    ])
    expect(setup.at(-1)?.adminOnly).toBe(true)
    expect(setup.find((l) => l.href === '/activity-types')?.label).toBe('Activity types')
  })

  test('MENU_PAGE_LINKS lists every page once, without Admin', () => {
    const hrefs = MENU_PAGE_LINKS.map((l) => l.href)
    expect(hrefs[0]).toBe('/')
    expect(hrefs).toContain('/strength')
    expect(hrefs).not.toContain('/admin')
    expect(new Set(hrefs).size).toBe(hrefs.length)
  })
})

describe('the icons of the menu', () => {
  test('are there for every link and section, and no two are the same', () => {
    const icons = [
      ...NAV_TOP_LINKS,
      ...NAV_SECTIONS.flatMap((s) => [s, ...s.links]),
      HELP_LINK,
      SETTINGS_LINK,
      NOTIFICATIONS_LINK,
      CUSTOMIZE_MENU_LINK,
      ...APP_ONLY_LINKS,
      ...APP_SCREENS,
    ].map((entry) => entry.icon)
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(icons.length)
  })
})

describe('pinnedLinks', () => {
  const hrefs = (pinned: string[], hidden: string[] = [], isAdmin = false) =>
    pinnedLinks(pinned, hidden, isAdmin).map((l) => l.href)

  test('shows the pages in the order they were pinned, with their icons', () => {
    expect(pinnedLinks(['/strength', '/meals'], [], false)).toMatchObject([
      { href: '/strength', icon: '💪', label: 'Strength' },
      { href: '/meals', icon: '🍽️', label: 'Meals' },
    ])
  })

  test('leaves out hidden, unknown and repeated pages, and ones no section has', () => {
    expect(hrefs(['/meals', '/feed', '/no-such-page', '/feed', '/add', '/settings'], ['/meals'])).toEqual([
      '/feed',
    ])
  })

  test('shows an admin page to admins only', () => {
    expect(hrefs(['/admin', '/meals'])).toEqual(['/meals'])
    expect(hrefs(['/admin', '/meals'], [], true)).toEqual(['/admin', '/meals'])
  })
})

describe('bottomBarLinks', () => {
  const paths = (pinned: string[], hidden: string[] = [], isAdmin = false) =>
    bottomBarLinks(pinned, hidden, isAdmin).map((l) => l.href)

  test('are the Timeline and Strength without pins', () => {
    expect(paths([])).toEqual(['/timeline', '/strength'])
  })

  test('have the first pinned page second, never the Timeline twice', () => {
    expect(paths(['/goals', '/strength'])).toEqual(['/timeline', '/goals'])
    expect(paths(['/timeline', '/places'])).toEqual(['/timeline', '/places'])
    expect(paths(['/timeline'])).toEqual(['/timeline', '/strength'])
  })

  test('take the next ones in the place of hidden pages', () => {
    expect(paths(['/goals', '/places'], ['/goals'])).toEqual(['/timeline', '/places'])
    expect(paths(['/goals'], ['/timeline'])).toEqual(['/goals', '/strength'])
    expect(paths([], ['/timeline', '/strength'])).toEqual(['/meals', '/feed'])
  })

  test('are fewer when nothing is left', () => {
    expect(paths([], ['/strength', '/meals', '/feed'])).toEqual(['/timeline'])
    expect(paths([], ['/timeline', '/strength', '/meals', '/feed'])).toEqual([])
  })

  test('hold a pinned Admin for admins only', () => {
    expect(paths(['/admin'], [], true)).toEqual(['/timeline', '/admin'])
    expect(paths(['/admin'])).toEqual(['/timeline', '/strength'])
  })
})

describe('menuEntries', () => {
  const entries = (hidden: string[], pinned: string[] = [], isAdmin = false) =>
    menuEntries(visibleSections(hidden, isAdmin), pinnedLinks(pinned, hidden, isAdmin)).map((e) =>
      e.kind === 'section' ? e.section.id : e.link.href,
    )
  const all = NAV_SECTIONS.map((s) => s.id)

  test('are the sections while each has more than one page', () => {
    expect(entries([])).toEqual(all)
    expect(entries(['/feed'])).toEqual(all)
  })

  test('have the link of the only page left in place of its section, with its icon', () => {
    const hidden = ['/feed', '/challenges']
    expect(entries(hidden)).toEqual(['log', 'training', 'explore', '/dashboards', 'setup'])
    expect(menuEntries(visibleSections(hidden, false), [])[3]).toMatchObject({
      kind: 'link',
      link: { icon: '🖼️', label: 'Dashboards' },
    })
  })

  test('leave out the only page left when it shows pinned, and a section with none', () => {
    expect(entries(['/feed', '/challenges'], ['/dashboards'])).toEqual([
      'log',
      'training',
      'explore',
      'setup',
    ])
    expect(entries([], ['/dashboards'])).toEqual(all)
    expect(menuEntries([{ ...NAV_SECTIONS[0], links: [] }], [])).toEqual([])
  })

  test('have the admin page alone for an admin who hid the rest of its section', () => {
    const setup = sectionLinks('setup').map((l) => l.href)
    expect(entries(setup, [], true).at(-1)).toBe('/admin')
    expect(entries(setup).at(-1)).toBe('sharing')
  })
})

describe('marksSection', () => {
  const log = NAV_SECTIONS[0]

  test('marks the section of the current page, unless the page shows pinned', () => {
    expect(marksSection(log, [], '/meals/m1')).toBe(true)
    expect(marksSection(log, pinnedLinks(['/feed'], [], false), '/meals/m1')).toBe(true)
    expect(marksSection(log, pinnedLinks(['/meals'], [], false), '/meals/m1')).toBe(false)
    expect(marksSection(log, [], '/feed')).toBe(false)
  })
})

describe('togglePinnedPage and the limit', () => {
  const six = ['/meals', '/strength', '/feed', '/goals', '/chart', '/data']

  test('adds a page last and removes one in place', () => {
    expect(togglePinnedPage(['/meals'], '/feed')).toEqual(['/meals', '/feed'])
    expect(togglePinnedPage(['/meals', '/feed', '/goals'], '/feed')).toEqual(['/meals', '/goals'])
  })

  test('drops a path no menu has, which does not count either', () => {
    expect(togglePinnedPage(['/no-such-page', '/meals'], '/feed')).toEqual(['/meals', '/feed'])
    expect(countPinnedPages(['/no-such-page', '/meals'])).toBe(1)
  })

  test('is reached at six', () => {
    expect(isPinLimitReached(six.slice(1))).toBe(false)
    expect(isPinLimitReached(six)).toBe(true)
  })
})

describe('menuPath', () => {
  test('strips the query, the hash and a trailing slash', () => {
    expect(menuPath('/meals/?a=1#b')).toBe('/meals')
    expect(menuPath('/')).toBe('/')
    expect(menuPath('')).toBe('/')
    expect(menuPath('/?x=1')).toBe('/')
  })
})

describe('isLinkActive', () => {
  test('matches the page and the pages under it', () => {
    expect(isLinkActive('/meals', '/meals')).toBe(true)
    expect(isLinkActive('/meals', '/meals/123')).toBe(true)
    expect(isLinkActive('/meals', '/meals/?date=1')).toBe(true)
    expect(isLinkActive('/data-sources', '/data-sources/oura')).toBe(true)
    expect(isLinkActive('/admin', '/admin/users')).toBe(true)
  })

  test('does not match a path that only shares a prefix', () => {
    expect(isLinkActive('/meals', '/mealsandmore')).toBe(false)
    expect(isLinkActive('/data', '/data-sources')).toBe(false)
  })

  test('matches Home only exactly', () => {
    expect(isLinkActive('/', '/')).toBe(true)
    expect(isLinkActive('/', '/?x=1')).toBe(true)
    expect(isLinkActive('/', '/meals')).toBe(false)
  })

  test('counts the Help & support tabs as Help & support', () => {
    expect(isLinkActive('/help', '/changelog')).toBe(true)
    expect(isLinkActive('/help', '/changelog?before=2026-11-01&embed=1')).toBe(true)
    expect(isLinkActive('/help', '/blog')).toBe(true)
    expect(isLinkActive('/help', '/blog/a-post')).toBe(true)
    expect(isLinkActive('/help', '/blogroll')).toBe(false)
  })

  test('counts a metric and its measurements as Metric types', () => {
    expect(isLinkActive('/metric-types', '/metric/weight?date=2026-05-03')).toBe(true)
    expect(isLinkActive('/metric-types', '/detail/metric/2026-05-03T14%3A30%3A00.000Z%7Cweight')).toBe(true)
    expect(isLinkActive('/metric-types', '/metrics')).toBe(false)
    expect(isLinkActive('/metric-types', '/detail/activity/abc')).toBe(false)
  })

  test('counts an activity type and its sub-pages as Activity types', () => {
    expect(isLinkActive('/activity-types', '/activity-type/sauna')).toBe(true)
    expect(isLinkActive('/activity-types', '/activity-type/strength/muscle/exercises/chest')).toBe(true)
    expect(isLinkActive('/activity-types', '/metric-types')).toBe(false)
  })

  test('counts the shared dashboards as Dashboards', () => {
    expect(isLinkActive('/dashboards', '/shared-dashboards')).toBe(true)
    expect(isLinkActive('/dashboards', '/shared-dashboards/abc')).toBe(true)
    expect(isLinkActive('/dashboards', '/shared-dashboardsx')).toBe(false)
  })
})

describe('sectionForUrl', () => {
  test('finds the section of a page and of the pages under it', () => {
    expect(sectionForUrl('/journal')).toBe('log')
    expect(sectionForUrl('/strength/live')).toBe('training')
    expect(sectionForUrl('/correlations?x=1')).toBe('explore')
    expect(sectionForUrl('/shared-dashboards')).toBe('sharing')
    expect(sectionForUrl('/data-sources/oura')).toBe('setup')
    expect(sectionForUrl('/admin/users/maja')).toBe('setup')
    expect(sectionForUrl('/metric/weight')).toBe('setup')
  })

  test('is undefined for the top links and pages outside the sections', () => {
    expect(sectionForUrl('/')).toBeUndefined()
    expect(sectionForUrl('/add')).toBeUndefined()
    expect(sectionForUrl('/settings')).toBeUndefined()
  })
})

describe('visibleSections', () => {
  test('shows every section, without Admin for a non-admin', () => {
    const sections = visibleSections([], false)
    expect(sections).toHaveLength(NAV_SECTIONS.length)
    expect(sections.at(-1)?.links.map((l) => l.href)).not.toContain('/admin')
  })

  test('shows Admin to an admin, even when hidden', () => {
    const setup = visibleSections(['/admin'], true).find((s) => s.id === 'setup')
    expect(setup?.links.map((l) => l.href)).toContain('/admin')
  })

  test('leaves out hidden links', () => {
    const log = visibleSections(['/meals'], false).find((s) => s.id === 'log')
    expect(log?.links.map((l) => l.href)).toEqual(['/journal', '/check-ins', '/tests', '/reports', '/people'])
  })

  test('drops a section with no visible links', () => {
    const hidden = sectionLinks('sharing').map((l) => l.href)
    expect(visibleSections(hidden, false).map((s) => s.id)).not.toContain('sharing')
    const setup = sectionLinks('setup').map((l) => l.href)
    expect(visibleSections(setup, false).map((s) => s.id)).not.toContain('setup')
    expect(visibleSections(setup, true).map((s) => s.id)).toContain('setup')
  })
})

describe('parseOpenSections', () => {
  test('reads a stored list of section ids', () => {
    expect(parseOpenSections('["log","setup"]')).toEqual(['log', 'setup'])
  })

  test('returns nothing for missing or malformed values', () => {
    expect(parseOpenSections(null)).toEqual([])
    expect(parseOpenSections('')).toEqual([])
    expect(parseOpenSections('not json')).toEqual([])
    expect(parseOpenSections('{"log":true}')).toEqual([])
    expect(parseOpenSections('"log"')).toEqual([])
  })

  test('keeps only known ids, once each', () => {
    expect(parseOpenSections('["log","nope",3,null,"log","sharing"]')).toEqual(['log', 'sharing'])
  })
})

describe('withSectionOpen and toggleSection', () => {
  test('withSectionOpen adds a section once', () => {
    expect(withSectionOpen([], 'log')).toEqual(['log'])
    expect(withSectionOpen(['log'], 'log')).toEqual(['log'])
    expect(withSectionOpen(['log'], 'setup')).toEqual(['log', 'setup'])
  })

  test('toggleSection opens and closes a section', () => {
    const open = toggleSection(['log'], 'setup')
    expect(open).toEqual(['log', 'setup'])
    expect(toggleSection(open, 'log')).toEqual(['setup'])
  })

  test('returns new arrays', () => {
    const open: NavSectionId[] = ['log']
    expect(withSectionOpen(open, 'log')).not.toBe(open)
    expect(toggleSection(open, 'setup')).not.toBe(open)
  })
})

describe('pageTitleForPath', () => {
  test('uses the nav label of the current route', () => {
    expect(pageTitleForPath('/')).toBe('Home')
    expect(pageTitleForPath('/timeline')).toBe('Timeline')
    expect(pageTitleForPath('/correlations')).toBe('Analyze')
    expect(pageTitleForPath('/training-load')).toBe('Training load')
    expect(pageTitleForPath('/segments')).toBe('Segments')
    expect(pageTitleForPath('/dashboards')).toBe('Dashboards')
    expect(pageTitleForPath('/shared-dashboards')).toBe('Dashboards')
    expect(pageTitleForPath('/data-sources/oura')).toBe('Oura Ring')
    expect(pageTitleForPath('/data-sources/gravl')).toBe('Gravl')
    expect(pageTitleForPath('/data-sources/dropbox')).toBe('Dropbox')
    expect(pageTitleForPath('/data-sources/withings')).toBe('Withings')
    expect(pageTitleForPath('/data-sources/wahoo')).toBe('Wahoo')
    expect(pageTitleForPath('/add')).toBe('Add')
    expect(pageTitleForPath('/strength')).toBe('Strength')
    expect(pageTitleForPath('/activity-types')).toBe('Activity types')
    expect(pageTitleForPath('/data-sources')).toBe('Data sources')
    expect(pageTitleForPath('/admin')).toBe('Admin')
  })

  test('names pages that are not in the nav', () => {
    expect(pageTitleForPath('/settings')).toBe('Settings')
    expect(pageTitleForPath('/help')).toBe('Help & support')
    expect(pageTitleForPath('/reminders')).toBe('Reminders')
    expect(pageTitleForPath('/audit-log')).toBe('Audit log')
    expect(pageTitleForPath('/recipe-sites')).toBe('Recipe sites')
  })

  test('names an artist page Media', () => {
    expect(pageTitleForPath('/media')).toBe('Media')
    expect(pageTitleForPath('/media/artist/AB%2FCD?period=30d')).toBe('Media')
  })

  test('ignores the query string, hash and a trailing slash', () => {
    expect(pageTitleForPath('/timeline?date=2026-11-01')).toBe('Timeline')
    expect(pageTitleForPath('/goals#weekly')).toBe('Goals')
    expect(pageTitleForPath('/meals/')).toBe('Meals')
  })

  test('falls back to the parent section for nested routes', () => {
    expect(pageTitleForPath('/reports/abc')).toBe('Reports')
    expect(pageTitleForPath('/meals/123')).toBe('Meals')
    expect(pageTitleForPath('/meals/share?url=https%3A%2F%2Fa.example%2Fb')).toBe('Meals')
    expect(pageTitleForPath('/segments/123')).toBe('Segments')
    expect(pageTitleForPath('/check-ins/abc/edit')).toBe('Check-ins')
    expect(pageTitleForPath('/people/abc')).toBe('People')
    expect(pageTitleForPath('/data-sources/unknown')).toBe('Data sources')
    expect(pageTitleForPath('/admin/users/maja')).toBe('Users')
    expect(pageTitleForPath('/metric/weight?date=2026-05-03')).toBe('Metric types')
    expect(pageTitleForPath('/detail/metric/2026-05-03T14%3A30%3A00.000Z%7Cweight')).toBe('Metric types')
    expect(pageTitleForPath('/activity-type/sauna/item/kind/dry')).toBe('Activity types')
    expect(pageTitleForPath('/strength/live')).toBe('Strength session')
    expect(pageTitleForPath('/strength/log')).toBe('Strength session')
    expect(pageTitleForPath('/strength/session/abc')).toBe('Strength session')
    expect(pageTitleForPath('/strength/plan/new')).toBe('Strength plan')
    expect(pageTitleForPath('/strength/plan/abc')).toBe('Strength plan')
    expect(pageTitleForPath('/strength/workouts')).toBe('Strength')
    expect(pageTitleForPath('/strength/progress')).toBe('Strength')
    expect(pageTitleForPath('/strength/exercises')).toBe('Strength')
    expect(pageTitleForPath('/strength/muscles')).toBe('Strength')
  })

  test('falls back to Aurboda for unknown routes', () => {
    expect(pageTitleForPath('/no-such-page')).toBe('Aurboda')
    expect(pageTitleForPath('/mealsandmore')).toBe('Aurboda')
  })

  test('names the pages outside the menu', () => {
    expect(pageTitleForPath('/detail/activity/abc')).toBe('Activity')
    expect(pageTitleForPath('/detail/productivity/abc')).toBe('Screen time')
    expect(pageTitleForPath('/detail/media/abc')).toBe('Media')
    expect(pageTitleForPath('/sleep')).toBe('Sleep')
    expect(pageTitleForPath('/food-items/abc')).toBe('Food items')
    expect(pageTitleForPath('/meal-type/lunch')).toBe('Meals')
    expect(pageTitleForPath('/reports/add')).toBe('Add lab report')
    expect(pageTitleForPath('/media/kinds')).toBe('Sort artists by kind')
    expect(pageTitleForPath('/journal/tags')).toBe('Journal tags')
    expect(pageTitleForPath('/fitness/edit')).toBe('Edit scorecard')
    expect(pageTitleForPath('/fitness/test/new')).toBe('Fitness test')
    expect(pageTitleForPath('/data-sources/import')).toBe('Data sources')
    expect(pageTitleForPath('/data-sources/import/strava')).toBe('Data sources')
    expect(pageTitleForPath('/data-sources/import/cronometer')).toBe('Import from Cronometer')
    expect(pageTitleForPath('/changelog?before=2026-11-01')).toBe("What's new")
  })

  test('names the shared pages by their kind', () => {
    expect(pageTitleForPath('/u/maja')).toBe('Profile')
    expect(pageTitleForPath('/u/maja/articles')).toBe('Articles')
    expect(pageTitleForPath('/u/maja/posts/p1')).toBe('Post')
    expect(pageTitleForPath('/u/maja/training')).toBe('Shared page')
  })
})

describe('parentPathFor', () => {
  test.each([
    ['/detail/metric/2026-05-03T14%3A30%3A00.000Z%7Cweight', '/metric-types'],
    ['/detail/activity/abc', '/timeline'],
    ['/detail/media/abc', '/timeline'],
    ['/metric/weight', '/metric-types'],
    ['/activity-type/sauna', '/activity-types'],
    ['/activity-type/sauna/item/kind/dry', '/activity-type/sauna'],
    ['/activity-type/a%2Fb/muscle/exercises/chest', '/activity-type/a%2Fb'],
    ['/activity-type/strength/strength-score/exercises', '/activity-type/strength'],
    ['/meal-type/lunch', '/meals'],
    ['/meals/m1', '/meals'],
    ['/meals/m1/add', '/meals/m1'],
    ['/meals/share', '/meals'],
    ['/strength/session/s1/summary', '/strength'],
    ['/strength/session/s1', '/strength'],
    ['/strength/live', '/strength'],
    ['/strength/log', '/strength'],
    ['/strength/hold', '/fitness'],
    ['/strength/plan/new', '/strength'],
    ['/strength/plan/p1', '/strength'],
    ['/check-ins/new', '/check-ins'],
    ['/check-ins/c1', '/check-ins'],
    ['/check-ins/c1/edit', '/check-ins/c1'],
    ['/data-sources/oura', '/data-sources'],
    ['/data-sources/import/strava', '/data-sources/import'],
    ['/data-sources/import/cronometer', '/data-sources/import'],
    ['/admin/users', '/admin'],
    ['/admin/users/maja', '/admin/users'],
    ['/recipe-sites', '/meals'],
    ['/food-items', '/meals'],
    ['/food-items/f1', '/food-items'],
    ['/reports/add', '/reports'],
    ['/media/artist/AB%2FCD', '/media'],
    ['/challenges/joined/c1', '/challenges'],
    ['/journal/tags', '/journal'],
    ['/fitness/edit', '/fitness'],
    ['/fitness/test/new', '/fitness/edit'],
    ['/audit-log', '/settings'],
    ['/sleep', '/'],
  ])('%s is under %s', (path, parent) => {
    expect(parentPathFor(path)).toBe(parent)
  })

  test('ignores the query string, hash and a trailing slash', () => {
    expect(parentPathFor('/meals/m1/add/?date=2026-11-01')).toBe('/meals/m1')
    expect(parentPathFor('/metric/weight?date=2026-05-03#measurements')).toBe('/metric-types')
    expect(parentPathFor('/activity-type/sauna/')).toBe('/activity-types')
    expect(parentPathFor('/meals/?date=2026-11-01')).toBeNull()
  })

  test.each([
    '/',
    '/meals',
    '/routes',
    '/segments',
    '/fitness',
    '/admin',
    '/shared-dashboards',
    '/data-sources/import',
    '/settings',
    '/notifications',
    '/strength/progress',
    '/strength/exercises',
    '/strength/workouts',
    '/help',
    '/changelog',
    '/blog',
    '/login',
    '/signup',
    '/challenges/join',
    '/tags/running',
    '/u/maja',
    '/no-such-page',
    '/mealsandmore',
  ])('%s has no parent', (path) => {
    expect(parentPathFor(path, 'maja')).toBeNull()
  })

  test('puts only your own dashboard under Dashboards', () => {
    expect(parentPathFor('/u/maja/training', 'maja')).toBe('/dashboards')
    expect(parentPathFor('/u/maja%20b/training?period=2026-W01', 'maja b')).toBe('/dashboards')
    expect(parentPathFor('/u/fredrik/training', 'maja')).toBeNull()
    expect(parentPathFor('/u/maja/training')).toBeNull()
    expect(parentPathFor('/u/maja/articles', 'maja')).toBeNull()
    expect(parentPathFor('/u/maja/posts/p1', 'maja')).toBeNull()
    expect(parentPathFor('/u/%/training', 'maja')).toBeNull()
  })
})

describe('the routes in index.tsx', () => {
  const source = readFileSync(new URL('../index.tsx', import.meta.url), 'utf8')
  const patterns = [...source.matchAll(/<Route path="([^"]+)"/g)].map(([, path]) => path)
  const shown = patterns
    .map((pattern) => pattern.replaceAll(/:\w+/g, 'maja'))
    .filter((path) => shouldShowNav(path, true))
  const menuPaths = [...NAV_TOP_LINKS, ...NAV_SECTIONS.flatMap((s) => s.links)].map((l) => l.href)

  /** Pages outside the menu that have no way back but the menu. A new sub-page belongs in `parentPathFor`. */
  const WITHOUT_PARENT = [
    '/authorize_interaction',
    '/blog',
    '/challenges/join',
    '/changelog',
    '/data-sources/import',
    '/help',
    '/login',
    '/login/oidc',
    '/notifications',
    '/privacy',
    '/recover',
    '/recover-request',
    '/settings',
    '/shared-dashboards',
    '/signup',
    '/signup/oidc',
    '/strength/exercises',
    '/strength/muscles',
    '/strength/progress',
    '/strength/workouts',
    '/tags/maja',
    '/terms',
    '/u/maja',
    '/u/maja/articles',
    '/u/maja/posts/maja',
    '/verify-email',
  ]

  test('are found', () => {
    expect(patterns.length).toBeGreaterThan(100)
  })

  test('are each in the menu, under a parent, or listed as having none', () => {
    const topLevel = shown.filter((path) => !menuPaths.includes(path) && !parentPathFor(path, 'maja'))
    expect(topLevel.toSorted()).toEqual(WITHOUT_PARENT)
  })

  test('have a parent that is a route itself', () => {
    const missing = shown
      .map((path) => parentPathFor(path, 'maja'))
      .filter((parent) => parent !== null && !patterns.some((p) => exec(parent, p)))
    expect(missing).toEqual([])
  })

  test('each have a title', () => {
    expect(shown.filter((path) => pageTitleForPath(path) === 'Aurboda')).toEqual([])
  })
})

describe('DATA_SOURCE_LINKS', () => {
  test('lists every card on the Data Sources overview that has its own page, in the same order', () => {
    const cardPaths = connectableSources.map((source) => source.path).filter((p) => p.startsWith('/'))
    const linkPaths = DATA_SOURCE_LINKS.map((l) => l.path).filter((p) => p !== '/data-sources')

    expect(cardPaths.length).toBeGreaterThan(0)
    expect(linkPaths).toEqual(cardPaths)
  })
})

describe('visibleLinks', () => {
  test('leaves out the hidden pages of an href list', () => {
    const shown = visibleLinks(MENU_PAGE_LINKS, ['/meals', '/chart']).map((l) => l.href)
    expect(shown).not.toContain('/meals')
    expect(shown).not.toContain('/chart')
    expect(shown).toContain('/goals')
    expect(shown).toHaveLength(MENU_PAGE_LINKS.length - 2)
  })

  test('leaves out the hidden pages of a path list', () => {
    const shown = visibleLinks(DATA_SOURCE_LINKS, ['/data-sources', '/data-sources/oura']).map((l) => l.path)
    expect(shown).not.toContain('/data-sources')
    expect(shown).not.toContain('/data-sources/oura')
    expect(shown).toHaveLength(DATA_SOURCE_LINKS.length - 2)
  })

  test('an unknown path in the hidden list changes nothing', () => {
    expect(visibleLinks(MENU_PAGE_LINKS, ['/no-such-page'])).toEqual(MENU_PAGE_LINKS)
  })

  test('a protected path in the hidden list is ignored', () => {
    const links = [
      { href: '/', label: 'Home' },
      { href: '/settings', label: 'Settings' },
      { href: '/help', label: 'Help' },
      { href: '/notifications', label: 'Notifications' },
      { href: '/admin', label: 'Admin' },
      { href: '/admin/users', label: 'Users' },
    ]
    expect(visibleLinks(links, [...MENU_ALWAYS_SHOWN, '/admin/users'])).toEqual(links)
  })

  test('hiding every child empties a group', () => {
    const sharing = sectionLinks('sharing')
    expect(
      visibleLinks(
        sharing,
        sharing.map((l) => l.href),
      ),
    ).toEqual([])
  })
})

describe('menuSwitches', () => {
  const groups = menuSwitches(false)
  const paths = groups.flatMap((g) => g.switches.map((s) => s.path))

  test('groups the switches as the menus show them', () => {
    expect(groups.map((g) => g.label)).toEqual([
      'Main',
      'Log',
      'Training',
      'Explore',
      'Sharing',
      'Setup',
      'Only in the Android app',
    ])
    expect(groups.map((g) => g.id)).toEqual(['main', 'log', 'training', 'explore', 'sharing', 'setup', 'app'])
    expect(groups[0]?.switches.map((s) => s.path)).toEqual(['/add'])
    expect(groups[4]?.switches.map((s) => s.path)).toEqual(['/feed', '/dashboards', '/challenges'])
    expect(groups[5]?.switches.map((s) => s.path)).toEqual([
      '/data-sources',
      '/activity-types',
      '/metric-types',
      '/screentime-categories',
      '/deduction-rules',
      '/reminders',
    ])
  })

  test('offers no switch for the single data sources', () => {
    expect(paths.filter((p) => p.startsWith('/data-sources/'))).toEqual([])
  })

  test('offers no switch for the never-hidden pages', () => {
    for (const path of MENU_ALWAYS_SHOWN) expect(paths).not.toContain(path)
    expect(groups.every((g) => g.switches.every((s) => s.hideable))).toBe(true)
  })

  test('gives an admin a row for Admin, to pin but not to hide', () => {
    const added = menuSwitches(true)
      .flatMap((g) => g.switches)
      .filter((s) => !paths.includes(s.path))
    expect(added).toMatchObject([{ hideable: false, path: '/admin', pinnable: true }])
  })

  test('offers Check-ins and People under Log, and Strength under Training', () => {
    expect(groups[1]?.switches.map((s) => s.path)).toContain('/check-ins')
    expect(groups[1]?.switches.map((s) => s.path)).toContain('/people')
    expect(groups[2]?.switches.map((s) => s.path)).toContain('/strength')
  })

  test('covers the Android-only More entries', () => {
    expect(paths).toContain('/audit-log')
  })

  test('gives every switch a description', () => {
    for (const s of groups.flatMap((g) => g.switches)) expect(s.description).not.toBe('')
    expect(groups[0]?.switches.find((s) => s.path === '/add')?.label).toBe('Add')
  })

  test('lists each page once', () => {
    expect(new Set(paths).size).toBe(paths.length)
  })
})

describe('toggleHiddenPage', () => {
  test('adds a page once and removes it again, keeping unknown paths', () => {
    const hidden = toggleHiddenPage(['/old-page'], '/meals', false)
    expect(hidden).toEqual(['/old-page', '/meals'])
    expect(toggleHiddenPage(hidden, '/meals', false)).toEqual(hidden)
    expect(toggleHiddenPage(hidden, '/meals', true)).toEqual(['/old-page'])
  })
})
