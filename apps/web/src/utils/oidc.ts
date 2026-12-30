import type { OidcErrorCode, OidcLink, OidcPreset, OidcPublicProvider } from '@aurboda/api-spec'

import axios from 'axios'

const ERROR_MESSAGES: Record<OidcErrorCode, string> = {
  already_linked: 'That sign-in is already linked to another account here.',
  domain_not_allowed:
    'That account is not allowed here: its email is not verified, or not in a domain this server accepts.',
  email_in_use:
    'An account here already has that email address. Log in to it, then link this sign-in under Settings → Linked sign-in providers.',
  expired: 'The sign-in took too long or was already used. Please try again.',
  failed: 'The sign-in did not succeed. Please try again.',
  not_linked:
    'No account here is linked to that sign-in. Log in another way, then link it under Settings → Linked sign-in providers.',
  signup_closed: 'No account is linked to that sign-in, and new accounts cannot be created here right now.',
}

/** The readable message for an `?oidc_error=` code, or null when there is none. */
export const oidcErrorMessage = (code: string | undefined): string | null => {
  if (!code) return null
  return Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code as OidcErrorCode] : ERROR_MESSAGES.failed
}

/** The one-time code the server put in the URL fragment (`#code=…`), or null. */
export const codeFromHash = (hash: string): string | null => {
  const code = new URLSearchParams(hash.replace(/^#/, '')).get('code')
  return code ? code : null
}

/** The login page that comes back to this page, its link code in the fragment included, once signed in. */
export const loginReturningTo = ({
  pathname,
  search,
  hash,
}: Pick<Location, 'pathname' | 'search' | 'hash'>) =>
  `/login?next=${encodeURIComponent(pathname + search + hash)}`

/** Where a provider can be linked: on the page, in the app around it, or not here and then why. */
export type LinkPlace = { way: 'page' | 'app' } | { way: 'none'; reason: string }

/**
 * The app links to the account it is signed in to itself. A page in it can hold another one, after a recovery
 * link for example.
 */
export const linkPlace = ({
  appCanLink,
  appUser,
  embedded,
  user,
}: {
  appCanLink: boolean
  appUser: string | undefined
  embedded: boolean
  user: string | undefined
}): LinkPlace => {
  if (!embedded) return { way: 'page' }
  if (!appCanLink) {
    return {
      reason: 'To link a sign-in provider, open Aurboda in a browser and go to Settings.',
      way: 'none',
    }
  }
  if (appUser === user) return { way: 'app' }
  return {
    reason: `This page is signed in as ${user}, but the app is not. To link a sign-in provider to ${user}, sign in to the app as ${user}, or open Aurboda in a browser.`,
    way: 'none',
  }
}

const VERIFIER_KEY = 'aurboda_oidc_verifier'

type VerifierStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>

const browserStorage = (): VerifierStorage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Keeps the verifier `start` answered with, for the page the provider sends this browser back to.
 * localStorage rather than sessionStorage: a provider's app can hand the redirect back in a new tab.
 */
export const rememberOidcVerifier = (verifier: string, storage = browserStorage()): void => {
  try {
    storage?.setItem(VERIFIER_KEY, verifier)
  } catch {
    // Without storage the return page says the sign-in was not started in this browser.
  }
}

/** The remembered verifier, removed as it is read, or null when this browser started no sign-in. */
export const takeOidcVerifier = (storage = browserStorage()): string | null => {
  try {
    const verifier = storage?.getItem(VERIFIER_KEY) ?? null
    storage?.removeItem(VERIFIER_KEY)
    return verifier || null
  } catch {
    return null
  }
}

const LOGIN_NEXT_KEY = 'aurboda_login_next'

const isOwnSite = (path: string): boolean => {
  const { origin } = window.location
  try {
    return new URL(path, origin).origin === origin
  } catch {
    return false
  }
}

/** An internal path to go to after login, or null: never another site, however it is spelled (`//host`, `/\host`). */
export const internalPath = (path: string | null | undefined): string | null =>
  path?.startsWith('/') && isOwnSite(path) ? path : null

/** Either of the two pages themselves, which have nothing to show to someone signed in. */
const AUTH_PAGE = /^\/(login|signup)\/?([?#]|$)/

/** Where the login and sign-up pages go once signed in: their `?next=` when internal, else the start page. */
export const nextFromQuery = (next: string | undefined): string => {
  const path = internalPath(next)
  return path && !AUTH_PAGE.test(path) ? path : '/'
}

/** The login or sign-up page, carrying `next` on to it unless that is the start page. */
export const authPageHref = (page: '/login' | '/signup', next: string): string =>
  next === '/' ? page : `${page}?next=${encodeURIComponent(next)}`

/** The header's logged-out Log in and Sign up links, carrying the current page's `?next=` on. */
export const headerAuthHrefs = (next: string | undefined): { login: string; signup: string } => {
  const target = nextFromQuery(next)
  return { login: authPageHref('/login', target), signup: authPageHref('/signup', target) }
}

/**
 * Keeps where to go after a provider login, which comes back to `/login/oidc` rather than to the
 * login page. `/` (the default) clears it instead, so an old one cannot redirect a later login.
 */
export const rememberLoginNext = (next: string, storage = browserStorage()): void => {
  try {
    if (next === '/') storage?.removeItem(LOGIN_NEXT_KEY)
    else storage?.setItem(LOGIN_NEXT_KEY, next)
  } catch {
    // Without storage a provider login lands on the start page.
  }
}

/** The remembered path to go to after a provider login; only an internal one. */
export const loginNext = (storage = browserStorage()): string | null => {
  try {
    return internalPath(storage?.getItem(LOGIN_NEXT_KEY))
  } catch {
    return null
  }
}

/** `loginNext`, removed as it is read. */
export const takeLoginNext = (storage = browserStorage()): string | null => {
  const next = loginNext(storage)
  rememberLoginNext('/', storage)
  return next
}

/**
 * Whether the URL is http(s): the browser is sent to a provider's sign-in URL, and the provider's
 * discovery document is not to be trusted with anything else (a `javascript:` URL, say).
 */
export const isHttpUrl = (url: string): boolean => {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

/** Whether a request failed because the stored session is no longer accepted. */
export const isUnauthorized = (err: unknown): boolean =>
  axios.isAxiosError(err) && err.response?.status === 401

/**
 * The link page's URL with its code back in the fragment, and the verifier remembered again: the
 * page drops both as it loads, and a signed-out visit needs them to log in and complete the link.
 */
export const linkPageForRetry = (
  code: string,
  verifier: string,
  { pathname, search }: Pick<Location, 'pathname' | 'search'>,
  storage = browserStorage(),
): string => {
  rememberOidcVerifier(verifier, storage)
  return `${pathname}${search}#code=${encodeURIComponent(code)}`
}

/** The enabled providers the user has not linked yet. */
export const unlinkedProviders = (providers: OidcPublicProvider[], links: OidcLink[]): OidcPublicProvider[] =>
  providers.filter((provider) => !links.some((link) => link.provider_id === provider.id))

/** One to a provider that is turned off signs nobody in. A server from before `provider_enabled` leaves it out. */
export const isUsableLink = (link: Pick<OidcLink, 'provider_enabled'>): boolean =>
  link.provider_enabled !== false

/** Whether unlinking `link` would leave the account with no way to log in. */
export const isLastLoginMethod = (link: Pick<OidcLink, 'provider_enabled'>, loginMethods: number): boolean =>
  loginMethods - (isUsableLink(link) ? 1 : 0) <= 0

/** Why a link cannot be removed, or null while each can. With no way in left at all, that is what the user has to know. */
export const unlinkBlockedText = (
  links: Pick<OidcLink, 'provider_display_name' | 'provider_enabled'>[],
  loginMethods: number,
): string | null => {
  const last = links.find((link) => isLastLoginMethod(link, loginMethods))
  if (!last) return null
  return loginMethods <= 0
    ? 'You have no way to log in at the moment: add a passkey or link another provider before you log out.'
    : `${last.provider_display_name} is your only way to log in: add a passkey or link another provider before unlinking it.`
}

export const OIDC_PRESETS: Record<OidcPreset, { display_name: string; issuer: string; id: string }> = {
  google: { display_name: 'Google', id: 'google', issuer: 'https://accounts.google.com' },
}

/** Comma, space or newline separated domains, lowercased, without duplicates. */
export const parseEmailDomains = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean),
  ),
]
