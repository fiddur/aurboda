/**
 * Provides endpoints required by the MCP spec for OAuth 2.1 authorization
 * server discovery, authorization, token exchange, and dynamic client
 * registration. Endpoints are mounted at the domain root level. Authorization
 * itself happens in the web app: `/authorize` only hands the request to its
 * sign-in and consent page.
 */
import {
  type OAuthAppTokenResponse,
  type OAuthAuthorizationServerMetadata,
  type OAuthAuthorizeQuery,
  type OAuthClientRegistrationBody,
  oauthClientRegistrationBodySchema,
  type OAuthClientRegistrationResponse,
  type OAuthError,
  type OAuthProtectedResourceMetadata,
  oauthScopes,
  type OAuthTokenBody,
  type OAuthTokenResponse,
} from '@aurboda/api-spec'
import express, { type Request, type Response } from 'express'

import type { CentralDb } from '../services/central-db.ts'

import { logHiddenError, routeErrorMessage } from '../http-error.ts'
import {
  exchangeAuthorizationCode,
  isOAuthRefusal,
  refreshAccessToken,
  registerClient,
} from '../services/oauth.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'

export interface OAuthRouterDeps {
  centralDb: CentralDb
  webHost: string
}

const INVALID_CLIENT_METADATA: OAuthError = {
  error: 'invalid_client_metadata',
  error_description:
    'client_name (at most 200 characters) and redirect_uris (1 to 10 web or app-scheme URIs of at most 2000 characters each) are required',
}

const AUTHORIZE_PARAMS = [
  'client_id',
  'redirect_uri',
  'state',
  'code_challenge',
  'code_challenge_method',
  'scope',
] as const

const TOKEN_PARAMS = [
  'client_id',
  'client_secret',
  'code',
  'code_verifier',
  'grant_type',
  'redirect_uri',
  'refresh_token',
] as const satisfies (keyof OAuthTokenBody)[]

/** A client drops its refresh token on `invalid_grant`, so a failure of the server's own is never one. */
const refuseToken = (res: Response<OAuthError>, error: unknown): void => {
  if (isOAuthRefusal(error)) {
    res
      .status(error.oauth_error === 'invalid_client' ? 401 : 400)
      .json({ error: error.oauth_error, error_description: error.message })
    return
  }
  logHiddenError('POST /token', error)
  res
    .status(500)
    .json({ error: 'server_error', error_description: routeErrorMessage(error, 'Token exchange failed') })
}

export const createOAuthRouter = (deps: OAuthRouterDeps): TypedRouter => {
  const { centralDb, webHost } = deps
  const router = typedRouter()
  const oauthDeps = { centralDb }

  const protectedResourceMetadata = (_req: Request, res: Response<OAuthProtectedResourceMetadata>) => {
    res.json({
      resource: `${webHost}/mcp`,
      authorization_servers: [webHost],
      bearer_methods_supported: ['header'],
    })
  }
  router.get('/.well-known/oauth-protected-resource', protectedResourceMetadata)
  router.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata)

  router.get<Record<string, never>, OAuthAuthorizationServerMetadata>(
    '/.well-known/oauth-authorization-server',
    (_req, res) => {
      const issuer = webHost
      res.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [...oauthScopes],
        revocation_endpoint: `${issuer}/oauth/revoke`,
        revocation_endpoint_auth_methods_supported: ['client_secret_post'],
      })
    },
  )

  router.get<Record<string, never>, string, unknown, Partial<OAuthAuthorizeQuery>>(
    '/authorize',
    (req, res) => {
      const value = (name: (typeof AUTHORIZE_PARAMS)[number]): string => {
        const raw: unknown = req.query[name]
        return typeof raw === 'string' ? raw : ''
      }

      if (
        !value('client_id') ||
        !value('redirect_uri') ||
        !value('code_challenge') ||
        !value('code_challenge_method')
      ) {
        res.status(400).send('Missing required OAuth parameters')
        return
      }

      const params = new URLSearchParams()
      for (const name of AUTHORIZE_PARAMS) {
        if (value(name)) params.set(name, value(name))
      }
      res.redirect(302, `${webHost}/oauth/authorize?${params}`)
    },
  )

  router.post<
    Record<string, never>,
    OAuthAppTokenResponse | OAuthError | OAuthTokenResponse,
    Partial<OAuthTokenBody>
  >('/token', express.urlencoded({ extended: false }), async (req, res) => {
    const body = req.body ?? {}
    if (TOKEN_PARAMS.some((name) => Array.isArray(body[name]))) {
      res.status(400).json({ error: 'invalid_request', error_description: 'A parameter is given twice' })
      return
    }
    const { grant_type } = body
    if (!grant_type) {
      res.status(400).json({ error: 'invalid_request', error_description: 'Missing grant_type' })
      return
    }

    try {
      if (grant_type === 'authorization_code') {
        const { code, client_id, client_secret, redirect_uri, code_verifier } = body
        if (!code || !client_id || !redirect_uri || !code_verifier) {
          res.status(400).json({ error: 'invalid_request', error_description: 'Missing required parameters' })
          return
        }

        const result = await exchangeAuthorizationCode(oauthDeps, {
          code,
          client_id,
          ...(typeof client_secret === 'string' ? { client_secret } : {}),
          redirect_uri,
          code_verifier,
        })

        res.json(result)
      } else if (grant_type === 'refresh_token') {
        const { refresh_token, client_id } = body
        if (!refresh_token || !client_id) {
          res.status(400).json({ error: 'invalid_request', error_description: 'Missing required parameters' })
          return
        }

        const result = await refreshAccessToken(oauthDeps, { refresh_token, client_id })
        res.json(result)
      } else {
        res.status(400).json({ error: 'unsupported_grant_type' })
      }
    } catch (error) {
      refuseToken(res, error)
    }
  })

  // Dynamic client registration (RFC 7591)
  router.post<
    Record<string, never>,
    OAuthClientRegistrationResponse | OAuthError,
    OAuthClientRegistrationBody
  >('/register', express.json({ limit: '16kb' }), async (req, res) => {
    const parsed = oauthClientRegistrationBodySchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json(INVALID_CLIENT_METADATA)
      return
    }

    try {
      const { client_name, redirect_uris } = parsed.data
      const result = await registerClient(oauthDeps, { client_name, redirect_uris })

      res.status(201).json(result)
    } catch (error) {
      console.error('OAuth client registration failed:', error)
      res
        .status(400)
        .json({ error: 'invalid_client_metadata', error_description: 'The client could not be registered' })
    }
  })

  return router
}
