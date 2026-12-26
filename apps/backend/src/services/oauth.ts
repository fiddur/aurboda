/**
 * Implements authorization code flow with PKCE (S256) for two kinds of client. An MCP client is
 * public, and its short-lived tokens open the whole account at `/mcp`. An app (registered with
 * scopes and a secret) gets one token that lasts until revoked and opens only what its scopes name.
 */
import {
  type ConnectedApp,
  hasOAuthScope,
  isOAuthScope,
  isSafeRedirectUri,
  type OAuthScope,
  oauthScopes,
  parseOAuthScopes,
  unknownOAuthScopes,
} from '@aurboda/api-spec'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type { CentralDb, OAuthAuthorizationCode, OAuthClient, OAuthToken } from './central-db.ts'

export interface OAuthDeps {
  centralDb: CentralDb
}

export interface RegisterClientInput {
  client_name: string
  redirect_uris: string[]
}

export interface RegisterClientResult {
  client_id: string
  client_name: string
  redirect_uris: string[]
  token_endpoint_auth_method: string
}

export interface RegisterAppInput {
  client_name: string
  redirect_uris: readonly string[]
  scopes?: string
  website?: string
}

export interface RegisteredApp {
  client_id: string
  client_secret: string
  client_name: string
  redirect_uris: string[]
  scopes: string[]
  website: string | null
}

export type RegisterAppResult = { ok: true; app: RegisteredApp } | { ok: false; error: string }

export interface AppCredentials {
  client_id: string
  client_secret: string
}

export interface CreateAuthCodeParams {
  client_id: string
  username: string
  redirect_uri: string
  code_challenge: string
  code_challenge_method: string
  /** Space separated; read for an app only. */
  scope?: string
}

export interface AuthorizeClientParams extends CreateAuthCodeParams {
  state?: string
}

export type AuthorizeClientResult = { ok: true; redirect_url: string } | { ok: false; error: string }

export interface OAuthClientInfo {
  client_id: string
  client_name: string
  redirect_uris: string[]
  scopes?: OAuthScope[]
  website?: string
}

export interface ExchangeCodeParams {
  code: string
  client_id: string
  redirect_uri: string
  code_verifier: string
  client_secret?: string
}

export interface TokenResult {
  access_token: string
  token_type: 'bearer'
  expires_in: number
  refresh_token: string
}

export interface AppTokenResult {
  access_token: string
  token_type: 'Bearer'
  scope: string
  created_at: number
}

export interface RefreshTokenParams {
  refresh_token: string
  client_id: string
}

export interface ScopedTokenOwner {
  username: string
  client_id: string
  scopes: OAuthScope[]
}

/** A token request refused with the RFC 6749 code `oauth_error`. */
export interface OAuthRefusal extends Error {
  oauth_error: 'invalid_client' | 'invalid_grant'
}

const refusal = (oauth_error: OAuthRefusal['oauth_error'], message: string): OAuthRefusal =>
  Object.assign(new Error(message), { oauth_error })

export const isOAuthRefusal = (err: unknown): err is OAuthRefusal =>
  err instanceof Error && typeof (err as OAuthRefusal).oauth_error === 'string'

const ACCESS_TOKEN_LIFETIME_SECONDS = 3600 // 1 hour
const REFRESH_TOKEN_LIFETIME_SECONDS = 30 * 24 * 3600 // 30 days
const AUTH_CODE_LIFETIME_SECONDS = 600 // 10 minutes

const ACCESS_TOKEN_PREFIX = 'aur_at_'
const REFRESH_TOKEN_PREFIX = 'aur_rt_'

const MAX_APP_REDIRECT_URIS = 10
const MAX_APP_URL_LENGTH = 2000

const generateToken = (prefix: string): string => prefix + randomBytes(32).toString('base64url')

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

/** What `oauth_tokens` holds instead of the token. */
export const storedToken = sha256Hex

/**
 * An app's code is stored hashed. Besides keeping it out of the table, that keeps a version from
 * before apps (which looks a code up as given, asks for no secret and answers with a token for the
 * whole account) from exchanging it while a deploy has both running.
 */
export const storedAppCode = sha256Hex

const isOAuthToken = (token: string): boolean =>
  token.startsWith(ACCESS_TOKEN_PREFIX) || token.startsWith(REFRESH_TOKEN_PREFIX)

/**
 * The token itself is looked up beside its hash, since tokens issued before they were hashed are
 * stored raw. The prefix check keeps that from accepting a hash read out of the table as a token.
 */
const findToken = async (deps: OAuthDeps, token: string): Promise<OAuthToken | null> =>
  isOAuthToken(token) ? deps.centralDb.getOAuthToken([storedToken(token), token]) : null

const generateClientId = (): string => 'aur_' + randomBytes(16).toString('base64url')

const generateAuthCode = (): string => randomBytes(32).toString('base64url')

const verifyPkceS256 = (codeVerifier: string, codeChallenge: string): boolean => {
  const computed = createHash('sha256').update(codeVerifier).digest('base64url')
  return computed === codeChallenge
}

export const registerClient = async (
  deps: OAuthDeps,
  input: RegisterClientInput,
): Promise<RegisterClientResult> => {
  const clientId = generateClientId()
  // Public clients only: no client secret is ever issued, so echoing a
  // requested secret-based method would leave the client unable to use /token.
  const authMethod = 'none'

  await deps.centralDb.createOAuthClient({
    client_id: clientId,
    client_name: input.client_name,
    redirect_uris: input.redirect_uris,
    token_endpoint_auth_method: authMethod,
  })

  return {
    client_id: clientId,
    client_name: input.client_name,
    redirect_uris: input.redirect_uris,
    token_endpoint_auth_method: authMethod,
  }
}

const isApp = (client: OAuthClient): client is OAuthClient & { scopes: string } => client.scopes != null

// An `urn:` is Mastodon's way to show the code instead of returning to the app, which is not offered here.
const isAppRedirectUri = (uri: string): boolean => isSafeRedirectUri(uri) && new URL(uri).protocol !== 'urn:'

const refuseAppRedirectUris = (uris: readonly string[]): string | null => {
  if (uris.length === 0) return 'At least one redirect URI is required'
  if (uris.length > MAX_APP_REDIRECT_URIS) {
    return `At most ${MAX_APP_REDIRECT_URIS} redirect URIs are allowed`
  }
  if (uris.some((uri) => uri.length > MAX_APP_URL_LENGTH)) {
    return `A redirect URI can be at most ${MAX_APP_URL_LENGTH} characters`
  }
  return uris.every(isAppRedirectUri) ? null : 'A redirect URI is not an address a browser can be sent to'
}

const webAddress = (website: string | undefined): string | null => {
  if (!website || website.length > MAX_APP_URL_LENGTH || !URL.canParse(website)) return null
  return ['http:', 'https:'].includes(new URL(website).protocol) ? website : null
}

export const registerApp = async (deps: OAuthDeps, input: RegisterAppInput): Promise<RegisterAppResult> => {
  const requested = input.scopes ?? ''
  const redirectRefusal = refuseAppRedirectUris(input.redirect_uris)
  if (redirectRefusal) return { error: redirectRefusal, ok: false }
  if (unknownOAuthScopes(requested).length > 0) {
    return { error: `Unknown scope. The scopes are ${oauthScopes.join(', ')}`, ok: false }
  }

  const names = parseOAuthScopes(requested)
  const scopes = names.length > 0 ? names : ['profile']
  const app: RegisteredApp = {
    client_id: generateClientId(),
    client_name: input.client_name,
    client_secret: randomBytes(32).toString('base64url'),
    redirect_uris: [...input.redirect_uris],
    scopes,
    website: webAddress(input.website),
  }
  await deps.centralDb.createOAuthClient({
    client_id: app.client_id,
    client_name: app.client_name,
    client_secret_hash: sha256Hex(app.client_secret),
    redirect_uris: app.redirect_uris,
    scopes: scopes.join(' '),
    token_endpoint_auth_method: 'client_secret_post',
    website: app.website,
  })
  return { app, ok: true }
}

export const verifyClientSecret = (
  client: Pick<OAuthClient, 'client_secret_hash'>,
  secret: string,
): boolean => {
  if (!client.client_secret_hash) return false
  const stored = Buffer.from(client.client_secret_hash)
  const given = Buffer.from(sha256Hex(secret))
  return stored.length === given.length && timingSafeEqual(stored, given)
}

/** Whether these are a registered app's credentials; never so for an MCP client, which has no secret. */
export const verifyApp = async (
  deps: OAuthDeps,
  { client_id, client_secret }: AppCredentials,
): Promise<boolean> => {
  const client = await deps.centralDb.getOAuthClient(client_id)
  return !!client && isApp(client) && verifyClientSecret(client, client_secret)
}

/** The scope a code for this client carries: null for an MCP client, undefined when it may not be granted. */
const grantedScope = (client: OAuthClient, requested: string | undefined): string | null | undefined => {
  if (!isApp(client)) return null
  const registered = parseOAuthScopes(client.scopes)
  const wanted = requested === undefined ? registered : parseOAuthScopes(requested)
  return wanted.length > 0 && wanted.every((name) => registered.includes(name)) ? wanted.join(' ') : undefined
}

/** The scope an authorization request is granted, or why it cannot be answered with a code. */
const checkAuthorization = async (
  deps: OAuthDeps,
  params: CreateAuthCodeParams,
): Promise<{ scope: string | null } | { error: string }> => {
  const client = await deps.centralDb.getOAuthClient(params.client_id)
  if (!client) return { error: 'Unknown client_id' }
  if (!client.redirect_uris.includes(params.redirect_uri) || !isSafeRedirectUri(params.redirect_uri)) {
    return { error: 'Invalid redirect_uri' }
  }
  if (params.code_challenge_method !== 'S256') {
    return { error: 'Only S256 code_challenge_method is supported' }
  }
  const scope = grantedScope(client, params.scope)
  return scope === undefined ? { error: 'Invalid scope' } : { scope }
}

const issueAuthorizationCode = async (
  deps: OAuthDeps,
  params: Omit<CreateAuthCodeParams, 'scope'> & { scope: string | null },
): Promise<string> => {
  const code = generateAuthCode()
  const expiresAt = new Date(Date.now() + AUTH_CODE_LIFETIME_SECONDS * 1000)

  await deps.centralDb.saveAuthorizationCode({
    code: params.scope === null ? code : storedAppCode(code),
    client_id: params.client_id,
    username: params.username,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    code_challenge_method: params.code_challenge_method,
    scope: params.scope,
    expires_at: expiresAt,
  })

  return code
}

export const authorizeClient = async (
  deps: OAuthDeps,
  { state, ...params }: AuthorizeClientParams,
): Promise<AuthorizeClientResult> => {
  const checked = await checkAuthorization(deps, params)
  if ('error' in checked) return { error: checked.error, ok: false }
  const code = await issueAuthorizationCode(deps, { ...params, scope: checked.scope })
  const redirectUrl = new URL(params.redirect_uri)
  redirectUrl.searchParams.set('code', code)
  if (state) redirectUrl.searchParams.set('state', state)
  return { ok: true, redirect_url: redirectUrl.toString() }
}

export const getClientInfo = async (deps: OAuthDeps, client_id: string): Promise<OAuthClientInfo | null> => {
  const client = await deps.centralDb.getOAuthClient(client_id)
  if (!client) return null
  return {
    client_id: client.client_id,
    client_name: client.client_name,
    redirect_uris: client.redirect_uris,
    ...(isApp(client) ? { scopes: parseOAuthScopes(client.scopes).filter(isOAuthScope) } : {}),
    ...(client.website ? { website: client.website } : {}),
  }
}

type CodeParams = Omit<ExchangeCodeParams, 'client_secret'>

const consumeCode = async (deps: OAuthDeps, params: CodeParams): Promise<OAuthAuthorizationCode> => {
  const authCode = await deps.centralDb.consumeAuthorizationCode(params.code)
  if (!authCode) throw refusal('invalid_grant', 'Invalid or expired authorization code')
  if (authCode.client_id !== params.client_id) throw refusal('invalid_grant', 'client_id mismatch')
  if (authCode.redirect_uri !== params.redirect_uri) throw refusal('invalid_grant', 'redirect_uri mismatch')
  if (!verifyPkceS256(params.code_verifier, authCode.code_challenge)) {
    throw refusal('invalid_grant', 'PKCE verification failed')
  }
  return authCode
}

const newTokenPair = ({
  client_id,
  username,
}: Pick<OAuthToken, 'client_id' | 'username'>): { answer: TokenResult; rows: OAuthToken[] } => {
  const accessToken = generateToken(ACCESS_TOKEN_PREFIX)
  const refreshToken = generateToken(REFRESH_TOKEN_PREFIX)
  const now = Date.now()
  const shared = { client_id, created_at: new Date(now), revoked: false, scope: null, username }

  return {
    answer: {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: ACCESS_TOKEN_LIFETIME_SECONDS,
      refresh_token: refreshToken,
    },
    rows: [
      {
        ...shared,
        token: storedToken(accessToken),
        token_type: 'access',
        expires_at: new Date(now + ACCESS_TOKEN_LIFETIME_SECONDS * 1000),
        parent_token: null,
      },
      {
        ...shared,
        token: storedToken(refreshToken),
        token_type: 'refresh',
        expires_at: new Date(now + REFRESH_TOKEN_LIFETIME_SECONDS * 1000),
        parent_token: storedToken(accessToken),
      },
    ],
  }
}

const issueTokenPair = async (
  deps: OAuthDeps,
  owner: Pick<OAuthToken, 'client_id' | 'username'>,
): Promise<TokenResult> => {
  const { answer, rows } = newTokenPair(owner)
  for (const row of rows) await deps.centralDb.saveOAuthToken(row)
  return answer
}

/** The secret is checked before the code is consumed, so a wrong one does not use up the user's code. */
export const exchangeAppCode = async (
  deps: OAuthDeps,
  { client_secret, ...params }: CodeParams & AppCredentials,
): Promise<AppTokenResult> => {
  if (!(await verifyApp(deps, { client_id: params.client_id, client_secret }))) {
    throw refusal('invalid_client', 'Client authentication failed')
  }
  const { client_id, scope, username } = await consumeCode(deps, {
    ...params,
    code: storedAppCode(params.code),
  })
  // A token without a scope opens the whole account, so an app must never be given one.
  if (!scope) throw refusal('invalid_grant', 'The authorization code has no scope')

  const accessToken = generateToken(ACCESS_TOKEN_PREFIX)
  const now = Date.now()
  await deps.centralDb.saveOAuthToken({
    client_id,
    created_at: new Date(now),
    expires_at: null,
    parent_token: null,
    revoked: false,
    scope,
    token: storedToken(accessToken),
    token_type: 'access',
    username,
  })
  return { access_token: accessToken, created_at: Math.floor(now / 1000), scope, token_type: 'Bearer' }
}

/** The token pair of an MCP client, or the one token of an app, whose secret must then be right. */
export const exchangeAuthorizationCode = async (
  deps: OAuthDeps,
  { client_secret, ...params }: ExchangeCodeParams,
): Promise<AppTokenResult | TokenResult> => {
  const client = await deps.centralDb.getOAuthClient(params.client_id)
  if (client && isApp(client)) return exchangeAppCode(deps, { ...params, client_secret: client_secret ?? '' })

  const authCode = await consumeCode(deps, params)
  if (authCode.scope) throw refusal('invalid_grant', 'client_id mismatch')
  return issueTokenPair(deps, authCode)
}

export const refreshAccessToken = async (
  deps: OAuthDeps,
  params: RefreshTokenParams,
): Promise<TokenResult> => {
  const oldRefresh = await findToken(deps, params.refresh_token)
  if (!oldRefresh || oldRefresh.token_type !== 'refresh') {
    throw refusal('invalid_grant', 'Invalid or expired refresh token')
  }

  if (oldRefresh.client_id !== params.client_id) {
    throw refusal('invalid_grant', 'client_id mismatch')
  }

  const { answer, rows } = newTokenPair(oldRefresh)
  if (!(await deps.centralDb.rotateOAuthRefreshToken(oldRefresh, rows))) {
    throw refusal('invalid_grant', 'Invalid or expired refresh token')
  }
  return answer
}

const findAccessToken = async (deps: OAuthDeps, token: string): Promise<OAuthToken | null> => {
  const found = await findToken(deps, token)
  return found?.token_type === 'access' ? found : null
}

/** The user whose whole account the token opens, or null; an app's token never does. */
export const validateAccessToken = async (deps: OAuthDeps, token: string): Promise<string | null> => {
  const found = await findAccessToken(deps, token)
  return found && found.scope == null ? found.username : null
}

/** Whose token it is when it is an app's and holds one of the scopes `anyOf`, or null. */
export const validateScopedToken = async (
  deps: OAuthDeps,
  token: string,
  anyOf: readonly OAuthScope[],
): Promise<ScopedTokenOwner | null> => {
  const found = await findAccessToken(deps, token)
  if (!found || found.scope == null) return null
  const scopes = parseOAuthScopes(found.scope).filter(isOAuthScope)
  if (!anyOf.some((wanted) => hasOAuthScope(scopes, wanted))) return null
  return { client_id: found.client_id, scopes, username: found.username }
}

/** Leaves a token that is not the app's alone without saying so (RFC 7009 §2.2). */
export const revokeAppToken = async (
  deps: OAuthDeps,
  { token, ...credentials }: AppCredentials & { token: string },
): Promise<void> => {
  if (!(await verifyApp(deps, credentials))) {
    throw refusal('invalid_client', 'Client authentication failed')
  }
  const found = await findToken(deps, token)
  if (found?.client_id === credentials.client_id) await deps.centralDb.revokeOAuthToken([found.token])
}

export const listConnections = async (deps: OAuthDeps, username: string): Promise<ConnectedApp[]> =>
  (await deps.centralDb.listOAuthConnections(username)).map((row) => ({
    client_id: row.client_id,
    connected_at: row.connected_at.toISOString(),
    name: row.client_name,
    scopes:
      row.scopes === null
        ? null
        : oauthScopes.filter((name) => hasOAuthScope(parseOAuthScopes(row.scopes ?? ''), name)),
    website: row.website,
  }))

/** Resolves false when the client held no live token of the user. A code it has not exchanged yet stops working too. */
export const disconnectClient = async (
  deps: OAuthDeps,
  username: string,
  client_id: string,
): Promise<boolean> => (await deps.centralDb.disconnectOAuthClient(username, client_id)) > 0

export const isOAuthAccessToken = (token: string): boolean => token.startsWith(ACCESS_TOKEN_PREFIX)
