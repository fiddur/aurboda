import type { Response } from 'express'

/**
 * The part of Mastodon's API an app signs people in with: it registers, exchanges the code of a
 * user who allowed it for a token of its scopes, and revokes that token.
 */
import {
  type MastodonAppBody,
  mastodonAppBodySchema,
  type MastodonAppResponse,
  type OAuthAppTokenBody,
  oauthAppTokenBodySchema,
  type OAuthAppTokenResponse,
  type OAuthError,
  type OAuthRevokeBody,
  oauthRevokeBodySchema,
  type OAuthRevokeResponse,
  type PlainError,
} from '@aurboda/api-spec'

import {
  exchangeAppCode,
  isOAuthRefusal,
  type OAuthDeps,
  registerApp,
  revokeAppToken,
  verifyApp,
} from '../services/oauth.ts'
import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { noStore, readBody } from './app-request.ts'

const redirectUriList = (uris: string | string[]): string[] =>
  typeof uris === 'string' ? uris.split(/\s+/).filter((uri) => uri !== '') : uris

const refuse = (res: Response<OAuthError>, err: unknown): void => {
  if (!isOAuthRefusal(err)) throw err
  res
    .status(err.oauth_error === 'invalid_client' ? 401 : 400)
    .json({ error: err.oauth_error, error_description: err.message })
}

export const createOAuthAppsRouter = (deps: OAuthDeps): TypedRouter => {
  const router = typedRouter()

  router.post<Record<string, never>, MastodonAppResponse | PlainError, MastodonAppBody>(
    '/v1/apps',
    noStore,
    readBody('The request body could not be read'),
    async (req, res) => {
      const parsed = mastodonAppBodySchema.safeParse(req.body)
      if (!parsed.success) {
        res.status(422).json({
          error: 'client_name (at most 255 characters) and redirect_uris are required',
        })
        return
      }
      const { redirect_uris, ...input } = parsed.data
      const result = await registerApp(deps, { ...input, redirect_uris: redirectUriList(redirect_uris) })
      if (!result.ok) {
        res.status(422).json({ error: result.error })
        return
      }
      const { app } = result
      res.json({
        client_id: app.client_id,
        client_secret: app.client_secret,
        client_secret_expires_at: 0,
        id: app.client_id,
        name: app.client_name,
        redirect_uri: app.redirect_uris.join('\n'),
        redirect_uris: app.redirect_uris,
        scopes: app.scopes,
        website: app.website,
      })
    },
  )

  router.post<Record<string, never>, OAuthAppTokenResponse | OAuthError, OAuthAppTokenBody>(
    '/oauth/token',
    noStore,
    readBody('invalid_request'),
    async (req, res) => {
      const parsed = oauthAppTokenBodySchema.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request', error_description: 'Missing grant_type' })
        return
      }
      const { client_id, client_secret, code, code_verifier, grant_type, redirect_uri } = parsed.data

      if (grant_type === 'client_credentials') {
        const registered =
          !!client_id && !!client_secret && (await verifyApp(deps, { client_id, client_secret }))
        if (registered) res.status(400).json({ error: 'unsupported_grant_type' })
        else res.status(401).json({ error: 'invalid_client' })
        return
      }
      if (grant_type !== 'authorization_code') {
        res.status(400).json({ error: 'unsupported_grant_type' })
        return
      }
      if (!client_id || !client_secret || !code || !code_verifier || !redirect_uri) {
        res.status(400).json({ error: 'invalid_request', error_description: 'Missing required parameters' })
        return
      }

      try {
        res.json(await exchangeAppCode(deps, { client_id, client_secret, code, code_verifier, redirect_uri }))
      } catch (err) {
        refuse(res, err)
      }
    },
  )

  router.post<Record<string, never>, OAuthError | OAuthRevokeResponse, OAuthRevokeBody>(
    '/oauth/revoke',
    noStore,
    readBody('invalid_request'),
    async (req, res) => {
      const parsed = oauthRevokeBodySchema.safeParse(req.body)
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_request', error_description: 'Missing required parameters' })
        return
      }
      try {
        await revokeAppToken(deps, parsed.data)
        res.json({})
      } catch (err) {
        refuse(res, err)
      }
    },
  )

  return router
}
