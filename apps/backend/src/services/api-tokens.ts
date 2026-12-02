import type { ApiToken } from '@aurboda/api-spec'

import { UUID_RE } from '@aurboda/api-spec'
import { createHash, randomBytes } from 'node:crypto'

import type { ApiTokenRow, ApiTokensApi } from './central-api-tokens.ts'

export const API_TOKEN_PREFIX = 'aur_pat_'
export const MAX_API_TOKENS_PER_USER = 50
/** A location post every few seconds must not write the token's row every time. */
export const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000

export interface ApiTokensDeps {
  centralDb: Pick<
    ApiTokensApi,
    | 'countApiTokens'
    | 'createApiToken'
    | 'deleteApiToken'
    | 'findApiTokenByHash'
    | 'listApiTokens'
    | 'touchApiToken'
  >
  now: () => Date
}

export type CreateApiTokenResult =
  | { ok: true; token: string; api_token: ApiToken }
  | { ok: false; reason: 'too_many' }

export const isApiToken = (token: string): boolean => token.startsWith(API_TOKEN_PREFIX)

export const hashApiToken = (token: string): string => createHash('sha256').update(token).digest('hex')

const generateApiToken = (): string => API_TOKEN_PREFIX + randomBytes(32).toString('base64url')

const serializeApiToken = (row: ApiTokenRow): ApiToken => ({
  created_at: row.created_at.toISOString(),
  id: row.id,
  last_used_at: row.last_used_at?.toISOString() ?? null,
  name: row.name,
})

export const createApiToken = async (
  deps: Pick<ApiTokensDeps, 'centralDb'>,
  username: string,
  name: string,
): Promise<CreateApiTokenResult> => {
  if ((await deps.centralDb.countApiTokens(username)) >= MAX_API_TOKENS_PER_USER) {
    return { ok: false, reason: 'too_many' }
  }
  const token = generateApiToken()
  const row = await deps.centralDb.createApiToken({ name, token_hash: hashApiToken(token), username })
  return { api_token: serializeApiToken(row), ok: true, token }
}

export const listApiTokens = async (
  deps: Pick<ApiTokensDeps, 'centralDb'>,
  username: string,
): Promise<ApiToken[]> => (await deps.centralDb.listApiTokens(username)).map(serializeApiToken)

export const revokeApiToken = async (
  deps: Pick<ApiTokensDeps, 'centralDb'>,
  username: string,
  id: string,
): Promise<boolean> => UUID_RE.test(id) && deps.centralDb.deleteApiToken(username, id)

/** The username the token belongs to, or null for anything that is not a live API token. */
export const resolveApiToken = async (deps: ApiTokensDeps, token: string): Promise<string | null> => {
  if (!isApiToken(token)) return null
  const found = await deps.centralDb.findApiTokenByHash(hashApiToken(token))
  if (!found) return null
  const stale =
    found.last_used_at === null ||
    deps.now().getTime() - found.last_used_at.getTime() > LAST_USED_RESOLUTION_MS
  if (stale) {
    deps.centralDb.touchApiToken(found.id).catch((err: unknown) => {
      console.error('Failed to record API token use:', err)
    })
  }
  return found.username
}
