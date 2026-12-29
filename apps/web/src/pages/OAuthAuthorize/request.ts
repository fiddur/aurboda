import {
  isOAuthScope,
  isSafeRedirectUri,
  type OAuthAuthorizationBody,
  type OAuthClientInfoResponse,
  type OAuthScope,
  oauthScopeLabels,
  parseOAuthScopes,
} from '@aurboda/api-spec'

import { canParseUrl } from '../../utils/canParseUrl'

const REQUIRED = ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method'] as const

/** The authorization request `/authorize` handed over in the query, or null when a required part is missing. */
export const parseAuthorizeRequest = (search: string): OAuthAuthorizationBody | null => {
  const params = new URLSearchParams(search)
  const [client_id, redirect_uri, code_challenge, code_challenge_method] = REQUIRED.map(
    (name) => params.get(name) ?? '',
  )
  if (!client_id || !redirect_uri || !code_challenge || !code_challenge_method) return null
  if ((params.get('response_type') ?? 'code') !== 'code') return null
  const scope = params.get('scope')
  const state = params.get('state')
  return {
    client_id,
    code_challenge,
    code_challenge_method,
    redirect_uri,
    ...(scope ? { scope } : {}),
    ...(state ? { state } : {}),
  }
}

/** What the scopes let an app do, each said once. */
export const scopeLabels = (scopes: readonly OAuthScope[]): string[] => [
  ...new Set(scopes.map((scope) => oauthScopeLabels[scope])),
]

/**
 * What allowing the request hands over: `account` for an MCP client, which has no scopes and is given what the user
 * chooses, or what an app may do. `invalid` when an app asks for nothing, or for more than it registered.
 */
export type ConsentAccess = { kind: 'account' } | { kind: 'app'; labels: string[] } | { kind: 'invalid' }

export const consentAccess = (
  request: Pick<OAuthAuthorizationBody, 'scope'>,
  registered: OAuthClientInfoResponse['scopes'],
): ConsentAccess => {
  if (!registered) return { kind: 'account' }
  const requested = request.scope === undefined ? registered : parseOAuthScopes(request.scope)
  const granted = requested.filter(isOAuthScope).filter((scope) => registered.includes(scope))
  if (granted.length === 0 || granted.length < requested.length) return { kind: 'invalid' }
  return { kind: 'app', labels: scopeLabels(granted) }
}

/** The host of an app's website, to show as text: the app chose the address. */
export const websiteHost = (website: string | null | undefined): string | null => {
  if (!website || !canParseUrl(website)) return null
  return new URL(website).host || null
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
