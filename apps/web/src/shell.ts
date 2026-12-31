/**
 * Pages a logged-out visitor can land on from outside: the welcome page, login and signup, the
 * account recovery and email confirmation pages, and
 * the public sharing pages (`/u/...`: a profile, post, article, shared dashboard or challenge,
 * `/challenges/join`, the instance blog at `/blog` and the public tag pages at `/tags/<tag>`). They get the guest bar instead of the app navigation.
 */
/** The account recovery and email confirmation pages the emailed links open, and where a sign-in provider sends the browser back. */
const ACCOUNT_LINK_PAGES = ['/recover-request', '/recover', '/verify-email', '/login/oidc', '/signup/oidc']

/** Focused screens shown on their own, signed in or not: no navigation, guest bar, plan banner or footer. */
const STANDALONE_PAGES = ['/oauth/authorize', '/confirm/oidc']

const isStandalonePage = (path: string): boolean => STANDALONE_PAGES.includes(path)

const isGuestPage = (path: string): boolean =>
  path === '/' ||
  path === '/login' ||
  path === '/signup' ||
  ACCOUNT_LINK_PAGES.includes(path) ||
  path.startsWith('/u/') ||
  path === '/challenges/join' ||
  path === '/blog' ||
  path.startsWith('/tags/')

/** Whether to render the guest bar: a logged-out visitor on the welcome page, login, signup or a public page. */
export function shouldShowGuestBar(path: string, isLoggedIn: boolean): boolean {
  return !isLoggedIn && isGuestPage(path)
}

/**
 * Whether to render the app navigation (header + sidebar). A logged-in user always has it, so
 * they can navigate away from a public page; a visitor has it everywhere but the guest-bar pages.
 * (The footer renders on every page but the logged-out welcome page — see shouldShowSiteFooter.)
 */
export function shouldShowNav(path: string, isLoggedIn: boolean): boolean {
  if (isStandalonePage(path)) return false
  return isLoggedIn || !isGuestPage(path)
}

/** Screens of a workout under way, whose own buttons are at the bottom. */
const FOCUSED_FLOW = /^\/strength\/(live|log|hold|session\/[^/]+)\/*$/

/** Whether a narrow screen has the bottom bar: with the app navigation, for a signed-in user outside a focused flow. */
export function shouldShowBottomBar(path: string, isLoggedIn: boolean): boolean {
  return isLoggedIn && shouldShowNav(path, isLoggedIn) && !FOCUSED_FLOW.test(path)
}

/** The site footer. The logged-out welcome page scrolls as one block, so it renders the footer at the end of its own content. */
export function shouldShowSiteFooter(path: string, isLoggedIn: boolean): boolean {
  if (isStandalonePage(path)) return false
  return isLoggedIn || path !== '/'
}

const SIGN_IN_PAGES = ['/login', '/signup', ...ACCOUNT_LINK_PAGES]

const PUBLIC_PAGES = [...SIGN_IN_PAGES, '/privacy', '/terms', '/help', '/changelog']

/** Whether a page is public or part of signing in, so no page of the signed-in app is above it. */
export const isPublicPage = (path: string): boolean =>
  isStandalonePage(path) || isGuestPage(path) || PUBLIC_PAGES.includes(path)

/** Whether a page gets someone into their account by a link or a code that works once, so it may not load again. */
export const opensOnce = (path: string): boolean => ACCOUNT_LINK_PAGES.includes(path)

/**
 * Whether a page is of use to `user` once signed out. `/` was their home page rather than the welcome page, and
 * their own dashboards and posts below `/u/<user>/` may be ones that only they can see.
 */
export const staysWhenSignedOut = (path: string, user = ''): boolean =>
  path !== '/' &&
  !path.startsWith(`/u/${encodeURIComponent(user)}/`) &&
  (isGuestPage(path) || PUBLIC_PAGES.includes(path))

/** The plan banner is for the signed-in app, not public share pages or the login and legal pages. */
export function shouldShowPlanBanner(path: string, isLoggedIn: boolean): boolean {
  return (
    isLoggedIn &&
    !isStandalonePage(path) &&
    !path.startsWith('/u/') &&
    !path.startsWith('/tags/') &&
    path !== '/blog' &&
    !PUBLIC_PAGES.includes(path)
  )
}

/** What a signed-in user sees without a connection may be old on every page but those for signing in. */
export const shouldShowOfflineNotice = (path: string, isLoggedIn: boolean): boolean =>
  isLoggedIn && !isStandalonePage(path) && !SIGN_IN_PAGES.includes(path)
