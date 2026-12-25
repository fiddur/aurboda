import type { Request } from 'express'

import type { Auth } from '../auth.ts'

import { isApiToken } from './api-tokens.ts'

/** The user a request's bearer token names, or null. No deleted-user or other account checks. */
export type BearerUser = (req: Request) => Promise<string | null>

export interface BearerUserDeps {
  auth: Pick<Auth, 'getUsernameFromToken'>
  resolveApiToken: (token: string) => Promise<string | null>
}

const BEARER_PREFIX_LENGTH = 'bearer '.length

export const bearerToken = (header: unknown): string | null =>
  typeof header !== 'string' || /^basic /i.test(header) ? null : header.slice(BEARER_PREFIX_LENGTH)

export const isApiTokenRequest = (req: Request): boolean => {
  const token = bearerToken(req.headers.authorization)
  return token !== null && isApiToken(token)
}

/**
 * The scheme is not checked beyond refusing Basic: clients that send the token after any
 * seven characters have always been accepted. The answer is kept per request, since the
 * audit log, the upload limiter and the auth middleware all ask, and an API token costs a
 * central-DB query; nothing is cached across requests, so a revoked token stops at once.
 */
export const createBearerUser = ({ auth, resolveApiToken }: BearerUserDeps): BearerUser => {
  const answers = new WeakMap<Request, Promise<string | null>>()

  const resolve = async (header: unknown): Promise<string | null> => {
    const token = bearerToken(header)
    if (token === null) return null
    if (isApiToken(token)) return resolveApiToken(token)
    try {
      return auth.getUsernameFromToken(token)
    } catch {
      return null
    }
  }

  return (req) => {
    const known = answers.get(req)
    if (known) return known
    const answer = resolve(req.headers.authorization)
    answers.set(req, answer)
    return answer
  }
}
