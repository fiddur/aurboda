import * as client from 'openid-client'

import type { GuardedFetch } from './guarded-fetch.ts'

export interface OidcIdentity {
  iss: string
  sub: string
  email?: string
  email_verified?: boolean
  name?: string
}

export interface OidcAuthorizationParams {
  redirectUri: string
  state: string
  nonce: string
  codeVerifier: string
  loginHint?: string
  /** Asks the provider to check who it is again when that was longer ago. Whether it did is not checked. */
  maxAgeSeconds?: number
}

export interface OidcProviderClient {
  authorizationUrl: (params: OidcAuthorizationParams) => Promise<string>
  /** Trades the code in `callbackUrl` and validates the ID token (signature, iss, aud, exp, nonce). */
  exchange: (
    callbackUrl: URL,
    checks: Pick<OidcAuthorizationParams, 'state' | 'nonce' | 'codeVerifier'>,
  ) => Promise<OidcIdentity>
}

export const dynamicTokenEndpointAuthMethods = ['client_secret_basic', 'client_secret_post', 'none'] as const

export type DynamicTokenEndpointAuthMethod = (typeof dynamicTokenEndpointAuthMethods)[number]

export interface OidcDiscoverOptions {
  dynamic?: boolean
  tokenEndpointAuthMethod?: DynamicTokenEndpointAuthMethod | null
}

export interface OidcRegistration {
  client_id: string
  client_secret: string
  client_secret_expires_at: Date | null
  token_endpoint_auth_method: DynamicTokenEndpointAuthMethod
}

export interface OidcClient {
  discover: (
    issuer: string,
    clientId: string,
    clientSecret: string,
    options?: OidcDiscoverOptions,
  ) => Promise<OidcProviderClient>
  /** Registers Aurboda with the issuer (OpenID Connect Dynamic Client Registration), through the guarded fetch. */
  register: (issuer: string) => Promise<OidcRegistration>
}

export interface OidcClientDeps {
  allowHttp: boolean
  /** Every request to an issuer found from an email goes through it. */
  guardedFetch: GuardedFetch
  redirectUri: string
  webHost: string
  /** Tests only: lets a dynamic issuer be http, for a fake issuer on 127.0.0.1. */
  allowHttpDynamic?: boolean
}

/** Why the issuer cannot be used, or null: it must be an https URL (http only when allowed, for local testing). */
export const issuerUrlProblem = (issuer: string, allowHttp: boolean): string | null => {
  let url: URL
  try {
    url = new URL(issuer)
  } catch {
    return 'The issuer is not a URL'
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && allowHttp)) return null
  return 'The issuer must be an https URL'
}

export const allowHttpIssuer = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.OIDC_ALLOW_HTTP_ISSUER === 'true'

/** Thrown by `exchange` when the token endpoint refuses the client itself (`invalid_client`). */
export const OIDC_CLIENT_REFUSED = 'OidcClientRefusedError'

export const oidcClientRefusedError = (cause: unknown): Error =>
  Object.assign(new Error('The provider refused the client registration', { cause }), {
    name: OIDC_CLIENT_REFUSED,
  })

export const isOidcClientRefusedError = (error: unknown): boolean =>
  error instanceof Error && error.name === OIDC_CLIENT_REFUSED

/**
 * The browser is sent to the authorization URL, and a discovery document is not to be trusted:
 * anything but http(s) (a `javascript:` URL, say) is refused.
 */
export const checkedAuthorizationUrl = (url: URL, allowHttp: boolean): string => {
  if (url.protocol === 'https:' || (url.protocol === 'http:' && allowHttp)) return url.toString()
  throw new Error(`The provider's authorization endpoint is not an https URL (${url.protocol})`)
}

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

const asVerified = (value: unknown): boolean | undefined =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined

const isDynamicMethod = (value: unknown): value is DynamicTokenEndpointAuthMethod =>
  typeof value === 'string' && (dynamicTokenEndpointAuthMethods as readonly string[]).includes(value)

const clientAuth = (method: DynamicTokenEndpointAuthMethod, secret: string): client.ClientAuth => {
  if (method === 'none') return client.None()
  if (method === 'client_secret_post') return client.ClientSecretPost(secret)
  return client.ClientSecretBasic(secret)
}

const toCustomFetch =
  (guardedFetch: GuardedFetch): client.CustomFetch =>
  (url, options) => {
    if (options.body instanceof ReadableStream) {
      return Promise.reject(new Error('A streamed request body is not supported'))
    }
    return guardedFetch(url, {
      body: options.body,
      headers: options.headers,
      method: options.method,
      signal: options.signal,
    })
  }

const REQUEST_TIMEOUT_S = 10

export const createOidcClient = ({
  allowHttp,
  guardedFetch,
  redirectUri,
  webHost,
  allowHttpDynamic = false,
}: OidcClientDeps): OidcClient => {
  const customFetch = toCustomFetch(guardedFetch)

  const dynamicRequestOptions = (url: URL) => ({
    [client.customFetch]: customFetch,
    timeout: REQUEST_TIMEOUT_S,
    ...(url.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}),
  })

  return {
    discover: async (issuer, clientId, clientSecret, options = {}) => {
      const dynamic = options.dynamic === true
      const httpAllowed = dynamic ? allowHttpDynamic : allowHttp
      const problem = issuerUrlProblem(issuer, httpAllowed)
      if (problem) throw new Error(problem)
      const url = new URL(issuer)
      const config = dynamic
        ? await client.discovery(
            url,
            clientId,
            clientSecret === '' ? undefined : clientSecret,
            clientAuth(options.tokenEndpointAuthMethod ?? 'client_secret_basic', clientSecret),
            dynamicRequestOptions(url),
          )
        : await client.discovery(
            url,
            clientId,
            clientSecret,
            client.ClientSecretPost(clientSecret),
            url.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : undefined,
          )
      return {
        authorizationUrl: async ({
          redirectUri: redirect,
          state,
          nonce,
          codeVerifier,
          loginHint,
          maxAgeSeconds,
        }) =>
          checkedAuthorizationUrl(
            client.buildAuthorizationUrl(config, {
              code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
              code_challenge_method: 'S256',
              nonce,
              redirect_uri: redirect,
              response_type: 'code',
              scope: 'openid email profile',
              state,
              ...(loginHint ? { login_hint: loginHint } : {}),
              ...(maxAgeSeconds === undefined ? {} : { max_age: String(maxAgeSeconds) }),
            }),
            httpAllowed,
          ),

        exchange: async (callbackUrl, { state, nonce, codeVerifier }) => {
          let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>
          try {
            tokens = await client.authorizationCodeGrant(config, callbackUrl, {
              expectedNonce: nonce,
              expectedState: state,
              idTokenExpected: true,
              pkceCodeVerifier: codeVerifier,
            })
          } catch (error) {
            if (error instanceof client.ResponseBodyError && error.error === 'invalid_client') {
              throw oidcClientRefusedError(error)
            }
            throw error
          }
          const claims = tokens.claims()
          if (!claims) throw new Error('The provider returned no ID token')
          return {
            email: asString(claims.email),
            email_verified: asVerified(claims.email_verified),
            iss: claims.iss,
            name: asString(claims.name),
            sub: claims.sub,
          }
        },
      }
    },

    register: async (issuer) => {
      const problem = issuerUrlProblem(issuer, allowHttpDynamic)
      if (problem) throw new Error(problem)
      const url = new URL(issuer)
      const config = await client.dynamicClientRegistration(
        url,
        {
          application_type: 'web',
          client_name: 'Aurboda',
          client_uri: webHost,
          grant_types: ['authorization_code'],
          redirect_uris: [redirectUri],
          response_types: ['code'],
          subject_type: 'public',
          token_endpoint_auth_method: 'client_secret_basic',
        },
        undefined,
        dynamicRequestOptions(url),
      )
      const metadata = config.clientMetadata()
      const method = metadata.token_endpoint_auth_method ?? 'client_secret_basic'
      if (!isDynamicMethod(method)) {
        throw new Error(`The issuer registered an unsupported token endpoint auth method (${String(method)})`)
      }
      const secret = typeof metadata.client_secret === 'string' ? metadata.client_secret : ''
      if (method !== 'none' && secret === '') throw new Error('The issuer registered no client secret')
      const expiresAt = metadata.client_secret_expires_at
      return {
        client_id: metadata.client_id,
        client_secret: method === 'none' ? '' : secret,
        client_secret_expires_at:
          typeof expiresAt === 'number' && expiresAt > 0 ? new Date(expiresAt * 1000) : null,
        token_endpoint_auth_method: method,
      }
    },
  }
}

export interface DiscoveryCacheKey {
  id: string
  issuer: string
  client_id: string
  client_secret: string
  updated_at: Date
  dynamic: boolean
  token_endpoint_auth_method: DynamicTokenEndpointAuthMethod | null
}

export const DISCOVERY_CACHE_TTL_MS = 60 * 60 * 1000

/** Caches a provider's discovered configuration for an hour, keyed by its id and when it last changed. */
export const createDiscoveryCache = (
  oidcClient: Pick<OidcClient, 'discover'>,
  now: () => number = Date.now,
  ttlMs = DISCOVERY_CACHE_TTL_MS,
) => {
  const cache = new Map<string, { at: number; client: Promise<OidcProviderClient> }>()
  return (provider: DiscoveryCacheKey): Promise<OidcProviderClient> => {
    const key = `${provider.id}@${provider.updated_at.toISOString()}`
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttlMs) return hit.client
    for (const cached of cache.keys()) if (cached.startsWith(`${provider.id}@`)) cache.delete(cached)
    const discovered = oidcClient.discover(
      provider.issuer,
      provider.client_id,
      provider.client_secret,
      provider.dynamic
        ? { dynamic: true, tokenEndpointAuthMethod: provider.token_endpoint_auth_method }
        : undefined,
    )
    cache.set(key, { at: now(), client: discovered })
    discovered.catch(() => cache.delete(key))
    return discovered
  }
}
