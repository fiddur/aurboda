import {
  type OAuthAuthorizationBody,
  oauthAuthorizationBodySchema,
  type OAuthAuthorizationResponse,
  type OAuthClientInfoResponse,
} from '@aurboda/api-spec'

import type { OAuthDeps } from '../services/oauth.ts'
import type { AnyMiddleware, TypedRouter } from '../typed-router.ts'

import { sessionOnly } from '../api/session-only.ts'
import { authorizeClient, getClientInfo } from '../services/oauth.ts'
import { typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

/**
 * The web app's consent page for an MCP client: `/authorize` sends the browser there, and the
 * signed-in user allows the client here, so every way of signing in works for MCP too.
 */
export const createOAuthConsentRouter = (authMiddleware: AnyMiddleware, deps: OAuthDeps): TypedRouter => {
  const router = typedRouter()

  router.get<{ client_id: string }, OAuthClientInfoResponse>(
    '/clients/:client_id',
    authMiddleware,
    async (req, res) => {
      const client = await getClientInfo(deps, req.params.client_id)
      if (!client) {
        res.status(404).json({ error: 'Unknown client_id', success: false })
        return
      }
      res.json({ ...client, success: true })
    },
  )

  router.post<Record<string, never>, OAuthAuthorizationResponse, OAuthAuthorizationBody>(
    '/authorizations',
    authMiddleware,
    sessionOnly,
    validateBody(oauthAuthorizationBodySchema),
    async (req, res) => {
      const result = await authorizeClient(deps, { ...req.body, username: req.user! })
      if (!result.ok) {
        res.status(400).json({ error: result.error, success: false })
        return
      }
      res.json({ redirect_url: result.redirect_url, success: true })
    },
  )

  return router
}
