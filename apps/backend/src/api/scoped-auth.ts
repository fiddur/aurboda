import type { MastodonError, OAuthScope } from '@aurboda/api-spec'

import { hasOAuthScope, oauthScopes } from '@aurboda/api-spec'

import type { AnyMiddleware } from '../typed-router.ts'

import { httpError } from '../http-error.ts'
import { type AccountGate, requestRefusal } from '../services/account-gate.ts'
import { type OAuthDeps, validateScopedToken } from '../services/oauth.ts'

export interface ScopedAuthDeps {
  oauth: OAuthDeps
  isDeletedUser: (user: string) => boolean
  accountGate?: AccountGate
}

/** Lets a request through that carries the token of a connected app holding one of the scopes. */
export type ScopedAuth = (anyOf: readonly OAuthScope[]) => AnyMiddleware

/**
 * Takes only the token a person gave a connected app: a session, API or MCP token is a 401 here, as
 * the app's token is everywhere else. Sets `req.user` and `req.app_client_id`.
 */
export const createScopedAuth =
  ({ accountGate, isDeletedUser, oauth }: ScopedAuthDeps): ScopedAuth =>
  (anyOf) =>
  async (req, res, next) => {
    const refuse = (status: number, error: string) => {
      const body: MastodonError = { error }
      res.status(status).json(body)
    }
    try {
      const token = /^bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1]
      const owner = token === undefined ? null : await validateScopedToken(oauth, token, oauthScopes)
      if (!owner || isDeletedUser(owner.username)) return refuse(401, 'The access token is invalid')
      if (!anyOf.some((scope) => hasOAuthScope(owner.scopes, scope))) {
        return refuse(403, 'This action is outside the authorized scopes')
      }
      const readOnly = await requestRefusal(accountGate, owner.username, {
        method: req.method,
        path: req.baseUrl + req.path,
      })
      if (readOnly) return refuse(402, readOnly.error)
      req.user = owner.username
      req.app_client_id = owner.client_id
    } catch (err) {
      console.error('Could not authenticate a request of a connected app:', err)
      return next(httpError(503, 'Service unavailable'))
    }
    next()
  }
