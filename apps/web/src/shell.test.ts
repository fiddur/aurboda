import { describe, expect, test } from 'vitest'

import {
  opensOnce,
  shouldShowBottomBar,
  shouldShowGuestBar,
  shouldShowNav,
  shouldShowOfflineNotice,
  shouldShowPlanBanner,
  shouldShowSiteFooter,
  staysWhenSignedOut,
} from './shell'

const GUEST_PAGES = [
  '/',
  '/login',
  '/signup',
  '/recover-request',
  '/recover',
  '/verify-email',
  '/login/oidc',
  '/signup/oidc',
  '/u/fiddur',
  '/u/fiddur/a3GVcs14D',
  '/u/fiddur/posts/abc',
  '/challenges/join',
  '/blog',
  '/tags/aurboda',
]

describe('shouldShowNav', () => {
  test('shows nav on app and legal routes regardless of auth', () => {
    for (const path of ['/dashboard', '/privacy', '/terms', '/help', '/challenges']) {
      expect(shouldShowNav(path, false)).toBe(true)
      expect(shouldShowNav(path, true)).toBe(true)
    }
  })

  test('hides nav on the welcome and public pages for anonymous visitors', () => {
    for (const path of GUEST_PAGES) expect(shouldShowNav(path, false)).toBe(false)
  })

  test('keeps nav on the welcome and public pages for logged-in users', () => {
    for (const path of GUEST_PAGES) expect(shouldShowNav(path, true)).toBe(true)
  })
})

describe('shouldShowBottomBar', () => {
  test.each(['/', '/timeline', '/strength', '/strength/workouts', '/strength/session/s1/summary', '/u/maja'])(
    'on %s for a signed-in user only',
    (path) => {
      expect(shouldShowBottomBar(path, true)).toBe(true)
      expect(shouldShowBottomBar(path, false)).toBe(false)
    },
  )

  test.each([
    '/strength/session/s1',
    '/strength/session/s1/',
    '/strength/live',
    '/strength/log',
    '/strength/hold',
    '/oauth/authorize',
    '/confirm/oidc',
  ])('not on %s', (path) => {
    expect(shouldShowBottomBar(path, true)).toBe(false)
  })
})

describe('shouldShowGuestBar', () => {
  test('shows on the welcome and public pages for anonymous visitors', () => {
    for (const path of GUEST_PAGES) expect(shouldShowGuestBar(path, false)).toBe(true)
  })

  test('never shows for a logged-in user', () => {
    for (const path of GUEST_PAGES) expect(shouldShowGuestBar(path, true)).toBe(false)
  })

  test('does not show on app and legal pages', () => {
    for (const path of ['/privacy', '/terms', '/challenges', '/timeline', '/settings']) {
      expect(shouldShowGuestBar(path, false)).toBe(false)
    }
  })

  test('is shown exactly where the nav is not', () => {
    for (const path of [...GUEST_PAGES, '/privacy', '/timeline']) {
      for (const loggedIn of [false, true]) {
        expect(shouldShowGuestBar(path, loggedIn)).toBe(!shouldShowNav(path, loggedIn))
      }
    }
  })
})

describe('shouldShowSiteFooter', () => {
  test('leaves the logged-out welcome page to render it in its own content', () => {
    expect(shouldShowSiteFooter('/', false)).toBe(false)
    expect(shouldShowSiteFooter('/', true)).toBe(true)
  })

  test('shows on login, signup and the public pages', () => {
    for (const path of ['/login', '/signup', '/u/fiddur', '/blog', '/privacy']) {
      expect(shouldShowSiteFooter(path, false)).toBe(true)
    }
  })
})

describe('shouldShowPlanBanner', () => {
  test('shows on app routes for a signed-in user only', () => {
    expect(shouldShowPlanBanner('/', true)).toBe(true)
    expect(shouldShowPlanBanner('/settings', true)).toBe(true)
    expect(shouldShowPlanBanner('/', false)).toBe(false)
  })

  test('hides on public share pages and the login and legal pages', () => {
    for (const path of [
      '/u/fiddur',
      '/u/fiddur/a3GVcs14D',
      '/blog',
      '/tags/aurboda',
      '/login',
      '/signup',
      '/privacy',
      '/terms',
      '/help',
      '/changelog',
    ]) {
      expect(shouldShowPlanBanner(path, true)).toBe(false)
    }
  })
})

describe.each([
  ['the MCP consent page', '/oauth/authorize'],
  ['the page that confirms with a provider', '/confirm/oidc'],
])('%s', (_label, path) => {
  test('stands alone, signed in or not', () => {
    for (const loggedIn of [false, true]) {
      expect(shouldShowNav(path, loggedIn)).toBe(false)
      expect(shouldShowGuestBar(path, loggedIn)).toBe(false)
      expect(shouldShowPlanBanner(path, loggedIn)).toBe(false)
      expect(shouldShowSiteFooter(path, loggedIn)).toBe(false)
    }
  })
})

describe('staysWhenSignedOut', () => {
  test.each([...GUEST_PAGES.filter((path) => path !== '/'), '/privacy', '/terms', '/help', '/changelog'])(
    '%s is of use without a session',
    (path) => expect(staysWhenSignedOut(path, 'alice')).toBe(true),
  )

  test.each([
    ['/u/alice/week', 'alice', false],
    ['/u/alice/posts/abc', 'alice', false],
    ['/u/alice', 'alice', true],
    ['/u/alicelike/week', 'alice', true],
    ['/u/alice/week', 'bob', true],
  ])('%s after the session of %s: %s', (path, user, stays) =>
    expect(staysWhenSignedOut(path, user)).toBe(stays),
  )

  test.each(['/', '/settings', '/challenges', '/oauth/authorize', '/confirm/oidc'])('%s needs one', (path) =>
    expect(staysWhenSignedOut(path)).toBe(false),
  )
})

test('the pages that emailed links and sign-in providers open may not load again', () => {
  expect(GUEST_PAGES.filter(opensOnce)).toEqual([
    '/recover-request',
    '/recover',
    '/verify-email',
    '/login/oidc',
    '/signup/oidc',
  ])
})

describe('shouldShowOfflineNotice', () => {
  test('shows to a signed-in user wherever what they see may be old, public pages included', () => {
    for (const path of ['/', '/goals', '/u/fiddur/week', '/blog', '/changelog']) {
      expect(shouldShowOfflineNotice(path, true)).toBe(true)
      expect(shouldShowOfflineNotice(path, false)).toBe(false)
    }
  })

  test('hides on the pages for signing in', () => {
    for (const path of [
      '/login',
      '/signup',
      '/recover',
      '/verify-email',
      '/oauth/authorize',
      '/confirm/oidc',
    ]) {
      expect(shouldShowOfflineNotice(path, true)).toBe(false)
    }
  })
})
