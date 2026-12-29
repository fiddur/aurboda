import type { TokenNeed } from '@aurboda/api-spec'
import type { Request } from 'express'

import { operationNeed } from '@aurboda/api-spec'

import type { Auth } from '../auth.ts'
import type { FoundApiToken } from './central-api-tokens.ts'

import { type ApiTokenAuth, type ApiTokenVerdict, isApiToken } from './api-tokens.ts'

/** What a request's bearer token opens. No deleted-user check of a session, and no other account checks. */
export interface BearerAuth {
  /** Whose token it is, whatever it may do. Never a permission: use `authorize` to let a request in. */
  holder: (req: Request) => Promise<string | null>
  /** The verdict, recording no use of the token. */
  check: (req: Request, need: TokenNeed) => Promise<ApiTokenVerdict>
  /** `check`, recording the use of an API token when it is accepted. */
  authorize: (req: Request, need: TokenNeed) => Promise<ApiTokenVerdict>
}

/** An admin's say on a route that is open to others too. A token limited to other things does not carry it. */
export interface AdminSay {
  /** For what an answer shows. */
  sees: (req: Request) => Promise<boolean>
  /** For what is refused without it. An API token is recorded as used for it, so ask only when it decides. */
  acts: (req: Request) => Promise<boolean>
}

export interface BearerAuthDeps {
  auth: SessionAuth
  apiTokens: Pick<ApiTokenAuth, 'check' | 'find' | 'use'>
}

type Credential = { kind: 'session'; user: string } | { kind: 'api_token'; found: FoundApiToken } | null

const BEARER_PREFIX_LENGTH = 'bearer '.length

export const bearerToken = (header: unknown): string | null =>
  typeof header !== 'string' || /^basic /i.test(header) ? null : header.slice(BEARER_PREFIX_LENGTH)

/** The token a request carries, or an empty text. It says nothing about who asks: use it behind `sessionOnly`. */
export const askingToken = (req: Pick<Request, 'headers'>): string =>
  bearerToken(req.headers.authorization) ?? ''

/** What reads a session token. */
export type SessionAuth = Pick<Auth, 'getUsernameFromToken'>

/** Whose valid session token this is, or null. */
export const sessionUser = (auth: SessionAuth, token: string): string | null => {
  try {
    return auth.getUsernameFromToken(token)
  } catch {
    return null
  }
}

/** Whether the session of this token has not been ended. */
export const isSignedIn = (auth: SessionAuth, token: string): boolean => sessionUser(auth, token) !== null

export const isApiTokenRequest = (req: Request): boolean => {
  const token = bearerToken(req.headers.authorization)
  return token !== null && isApiToken(token)
}

/**
 * What the route that matched asks for: its template, not the path of the request, which Express matches without
 * regard to case. `baseUrl` is the mount as the caller typed it; `route-coverage.test.ts` holds that a mount is in
 * lower case and has no parameter. Ask only in the handlers of a route, and never keep the answer: `baseUrl` and
 * `route` differ per mount, and Express leaves `route` set when a route calls `next()`.
 */
export const requestTokenNeed = (req: Request): TokenNeed => {
  const template = (req.route as { path?: unknown } | undefined)?.path
  return typeof template === 'string'
    ? operationNeed(req.method, req.baseUrl.toLowerCase() + template)
    : 'unlisted'
}

/**
 * The scheme is not checked beyond refusing Basic: clients that send the token after any
 * seven characters have always been accepted. The credential is kept per request, since the
 * audit log, the upload limiter and the auth middleware all ask, and an API token costs a
 * central-DB query; nothing is cached across requests, so a revoked token stops at once. It is
 * what was looked up that is kept, never a verdict, which is only good for the need it was asked for.
 */
export const createBearerUser = ({ apiTokens, auth }: BearerAuthDeps): BearerAuth => {
  const credentials = new WeakMap<Request, Promise<Credential>>()

  const resolve = async (header: unknown): Promise<Credential> => {
    const token = bearerToken(header)
    if (token === null) return null
    if (isApiToken(token)) {
      const found = await apiTokens.find(token)
      return found && { found, kind: 'api_token' }
    }
    const user = sessionUser(auth, token)
    return user === null ? null : { kind: 'session', user }
  }

  const credentialOf = (req: Request): Promise<Credential> => {
    const known = credentials.get(req)
    if (known) return known
    const credential = resolve(req.headers.authorization)
    credentials.set(req, credential)
    return credential
  }

  const verdictWith =
    (judge: ApiTokenAuth['check']) =>
    async (req: Request, need: TokenNeed): Promise<ApiTokenVerdict> => {
      const credential = await credentialOf(req)
      if (!credential) return { outcome: 'unknown' }
      return credential.kind === 'session'
        ? { outcome: 'accepted', scopes: null, user: credential.user }
        : judge(credential.found, need)
    }

  return {
    authorize: verdictWith(apiTokens.use),
    check: verdictWith(apiTokens.check),
    holder: async (req) => {
      const credential = await credentialOf(req)
      if (!credential) return null
      return credential.kind === 'session' ? credential.user : credential.found.username
    },
  }
}

export const createAdminSay = (
  bearerAuth: Pick<BearerAuth, 'authorize' | 'check'>,
  isAdmin: (user: string) => Promise<boolean>,
): AdminSay => {
  const say =
    (ask: BearerAuth['check']) =>
    async (req: Request): Promise<boolean> =>
      req.user !== undefined && (await isAdmin(req.user)) && (await ask(req, 'admin')).outcome === 'accepted'
  return { acts: say(bearerAuth.authorize), sees: say(bearerAuth.check) }
}
