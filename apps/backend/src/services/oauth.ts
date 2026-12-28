/**
 * Implements authorization code flow with PKCE (S256) for two kinds of client. An MCP client is
 * public, and its short-lived tokens open the whole account at `/mcp`, or only reading it. An app (registered with
 * scopes and a secret) gets one token that lasts until revoked and opens only what its scopes name.
 */
import {
  type ConnectedApp,
  MCP_CLIENT_READ_SCOPE,
  type McpClientAccess,
  hasOAuthScope,
  isOAuthScope,
  isSafeRedirectUri,
  type OAuthScope,
  oauthScopes,
  parseOAuthScopes,
  unknownOAuthScopes,
} from '@aurboda/api-spec'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type {
  CentralDb,
  FoundOAuthToken,
  OAuthAuthorizationCode,
  OAuthClient,
  OAuthConnection,
  OAuthToken,
} from './central-db.ts'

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
  /** What the user chose for an MCP client; full access when left out. */
  access?: McpClientAccess
}

export interface AuthorizeClientParams extends CreateAuthCodeParams {
  state?: string
}

export type AuthorizeClientResult =
  | { ok: true; access?: McpClientAccess; redirect_url: string }
  | { ok: false; error: string }

export interface OAuthClientInfo {
  client_id: string
  client_name: string
  redirect_uris: string[]
  scopes?: OAuthScope[]
  website?: string
  last_access?: McpClientAccess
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

type McpClientScopes = readonly (typeof MCP_CLIENT_READ_SCOPE)[] | null

export interface McpTokenOwner {
  username: string
  /** Null for the whole account. */
  scopes: McpClientScopes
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
 * What the table holds for a token of an MCP client that may only read. A version from before that choice can run on
 * the same table, while a deploy overlaps or after a rollback, and answers any refresh token it finds with a pair for the
 * whole account, so it must not find this one.
 */
export const storedReadToken = (token: string): string => `read:${sha256Hex(token)}`

/**
 * A code with a scope is stored hashed. Besides keeping it out of the table, that keeps an older version, which looks
 * the code of an MCP client up as given and answers with a token for the whole account, from exchanging it while a
 * deploy has both running.
 */
export const storedScopedCode = sha256Hex

const isOAuthToken = (token: string): boolean =>
  token.startsWith(ACCESS_TOKEN_PREFIX) || token.startsWith(REFRESH_TOKEN_PREFIX)

/**
 * The token itself is looked up beside its hashes, since tokens issued before they were hashed are
 * stored raw. The prefix check keeps that from accepting a hash read out of the table as a token.
 */
const findToken = async (deps: OAuthDeps, token: string): Promise<FoundOAuthToken | null> =>
  isOAuthToken(token)
    ? deps.centralDb.getOAuthToken([storedToken(token), storedReadToken(token), token])
    : null

/** What the stored scope of an MCP client opens: nothing when this version does not know it. */
const mcpClientScopes = (scope: string | null): McpClientScopes => {
  if (scope === null) return null
  return scope === MCP_CLIENT_READ_SCOPE ? [MCP_CLIENT_READ_SCOPE] : []
}

const opensNothing = (scope: string | null): boolean => mcpClientScopes(scope)?.length === 0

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

/** The scope a code for an app carries, undefined when it may not be granted. */
const grantedAppScope = (
  client: OAuthClient & { scopes: string },
  requested: string | undefined,
): string | undefined => {
  const registered = parseOAuthScopes(client.scopes)
  const wanted = requested === undefined ? registered : parseOAuthScopes(requested)
  return wanted.length > 0 && wanted.every((name) => registered.includes(name)) ? wanted.join(' ') : undefined
}

/** The scope an authorization request is granted, or why it cannot be answered with a code. */
const checkAuthorization = async (
  deps: OAuthDeps,
  params: CreateAuthCodeParams,
): Promise<{ access?: McpClientAccess; scope: string | null } | { error: string }> => {
  const client = await deps.centralDb.getOAuthClient(params.client_id)
  if (!client) return { error: 'Unknown client_id' }
  if (!client.redirect_uris.includes(params.redirect_uri) || !isSafeRedirectUri(params.redirect_uri)) {
    return { error: 'Invalid redirect_uri' }
  }
  if (params.code_challenge_method !== 'S256') {
    return { error: 'Only S256 code_challenge_method is supported' }
  }
  if (!isApp(client)) {
    return params.access === 'read'
      ? { access: 'read', scope: MCP_CLIENT_READ_SCOPE }
      : { access: 'full', scope: null }
  }
  if (params.access !== undefined) return { error: 'access is for an MCP client: an app has scopes' }
  const scope = grantedAppScope(client, params.scope)
  return scope === undefined ? { error: 'Invalid scope' } : { scope }
}

const issueAuthorizationCode = async (
  deps: OAuthDeps,
  params: Omit<CreateAuthCodeParams, 'access' | 'scope'> & { scope: string | null },
): Promise<string> => {
  const code = generateAuthCode()
  const expiresAt = new Date(Date.now() + AUTH_CODE_LIFETIME_SECONDS * 1000)

  await deps.centralDb.saveAuthorizationCode({
    code: params.scope === null ? code : storedScopedCode(code),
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
  return { access: checked.access, ok: true, redirect_url: redirectUrl.toString() }
}

/** What the user gave this MCP client the last time; a scope this version does not know was not full access. */
const lastAccess = async (
  deps: OAuthDeps,
  username: string,
  client_id: string,
): Promise<Pick<OAuthClientInfo, 'last_access'>> => {
  const scope = await deps.centralDb.getLastOAuthScope(username, client_id)
  return scope === undefined ? {} : { last_access: scope === null ? 'full' : 'read' }
}

export const getClientInfo = async (
  deps: OAuthDeps,
  username: string,
  client_id: string,
): Promise<OAuthClientInfo | null> => {
  const client = await deps.centralDb.getOAuthClient(client_id)
  if (!client) return null
  return {
    client_id: client.client_id,
    client_name: client.client_name,
    redirect_uris: client.redirect_uris,
    ...(isApp(client)
      ? { scopes: parseOAuthScopes(client.scopes).filter(isOAuthScope) }
      : await lastAccess(deps, username, client_id)),
    ...(client.website ? { website: client.website } : {}),
  }
}

type CodeParams = Omit<ExchangeCodeParams, 'client_secret'>

const consumeCode = async (
  deps: OAuthDeps,
  params: CodeParams,
  stored: readonly string[],
): Promise<OAuthAuthorizationCode> => {
  const authCode = await deps.centralDb.consumeAuthorizationCode(stored, params.client_id)
  if (!authCode) throw refusal('invalid_grant', 'Invalid or expired authorization code')
  if (authCode.client_id !== params.client_id) throw refusal('invalid_grant', 'client_id mismatch')
  if (authCode.redirect_uri !== params.redirect_uri) throw refusal('invalid_grant', 'redirect_uri mismatch')
  if (!verifyPkceS256(params.code_verifier, authCode.code_challenge)) {
    throw refusal('invalid_grant', 'PKCE verification failed')
  }
  return authCode
}

type McpGrant = Pick<OAuthToken, 'client_id' | 'scope' | 'username'>

const newTokenPair = ({
  client_id,
  scope,
  username,
}: McpGrant): { answer: TokenResult; rows: OAuthToken[] } => {
  const stored = scope === null ? storedToken : storedReadToken
  const accessToken = generateToken(ACCESS_TOKEN_PREFIX)
  const refreshToken = generateToken(REFRESH_TOKEN_PREFIX)
  const now = Date.now()
  const shared = { client_id, created_at: new Date(now), revoked: false, scope, username }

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
        token: stored(accessToken),
        token_type: 'access',
        expires_at: new Date(now + ACCESS_TOKEN_LIFETIME_SECONDS * 1000),
        parent_token: null,
      },
      {
        ...shared,
        token: stored(refreshToken),
        token_type: 'refresh',
        expires_at: new Date(now + REFRESH_TOKEN_LIFETIME_SECONDS * 1000),
        parent_token: stored(accessToken),
      },
    ],
  }
}

/** The secret is checked before the code is consumed, so a wrong one does not use up the user's code. */
export const exchangeAppCode = async (
  deps: OAuthDeps,
  { client_secret, ...params }: CodeParams & AppCredentials,
): Promise<AppTokenResult> => {
  if (!(await verifyApp(deps, { client_id: params.client_id, client_secret }))) {
    throw refusal('invalid_client', 'Client authentication failed')
  }
  const { client_id, scope, username } = await consumeCode(deps, params, [storedScopedCode(params.code)])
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

  const authCode = await consumeCode(deps, params, [storedScopedCode(params.code), params.code])
  const isStoredRaw = authCode.code === params.code
  if (isStoredRaw !== (authCode.scope === null) || opensNothing(authCode.scope)) {
    throw refusal('invalid_grant', 'Invalid or expired authorization code')
  }
  const { answer, rows } = newTokenPair(authCode)
  await deps.centralDb.grantOAuthAccess(authCode, rows)
  return answer
}

export const refreshAccessToken = async (
  deps: OAuthDeps,
  params: RefreshTokenParams,
): Promise<TokenResult> => {
  const oldRefresh = await findToken(deps, params.refresh_token)
  if (
    !oldRefresh ||
    oldRefresh.token_type !== 'refresh' ||
    oldRefresh.for_app ||
    opensNothing(oldRefresh.scope)
  ) {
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

const findAccessToken = async (deps: OAuthDeps, token: string): Promise<FoundOAuthToken | null> => {
  const found = await findToken(deps, token)
  return found?.token_type === 'access' ? found : null
}

/** Whose token it is when it is an MCP client's and opens something, or null; an app's never does, whatever its scope. */
export const validateAccessToken = async (deps: OAuthDeps, token: string): Promise<McpTokenOwner | null> => {
  const found = await findAccessToken(deps, token)
  if (!found || found.for_app || opensNothing(found.scope)) return null
  return { scopes: mcpClientScopes(found.scope), username: found.username }
}

/** Whose token it is when it is an app's and holds one of the scopes `anyOf`, or null. */
export const validateScopedToken = async (
  deps: OAuthDeps,
  token: string,
  anyOf: readonly OAuthScope[],
): Promise<ScopedTokenOwner | null> => {
  const found = await findAccessToken(deps, token)
  if (!found?.for_app || found.scope == null) return null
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

const connectionScopes = ({ for_app, scopes }: OAuthConnection): ConnectedApp['scopes'] => {
  if (scopes === null) return null
  if (!for_app) return [...(mcpClientScopes(scopes) ?? [])]
  return oauthScopes.filter((name) => hasOAuthScope(parseOAuthScopes(scopes), name))
}

export const listConnections = async (deps: OAuthDeps, username: string): Promise<ConnectedApp[]> =>
  (await deps.centralDb.listOAuthConnections(username)).map((row) => ({
    client_id: row.client_id,
    connected_at: row.connected_at.toISOString(),
    name: row.client_name,
    scopes: connectionScopes(row),
    website: row.website,
  }))

/** Resolves false when the client held no live token of the user. A code it has not exchanged yet stops working too. */
export const disconnectClient = async (
  deps: OAuthDeps,
  username: string,
  client_id: string,
): Promise<boolean> => (await deps.centralDb.disconnectOAuthClient(username, client_id)) > 0

export const isOAuthAccessToken = (token: string): boolean => token.startsWith(ACCESS_TOKEN_PREFIX)
