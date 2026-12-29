import type { AnyMiddleware } from '../typed-router.ts'

import { httpError } from '../http-error.ts'
import { isApiTokenRequest } from '../services/bearer-user.ts'

export const SESSION_ONLY_MESSAGE =
  'This needs a signed-in session: an API token cannot do it. Sign in to Aurboda and do it there.'

export const SESSION_ONLY_MCP_CLIENT_MESSAGE =
  'This needs a signed-in session: a connected MCP client cannot do it. Sign in to Aurboda and do it there.'

/**
 * Goes after the auth (and admin) middleware on every route in `SESSION_ONLY_OPERATIONS`: those that
 * change a way into an account, hand out or end a whole account, send its notifications to a browser, or
 * change the server's settings or sign-in. What such a route does would outlive the revocation of the API
 * token that asked for it.
 */
export const sessionOnly: AnyMiddleware = (req, _res, next) =>
  isApiTokenRequest(req) ? next(httpError(403, SESSION_ONLY_MESSAGE)) : next()
