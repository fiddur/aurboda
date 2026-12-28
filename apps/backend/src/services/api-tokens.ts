import type { ApiToken, CreateApiTokenBody, TokenNeed, UpdateApiTokenBody } from '@aurboda/api-spec'

import { isTokenScope, tokenScopeInfo, tokenScopesAllow, UUID_RE } from '@aurboda/api-spec'
import { randomBytes } from 'node:crypto'

import type { ApiTokenRow, ApiTokensApi, FoundApiToken } from './central-api-tokens.ts'

import { plainTokenHash, storedTokenHash, tokenHashCandidates } from './api-token-hash.ts'

export const API_TOKEN_PREFIX = 'aur_pat_'
export const MAX_API_TOKENS_PER_USER = 50
/** A location post every few seconds must not write the token's row every time. */
export const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000
/** Longer than a deploy overlap, in which the version before expiries does not refuse an expired token. */
const MIN_EXPIRY_MS = 60 * 60 * 1000
const MAX_EXPIRY_YEARS = 10

export const isApiToken = (token: string): boolean => token.startsWith(API_TOKEN_PREFIX)

const generateApiToken = (): string => API_TOKEN_PREFIX + randomBytes(32).toString('base64url')

const isExpired = ({ expires_at }: { expires_at: Date | null }, now: Date): boolean =>
  expires_at !== null && !(expires_at.getTime() > now.getTime())

const serializeApiToken = (row: ApiTokenRow, now: Date): ApiToken => ({
  created_at: row.created_at.toISOString(),
  expired: isExpired(row, now),
  expires_at: row.expires_at?.toISOString() ?? null,
  id: row.id,
  last_used_at: row.last_used_at?.toISOString() ?? null,
  name: row.name,
  scopes: row.scopes,
  used_scopes: row.used_scopes ?? [],
  used_scopes_since: row.used_scopes_since?.toISOString() ?? null,
})

export interface ApiTokensDeps {
  centralDb: Pick<
    ApiTokensApi,
    'createApiTokenWithinLimit' | 'deleteApiToken' | 'listApiTokens' | 'updateApiToken'
  >
  now: () => Date
}

interface BadExpiry {
  ok: false
  reason: 'bad_expiry'
  message: string
}

export type CreateApiTokenResult =
  | { ok: true; token: string; api_token: ApiToken }
  | { ok: false; reason: 'too_many' }
  | BadExpiry

type Change<T> = { from: T; to: T }

export interface ApiTokenChanges {
  name?: Change<string>
  scopes?: Change<string[] | null>
  expires_at?: Change<string | null>
}

export type UpdateApiTokenResult =
  | { ok: true; api_token: ApiToken; changes: ApiTokenChanges }
  | { ok: false; reason: 'not_found' }
  | BadExpiry

const badExpiry = (expiresAt: Date | null | undefined, now: Date): BadExpiry | null => {
  if (!expiresAt) return null
  if (!(expiresAt.getTime() - now.getTime() >= MIN_EXPIRY_MS)) {
    return { message: 'The expiry has to be at least an hour from now.', ok: false, reason: 'bad_expiry' }
  }
  const latest = new Date(now)
  latest.setUTCFullYear(latest.getUTCFullYear() + MAX_EXPIRY_YEARS)
  if (expiresAt.getTime() > latest.getTime()) {
    return {
      message: `The expiry can be at most ${MAX_EXPIRY_YEARS} years from now. Leave it out for a token that never expires.`,
      ok: false,
      reason: 'bad_expiry',
    }
  }
  return null
}

const parseExpiry = (expiresAt: string | null | undefined) =>
  typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt

export const createApiToken = async (
  deps: ApiTokensDeps,
  username: string,
  { expires_at, name, scopes = null }: CreateApiTokenBody,
): Promise<CreateApiTokenResult> => {
  const now = deps.now()
  const expiresAt = parseExpiry(expires_at) ?? null
  const refused = badExpiry(expiresAt, now)
  if (refused) return refused
  const token = generateApiToken()
  const row = await deps.centralDb.createApiTokenWithinLimit(
    {
      expires_at: expiresAt,
      name,
      scopes,
      token_hash: storedTokenHash(plainTokenHash(token), { expires_at: expiresAt, scopes }),
      username,
    },
    MAX_API_TOKENS_PER_USER,
  )
  if (!row) return { ok: false, reason: 'too_many' }
  return { api_token: serializeApiToken(row, now), ok: true, token }
}

export const listApiTokens = async (deps: ApiTokensDeps, username: string): Promise<ApiToken[]> => {
  const rows = await deps.centralDb.listApiTokens(username)
  return rows.map((row) => serializeApiToken(row, deps.now()))
}

export const revokeApiToken = async (
  deps: Pick<ApiTokensDeps, 'centralDb'>,
  username: string,
  id: string,
): Promise<boolean> => UUID_RE.test(id) && deps.centralDb.deleteApiToken(username, id)

const changesBetween = (before: ApiToken, after: ApiToken): ApiTokenChanges => ({
  ...(before.name !== after.name && { name: { from: before.name, to: after.name } }),
  ...(JSON.stringify(before.scopes) !== JSON.stringify(after.scopes) && {
    scopes: { from: before.scopes, to: after.scopes },
  }),
  ...(before.expires_at !== after.expires_at && {
    expires_at: { from: before.expires_at, to: after.expires_at },
  }),
})

export const updateApiToken = async (
  deps: ApiTokensDeps,
  username: string,
  id: string,
  { expires_at, name, scopes }: UpdateApiTokenBody,
): Promise<UpdateApiTokenResult> => {
  if (!UUID_RE.test(id)) return { ok: false, reason: 'not_found' }
  const now = deps.now()
  const expiresAt = parseExpiry(expires_at)
  const refused = badExpiry(expiresAt, now)
  if (refused) return refused
  const updated = await deps.centralDb.updateApiToken(username, id, { expires_at: expiresAt, name, scopes })
  if (!updated) return { ok: false, reason: 'not_found' }
  const after = serializeApiToken(updated.after, now)
  return {
    api_token: after,
    changes: changesBetween(serializeApiToken(updated.before, now), after),
    ok: true,
  }
}

const REPLACE_HINT = 'Create another token in Settings under API tokens.'

export const API_TOKEN_EXPIRED_MESSAGE =
  'This API token has expired. Give it a new expiry, or create a new token, in Settings under API tokens.'

/** Why a token with these scopes is refused somewhere they do not open. */
export const apiTokenScopeMessage = (scopes: readonly string[] | null): string => {
  const known = scopes?.find(isTokenScope)
  return known === undefined
    ? `This API token does not have access to this. ${REPLACE_HINT}`
    : `This API token is only for ${tokenScopeInfo[known].name} and is refused here. ${REPLACE_HINT}`
}

/** Without the owner, so that a caller cannot take a refused token for a signed-in user. */
export interface ApiTokenRefusal {
  outcome: 'refused'
  reason: 'expired' | 'wrong_scope'
  status: 401 | 403
  message: string
}

/** Never a bare username: a caller has to look at the outcome before it has a user to act as. */
export type ApiTokenVerdict = { outcome: 'accepted'; user: string } | { outcome: 'unknown' } | ApiTokenRefusal

/** The RFC 6750 `error` of a refusal, for `WWW-Authenticate`. */
export const bearerErrorOf: Readonly<Record<ApiTokenRefusal['reason'], string>> = {
  expired: 'invalid_token',
  wrong_scope: 'insufficient_scope',
}

export interface ApiTokenAuth {
  /** Whose token it is, whatever it may do. Never a permission: use `authorize` to let a request in. */
  find: (token: string) => Promise<FoundApiToken | null>
  /** The verdict on a found token, recording nothing. */
  check: (found: FoundApiToken | null, need: TokenNeed) => ApiTokenVerdict
  /** `check`, recording the use when it is accepted. */
  use: (found: FoundApiToken | null, need: TokenNeed) => ApiTokenVerdict
  /** With an `owner`, a token of anyone else's is unknown, and no use of it is recorded. */
  authorize: (token: string, need: TokenNeed, owner?: string) => Promise<ApiTokenVerdict>
}

export interface ApiTokenAuthDeps {
  centralDb: Pick<ApiTokensApi, 'findApiTokenByHash' | 'recordApiTokenUse'>
  now: () => Date
  /** Account deletion removes the user's tokens only as a best-effort step, so they are refused here too. */
  isDeletedUser: (user: string) => boolean
}

export const createApiTokenAuth = ({ centralDb, isDeletedUser, now }: ApiTokenAuthDeps): ApiTokenAuth => {
  const find: ApiTokenAuth['find'] = async (token) => {
    if (!isApiToken(token)) return null
    const found = await centralDb.findApiTokenByHash(tokenHashCandidates(token))
    return found && !isDeletedUser(found.username) ? found : null
  }

  const check: ApiTokenAuth['check'] = (found, need) => {
    if (!found) return { outcome: 'unknown' }
    if (isExpired(found, now())) {
      return {
        message: API_TOKEN_EXPIRED_MESSAGE,
        outcome: 'refused',
        reason: 'expired',
        status: 401,
      }
    }
    if (!tokenScopesAllow(found.scopes, need)) {
      return {
        message: apiTokenScopeMessage(found.scopes),
        outcome: 'refused',
        reason: 'wrong_scope',
        status: 403,
      }
    }
    return { outcome: 'accepted', user: found.username }
  }

  const isRecorded = ({ last_used_at, used_scopes }: FoundApiToken, need: TokenNeed): boolean =>
    last_used_at !== null &&
    now().getTime() - last_used_at.getTime() <= LAST_USED_RESOLUTION_MS &&
    (used_scopes ?? []).includes(need)

  const use: ApiTokenAuth['use'] = (found, need) => {
    const verdict = check(found, need)
    if (found && verdict.outcome === 'accepted' && !isRecorded(found, need)) {
      centralDb.recordApiTokenUse(found.id, need).catch((err: unknown) => {
        console.error('Failed to record API token use:', err)
      })
    }
    return verdict
  }

  return {
    authorize: async (token, need, owner) => {
      const found = await find(token)
      return owner !== undefined && found?.username !== owner ? { outcome: 'unknown' } : use(found, need)
    },
    check,
    find,
    use,
  }
}
