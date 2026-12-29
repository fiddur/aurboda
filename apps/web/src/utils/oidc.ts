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
  return code in ERROR_MESSAGES ? ERROR_MESSAGES[code as OidcErrorCode] : ERROR_MESSAGES.failed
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

/** An internal path to go to after login, or null: never another site (`//host` included). */
export const internalPath = (path: string | null | undefined): string | null =>
  path && path.startsWith('/') && !path.startsWith('//') ? path : null

/** Where the login and sign-up pages go once signed in: their `?next=` when internal, else the start page. */
export const nextFromQuery = (next: string | undefined): string => internalPath(next) ?? '/'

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

/** The remembered path to go to after a provider login, removed as it is read; only an internal one. */
export const takeLoginNext = (storage = browserStorage()): string | null => {
  try {
    const next = storage?.getItem(LOGIN_NEXT_KEY) ?? null
    storage?.removeItem(LOGIN_NEXT_KEY)
    return internalPath(next)
  } catch {
    return null
  }
}

const CONFIRM_HERE_KEY = 'aurboda_confirm_here'

const tabStorage = (): VerifierStorage | null => {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/**
 * Keeps, for this tab alone, whether it goes back to a page (`takeLoginNext`) after confirming with a
 * provider. A new tab gets a copy of what the tab that opened it keeps, so each start says it anew.
 */
export const rememberConfirmHere = (here: boolean, storage = tabStorage()): void => {
  try {
    if (here) storage?.setItem(CONFIRM_HERE_KEY, '1')
    else storage?.removeItem(CONFIRM_HERE_KEY)
  } catch {
    // Without storage the page says that the tab can be closed.
  }
}

export const takeConfirmHere = (storage = tabStorage()): boolean => {
  try {
    const here = storage?.getItem(CONFIRM_HERE_KEY) === '1'
    storage?.removeItem(CONFIRM_HERE_KEY)
    return here
  } catch {
    return false
  }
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

/** Whether removing one more login method would leave the account with none. */
export const isLastLoginMethod = (loginMethods: number): boolean => loginMethods <= 1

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
