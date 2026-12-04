/**
 * Provides endpoints required by the MCP spec for OAuth 2.1 authorization
 * server discovery, authorization, token exchange, and dynamic client
 * registration. Endpoints are mounted at the domain root level. Authorization
 * itself happens in the web app: `/authorize` only hands the request to its
 * sign-in and consent page.
 */
import express, { Router, type Request, type Response } from 'express'

import type { CentralDb } from '../services/central-db.ts'

import { exchangeAuthorizationCode, refreshAccessToken, registerClient } from '../services/oauth.ts'

export interface OAuthRouterDeps {
  centralDb: CentralDb
  webHost: string
}

const AUTHORIZE_PARAMS = [
  'client_id',
  'redirect_uri',
  'state',
  'code_challenge',
  'code_challenge_method',
] as const

export const createOAuthRouter = (deps: OAuthRouterDeps): Router => {
  const { centralDb, webHost } = deps
  const router = Router()
  const oauthDeps = { centralDb }

  const protectedResourceMetadata = (_req: Request, res: Response) => {
    res.json({
      resource: `${webHost}/mcp`,
      authorization_servers: [webHost],
      bearer_methods_supported: ['header'],
    })
  }
  router.get('/.well-known/oauth-protected-resource', protectedResourceMetadata)
  router.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata)

  router.get('/.well-known/oauth-authorization-server', (_req: Request, res: Response) => {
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
    })
  })

  router.get('/authorize', (req: Request, res: Response) => {
    const value = (name: string): string => {
      const raw = req.query[name]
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
  })

  router.post('/token', express.urlencoded({ extended: false }), async (req: Request, res: Response) => {
    const body = req.body ?? {}
    const { grant_type } = body
    if (!grant_type) {
      res.status(400).json({ error: 'invalid_request', error_description: 'Missing grant_type' })
      return
    }

    try {
      if (grant_type === 'authorization_code') {
        const { code, client_id, redirect_uri, code_verifier } = body
        if (!code || !client_id || !redirect_uri || !code_verifier) {
          res.status(400).json({ error: 'invalid_request', error_description: 'Missing required parameters' })
          return
        }

        const result = await exchangeAuthorizationCode(oauthDeps, {
          code,
          client_id,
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
      const message = error instanceof Error ? error.message : 'Token exchange failed'
      res.status(400).json({ error: 'invalid_grant', error_description: message })
    }
  })

  // Dynamic client registration (RFC 7591)
  router.post('/register', express.json(), async (req: Request, res: Response) => {
    const { client_name, redirect_uris } = req.body ?? {}

    if (!client_name || !redirect_uris || !Array.isArray(redirect_uris) || redirect_uris.length === 0) {
      res.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'client_name and redirect_uris are required',
      })
      return
    }

    try {
      const result = await registerClient(oauthDeps, {
        client_name,
        redirect_uris,
      })

      res.status(201).json(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Registration failed'
      res.status(400).json({ error: 'invalid_client_metadata', error_description: message })
    }
  })

  return router
}
