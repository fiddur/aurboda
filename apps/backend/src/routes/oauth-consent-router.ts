import {
  type BaseResponse,
  type ConnectedAppsResponse,
  type OAuthAuthorizationBody,
  oauthAuthorizationBodySchema,
  type OAuthAuthorizationResponse,
  type OAuthClientInfoResponse,
} from '@aurboda/api-spec'

import type { OAuthDeps } from '../services/oauth.ts'
import type { AnyMiddleware, TypedRouter } from '../typed-router.ts'

import { sessionOnly } from '../api/session-only.ts'
import { auditInfo } from '../services/audit-log.ts'
import { authorizeClient, disconnectClient, getClientInfo, listConnections } from '../services/oauth.ts'
import { typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

/**
 * The web app's consent page for an MCP client or an app: `/authorize` sends the browser there, and
 * the signed-in user allows the client here, so every way of signing in works for it too. The
 * clients allowed are listed and disconnected here as well.
 */
export const createOAuthConsentRouter = (
  authMiddleware: AnyMiddleware,
  deps: OAuthDeps,
  audit: typeof auditInfo = auditInfo,
): TypedRouter => {
  const router = typedRouter()

  router.get<{ client_id: string }, OAuthClientInfoResponse>(
    '/clients/:client_id',
    authMiddleware,
    async (req, res) => {
      const client = await getClientInfo(deps, req.user!, req.params.client_id)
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
      res.json({ access: result.access, redirect_url: result.redirect_url, success: true })
    },
  )

  router.get<Record<string, never>, ConnectedAppsResponse>(
    '/connections',
    authMiddleware,
    async (req, res) => {
      res.json({ apps: await listConnections(deps, req.user!), success: true })
    },
  )

  router.delete<{ client_id: string }, BaseResponse>(
    '/connections/:client_id',
    authMiddleware,
    async (req, res) => {
      const { client_id } = req.params
      if (!(await disconnectClient(deps, req.user!, client_id))) {
        res.status(404).json({ error: 'No such connected app', success: false })
        return
      }
      void audit(req.user!, 'auth', 'Connected app disconnected', { client_id })
      res.json({ success: true })
    },
  )

  return router
}
