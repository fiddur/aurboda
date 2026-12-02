import { isSafeRedirectUri, type OAuthAuthorizationBody } from '@aurboda/api-spec'

const REQUIRED = ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method'] as const

/** The authorization request `/authorize` handed over in the query, or null when a required part is missing. */
export const parseAuthorizeRequest = (search: string): OAuthAuthorizationBody | null => {
  const params = new URLSearchParams(search)
  const [client_id, redirect_uri, code_challenge, code_challenge_method] = REQUIRED.map(
    (name) => params.get(name) ?? '',
  )
  if (!client_id || !redirect_uri || !code_challenge || !code_challenge_method) return null
  const state = params.get('state')
  return { client_id, code_challenge, code_challenge_method, redirect_uri, ...(state ? { state } : {}) }
}

/**
 * Where the browser is sent back to, which is what the user can check: the host, or the whole URI
 * for an app scheme without one.
 */
export const redirectHost = (redirectUri: string): string => {
  try {
    return new URL(redirectUri).host || redirectUri
  } catch {
    return redirectUri
  }
}

/** Whether the request returns to a redirect URI the client registered, and one the browser may be sent to. */
export const isRegisteredRedirect = (
  request: OAuthAuthorizationBody,
  redirectUris: readonly string[],
): boolean => redirectUris.includes(request.redirect_uri) && isSafeRedirectUri(request.redirect_uri)

/** Where Cancel sends the browser: the client's redirect URI telling it the user declined (RFC 6749 §4.1.2.1). */
export const cancelUrl = (request: OAuthAuthorizationBody): string => {
  const url = new URL(request.redirect_uri)
  url.searchParams.set('error', 'access_denied')
  if (request.state) url.searchParams.set('state', request.state)
  return url.toString()
}
