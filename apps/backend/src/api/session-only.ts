import type { AnyMiddleware } from '../typed-router.ts'

import { httpError } from '../http-error.ts'
import { isApiTokenRequest } from '../services/bearer-user.ts'

export const SESSION_ONLY_MESSAGE =
  'An API token cannot change how the account is signed in to. Sign in to do this.'

export const SESSION_ONLY_MCP_CLIENT_MESSAGE =
  'A connected MCP client cannot change how the account is signed in to. Sign in to Aurboda to do this.'

/**
 * Goes after the auth middleware on every route that creates or changes a way into the account
 * (a token, a passkey, a linked provider, an MCP client, the recovery address). What such a route
 * hands out would outlive the revocation of the API token that asked for it.
 */
export const sessionOnly: AnyMiddleware = (req, _res, next) =>
  isApiTokenRequest(req) ? next(httpError(403, SESSION_ONLY_MESSAGE)) : next()
