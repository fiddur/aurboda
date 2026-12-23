/**
 * The OAuth2 authorization-code plumbing a data source's client builds on: the grant stored per user, a
 * single-flight refresh, the connect URL with a signed state, the callback hand-over, `complete` and
 * `disconnect`. What differs between providers is the `OAuth2ProviderSpec`. See
 * docs/adding-a-data-source.md.
 */
import type { Request, Response } from 'express'

import { addSeconds, isAfter } from 'date-fns'

import type { OAuthToken } from '../db/types.ts'

import {
  clearSyncAuthFailures,
  deleteOAuthToken,
  getOAuthToken,
  initializeSchema,
  markOAuthTokenRefused,
  schemaInitialized,
  upsertOAuthToken,
} from '../db/index.ts'
import { auditWarn } from './audit-log.ts'
import {
  handOverOAuthCallback,
  type OAuthCompletion,
  type OAuthHandOverProvider,
} from './oauth-completion.ts'
import { redactSecrets } from './redact.ts'
import { signOAuthState, verifyOAuthState } from './signed-oauth-state.ts'

/** Refresh an access token this close to expiry rather than risk a refusal mid-sync. */
export const TOKEN_EXPIRY_BUFFER_SECONDS = 100

export interface OAuth2Credentials {
  clientId: string
  clientSecret: string
}

/** The admin-configured OAuth app, or null when the server has none. */
export type OAuth2CredentialGetter = () => Promise<OAuth2Credentials | null>

export interface OAuth2TokenBody {
  access_token: string
  expires_in: number
  refresh_token?: string
  scope?: string
}

export interface OAuth2ClientDeps {
  fetch: typeof fetch
  getOAuthToken: (user: string, provider: string) => Promise<OAuthToken | null>
  upsertOAuthToken: (user: string, token: OAuthToken) => Promise<void>
  deleteOAuthToken: (user: string, provider: string) => Promise<unknown>
  markOAuthTokenRefused: (user: string, provider: string, refreshToken?: string) => Promise<void>
  clearSyncAuthFailures: (user: string, providers: string[]) => Promise<void>
  ensureUserSchema: (user: string) => Promise<void>
  auditWarn: typeof auditWarn
  now: () => Date
}

export const defaultOAuth2ClientDeps = (): OAuth2ClientDeps => ({
  auditWarn,
  clearSyncAuthFailures,
  deleteOAuthToken,
  ensureUserSchema: async (user) => {
    if (!(await schemaInitialized(user))) await initializeSchema(user)
  },
  fetch: (...args) => fetch(...args),
  getOAuthToken,
  markOAuthTokenRefused,
  now: () => new Date(),
  upsertOAuthToken,
})

export interface OAuth2ProviderSpec<Token extends OAuth2TokenBody = OAuth2TokenBody> {
  /** The `oauth_tokens` provider, also the `/data-sources/<provider>` page and `/auth/<provider>cb`. */
  provider: OAuthHandOverProvider
  /** The provider's name in messages. */
  label: string
  authorizeUrl: string
  scopes: readonly string[]
  /** How the provider joins scopes, in the authorize URL and in a token answer. */
  scopeSeparator: ' ' | ','
  extraAuthorizeParams?: Record<string, string>
  /** Posts a token request (code exchange or refresh) and answers the token, or throws the provider's error. */
  tokenRequest: (form: Record<string, string>) => Promise<Token>
  /** Whether a failed refresh means the provider turned the grant down for good. */
  isRefusal: (error: unknown) => boolean
  /**
   * Maps the provider's user id to the Aurboda user, for webhooks: `externalId` runs before the grant is
   * stored, `save` after, and a failure of either fails the connection.
   */
  linkAccount?: {
    externalId: (token: Token) => Promise<string>
    save: (externalId: string, user: string) => Promise<void>
  }
  /** Runs once a connection is complete; it must not throw for a failure that leaves the connection usable. */
  onConnected?: (user: string, token: Token) => Promise<void>
  /** Withdraws the access at the provider, on disconnect and when a connection fails after the code exchange. */
  revoke?: (accessToken: string) => Promise<void>
  /** Clears what the provider keeps beside the grant, after the grant is deleted. */
  onDisconnected?: (user: string) => Promise<void>
}

/** The OAuth callback URL, which the admin registers with the provider. */
export const oauthRedirectUri = (apiBaseUrl: string, provider: string): string =>
  `${apiBaseUrl}/auth/${provider}cb`

/** A form-encoded POST to a token endpoint, the answer's JSON on success and `toError(response)` thrown otherwise. */
export const postTokenForm = async <Token extends OAuth2TokenBody = OAuth2TokenBody>(
  fetchFn: typeof fetch,
  url: string,
  form: Record<string, string>,
  toError: (response: globalThis.Response) => Promise<Error>,
): Promise<Token> => {
  const response = await fetchFn(url, {
    body: new URLSearchParams(form),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    method: 'POST',
  })
  if (!response.ok) throw await toError(response)
  return (await response.json()) as Token
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const createOAuth2Client = <Token extends OAuth2TokenBody>(
  spec: OAuth2ProviderSpec<Token>,
  getCredentials: OAuth2CredentialGetter,
  apiBaseUrl: string,
  overrides: Partial<OAuth2ClientDeps> = {},
) => {
  const deps: OAuth2ClientDeps = { ...defaultOAuth2ClientDeps(), ...overrides }
  const { label, provider } = spec
  const redirectUri = oauthRedirectUri(apiBaseUrl, provider)
  const refreshing = new Map<string, Promise<string>>()

  const storeGrant = async (user: string, token: OAuth2TokenBody): Promise<void> => {
    await deps.upsertOAuthToken(user, {
      access_token: token.access_token,
      expires_at: addSeconds(deps.now(), token.expires_in),
      provider,
      refresh_token: token.refresh_token,
      scopes: token.scope ? token.scope.split(spec.scopeSeparator) : undefined,
    })
  }

  const liveGrant = async (user: string): Promise<OAuthToken | null> => {
    const grant = await deps.getOAuthToken(user, provider)
    return grant && grant.access_token !== '' ? grant : null
  }

  /** One refresh per user at a time: providers that rotate refresh tokens refuse the second. */
  const refreshGrant = (user: string, refreshToken: string): Promise<string> => {
    const inFlight = refreshing.get(user)
    if (inFlight) return inFlight
    const run = (async () => {
      const credentials = await getCredentials()
      if (!credentials) {
        throw new Error(`A ${label} grant exists but the server has no ${label} app configured`)
      }
      try {
        const token = await spec.tokenRequest({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        })
        await storeGrant(user, { ...token, refresh_token: token.refresh_token ?? refreshToken })
        return token.access_token
      } catch (error) {
        if (spec.isRefusal(error)) await deps.markOAuthTokenRefused(user, provider, refreshToken)
        throw error
      }
    })().finally(() => refreshing.delete(user))
    refreshing.set(user, run)
    return run
  }

  const getAccessToken = async (user: string): Promise<string> => {
    const grant = await liveGrant(user)
    if (!grant) throw new Error(`${label} is not connected`)
    const stillValid =
      grant.expires_at !== undefined &&
      isAfter(addSeconds(grant.expires_at, -TOKEN_EXPIRY_BUFFER_SECONDS), deps.now())
    if (stillValid || !grant.refresh_token) return grant.access_token
    return refreshGrant(user, grant.refresh_token)
  }

  const verifyState = (state: string, secret: string): string | null =>
    verifyOAuthState(state, { provider }, secret, deps.now())

  return {
    redirectUri,

    async isConfigured(): Promise<boolean> {
      return (await getCredentials()) !== null
    },

    async isConnected(user: string): Promise<boolean> {
      return (await liveGrant(user)) !== null
    },

    liveGrant,
    getAccessToken,
    refreshGrant,

    async getAuthorizeUrl(req: Request, res: Response) {
      const user = req.user
      if (!user) {
        res.status(401).json({ error: 'Not authenticated', success: false })
        return
      }
      const credentials = await getCredentials()
      if (!credentials) {
        res
          .status(400)
          .json({ error: `${label} not configured — set credentials in Admin Settings`, success: false })
        return
      }
      const location = new URL(spec.authorizeUrl)
      const params = {
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: spec.scopes.join(spec.scopeSeparator),
        ...spec.extraAuthorizeParams,
        state: signOAuthState({ provider, user }, credentials.clientSecret, deps.now()),
      }
      for (const [key, value] of Object.entries(params)) location.searchParams.append(key, value)
      res.json({ success: true, url: location.toString() })
    },

    /** The redirect carries no Aurboda login, so it only hands the code and state to the signed-in page. */
    async authCb(req: Request, res: Response) {
      const target = await handOverOAuthCallback(req.query, provider, async (state) => {
        const credentials = await getCredentials()
        if (!credentials) return 'not_configured'
        return verifyState(state, credentials.clientSecret) ? null : 'invalid_state'
      })
      return res.redirect(target)
    },

    /** Links the provider's account to `user`, who must be the user that started the sign-in. */
    async complete(user: string, code: string, state: string): Promise<OAuthCompletion> {
      const credentials = await getCredentials()
      if (!credentials) return { ok: false, reason: 'not_configured' }
      const stateUser = verifyState(state, credentials.clientSecret)
      if (!stateUser) return { ok: false, reason: 'invalid_state' }
      if (stateUser !== user) {
        await deps.auditWarn(user, 'auth', `${label} sign-in started by another account was refused`)
        return { ok: false, reason: 'wrong_user' }
      }

      await deps.ensureUserSchema(user)
      const grant = { accessToken: '', stored: false }
      let token: Token
      try {
        token = await spec.tokenRequest({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        })
        grant.accessToken = token.access_token
        const externalId = spec.linkAccount ? await spec.linkAccount.externalId(token) : null
        await storeGrant(user, token)
        grant.stored = true
        if (spec.linkAccount && externalId) await spec.linkAccount.save(externalId, user)
        await deps.clearSyncAuthFailures(user, [provider])
      } catch (failure) {
        const redact = (error: unknown) =>
          redactSecrets(errorText(error), [credentials.clientSecret, code, grant.accessToken])
        await deps.auditWarn(user, 'auth', `${label} OAuth connection failed`, { error: redact(failure) })
        if (grant.accessToken && spec.revoke) {
          try {
            await spec.revoke(grant.accessToken)
          } catch (revokeFailure) {
            await deps.auditWarn(
              user,
              'auth',
              `${label} access could not be revoked after the connection failed`,
              {
                error: redact(revokeFailure),
              },
            )
          }
        }
        if (grant.stored) await deps.deleteOAuthToken(user, provider)
        return { ok: false, reason: 'auth_failed' }
      }

      await spec.onConnected?.(user, token)
      return { ok: true }
    },

    /**
     * Revokes the access at the provider (best effort), then deletes the grant and what the provider keeps
     * beside it. A grant the provider no longer honours must not keep the local connection alive.
     */
    async disconnect(user: string): Promise<void> {
      const grant = await deps.getOAuthToken(user, provider)
      if (grant && grant.access_token !== '' && spec.revoke) {
        let accessToken = grant.access_token
        try {
          accessToken = await getAccessToken(user)
          await spec.revoke(accessToken)
        } catch (error) {
          const credentials = await getCredentials().catch(() => null)
          await deps.auditWarn(user, 'auth', `${label} access could not be revoked`, {
            error: redactSecrets(errorText(error), [
              accessToken,
              grant.access_token,
              grant.refresh_token ?? '',
              credentials?.clientSecret ?? '',
            ]),
          })
        }
      }
      if (grant) await deps.deleteOAuthToken(user, provider)
      await spec.onDisconnected?.(user)
      await deps.clearSyncAuthFailures(user, [provider])
    },
  }
}

export type OAuth2Client = ReturnType<typeof createOAuth2Client>
