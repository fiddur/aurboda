import type {
  ApiToken,
  CreateApiTokenBody,
  TokenNeed,
  TokenScope,
  UpdateApiTokenBody,
} from '@aurboda/api-spec'

import {
  isSourceTokenScope,
  LEGACY_FULL_USE,
  tokenScopeInfo,
  tokenScopes,
  tokenScopesAllow,
  tokenScopesOpenMcp,
  UUID_RE,
} from '@aurboda/api-spec'
import { randomBytes } from 'node:crypto'

import type { ApiTokenRow, ApiTokensApi, FoundApiToken } from './central-api-tokens.ts'

import { plainTokenHash, storedTokenHash, tokenHashCandidates } from './api-token-hash.ts'

export const API_TOKEN_PREFIX = 'aur_pat_'
export const MAX_API_TOKENS_PER_USER = 50
/** A location post every few seconds must not write the token's row every time. */
export const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000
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
  isAdmin: (username: string) => Promise<boolean>
  now: () => Date
}

interface BadExpiry {
  ok: false
  reason: 'bad_expiry'
  message: string
}

interface NotAdmin {
  ok: false
  reason: 'not_admin'
  message: string
}

export type CreateApiTokenResult =
  | { ok: true; token: string; api_token: ApiToken }
  | { ok: false; reason: 'too_many' }
  | BadExpiry
  | NotAdmin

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
  | NotAdmin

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

const adminScopeRefusal = async (
  { isAdmin }: Pick<ApiTokensDeps, 'isAdmin'>,
  username: string,
  scopes: readonly TokenScope[] | null | undefined,
): Promise<NotAdmin | null> =>
  scopes?.includes('admin') && !(await isAdmin(username))
    ? { message: 'Only an admin can let a token run the server.', ok: false, reason: 'not_admin' }
    : null

/** Each once, in one order, so that the same choice is always stored the same way. */
const canonicalScopes = (scopes: readonly TokenScope[]): TokenScope[] =>
  tokenScopes.filter((scope) => scopes.includes(scope))

const parseExpiry = (expiresAt: string | null | undefined) =>
  typeof expiresAt === 'string' ? new Date(expiresAt) : expiresAt

export const createApiToken = async (
  deps: ApiTokensDeps,
  username: string,
  { expires_at, name, scopes: asked = null }: CreateApiTokenBody,
): Promise<CreateApiTokenResult> => {
  const now = deps.now()
  const expiresAt = parseExpiry(expires_at) ?? null
  const refused = badExpiry(expiresAt, now) ?? (await adminScopeRefusal(deps, username, asked))
  if (refused) return refused
  const scopes = asked && canonicalScopes(asked)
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
  const refused = badExpiry(expiresAt, now) ?? (await adminScopeRefusal(deps, username, scopes))
  if (refused) return refused
  const updated = await deps.centralDb.updateApiToken(username, id, {
    expires_at: expiresAt,
    name,
    scopes: scopes && canonicalScopes(scopes),
  })
  if (!updated) return { ok: false, reason: 'not_found' }
  const after = serializeApiToken(updated.after, now)
  return {
    api_token: after,
    changes: changesBetween(serializeApiToken(updated.before, now), after),
    ok: true,
  }
}

const REPLACE_HINT = 'Create another token in Settings under API tokens.'
const CHANGE_HINT = 'Change the token, or create another, in Settings under API tokens.'

export const API_TOKEN_EXPIRED_MESSAGE =
  'This API token has expired. Give it a new expiry, or create a new token, in Settings under API tokens.'

/** Why a token with these scopes is refused where `need` is asked for. */
export const apiTokenScopeMessage = (scopes: readonly string[] | null, need: TokenNeed): string => {
  const source = scopes?.find(isSourceTokenScope)
  if (source !== undefined) {
    return `This API token is only for ${tokenScopeInfo[source].name} and is refused here. ${REPLACE_HINT}`
  }
  if (need === 'unlisted') return 'This API token is limited, and this needs a signed-in session.'
  const needed = `This API token is limited and may not do this. It needs "${tokenScopeInfo[need].label}" (${need})`
  return need === 'admin'
    ? `${needed}, which only an admin can give a token, in Settings under API tokens.`
    : `${needed}. ${CHANGE_HINT}`
}

/**
 * The same at `/mcp`. A tool that needs a signed-in session has its own refusal, so what is `unlisted` here is one that
 * only a token without scopes may call.
 */
export const apiTokenToolMessage = (scopes: readonly string[] | null, need: TokenNeed): string =>
  need === 'unlisted'
    ? 'This API token is limited, and no scope opens this tool: it needs a token without scopes.'
    : apiTokenScopeMessage(scopes, need)

/** Without the owner, so that a caller cannot take a refused token for a signed-in user. */
export interface ApiTokenRefusal {
  outcome: 'refused'
  reason: 'expired' | 'wrong_scope'
  status: 401 | 403
  message: string
}

/** Never a bare username: a caller has to look at the outcome before it has a user to act as. */
export type ApiTokenVerdict =
  | { outcome: 'accepted'; user: string; scopes: readonly string[] | null }
  | { outcome: 'unknown' }
  | ApiTokenRefusal

/** Accepted at `/mcp`, where each tool asks for its own need. */
export type ApiTokenToolsVerdict =
  | Exclude<ApiTokenVerdict, { outcome: 'accepted' }>
  | (Extract<ApiTokenVerdict, { outcome: 'accepted' }> & {
      /**
       * The needs of the tools called that the scopes open. Without any, a limited token is only recorded as used
       * now. One with full access counts as reading: when its record names one source alone it is offered to be limited
       * to it, which would shut it out of `/mcp`.
       */
      recordUse: (needs: readonly TokenNeed[]) => void
    })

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
  authorizeTools: (token: string) => Promise<ApiTokenToolsVerdict>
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

  const judge = (found: FoundApiToken | null, need: TokenNeed, opens: boolean): ApiTokenVerdict => {
    if (!found) return { outcome: 'unknown' }
    if (isExpired(found, now())) {
      return {
        message: API_TOKEN_EXPIRED_MESSAGE,
        outcome: 'refused',
        reason: 'expired',
        status: 401,
      }
    }
    if (!opens) {
      return {
        message: apiTokenScopeMessage(found.scopes, need),
        outcome: 'refused',
        reason: 'wrong_scope',
        status: 403,
      }
    }
    return { outcome: 'accepted', scopes: found.scopes, user: found.username }
  }

  const check: ApiTokenAuth['check'] = (found, need) =>
    judge(found, need, found !== null && tokenScopesAllow(found.scopes, need))

  const isRecorded = ({ last_used_at, used_scopes }: FoundApiToken, needs: readonly TokenNeed[]): boolean => {
    if (last_used_at === null || now().getTime() - last_used_at.getTime() > LAST_USED_RESOLUTION_MS) {
      return false
    }
    const used = used_scopes ?? []
    return !used.includes(LEGACY_FULL_USE) && needs.every((need) => used.includes(need))
  }

  const record = (found: FoundApiToken, needs: readonly TokenNeed[]): void => {
    if (isRecorded(found, needs)) return
    centralDb.recordApiTokenUse(found.id, needs).catch((err: unknown) => {
      console.error('Failed to record API token use:', err)
    })
  }

  const use: ApiTokenAuth['use'] = (found, need) => {
    const verdict = check(found, need)
    if (found && verdict.outcome === 'accepted') record(found, [need])
    return verdict
  }

  return {
    authorize: async (token, need, owner) => {
      const found = await find(token)
      return owner !== undefined && found?.username !== owner ? { outcome: 'unknown' } : use(found, need)
    },
    authorizeTools: async (token) => {
      const found = await find(token)
      if (!found) return { outcome: 'unknown' }
      const verdict = judge(found, 'account', tokenScopesOpenMcp(found.scopes))
      if (verdict.outcome !== 'accepted') return verdict
      const withoutTools: readonly TokenNeed[] = tokenScopesAllow(found.scopes, 'account') ? ['read'] : []
      return {
        ...verdict,
        recordUse: (needs) => record(found, needs.length > 0 ? [...new Set(needs)] : withoutTools),
      }
    },
    check,
    find,
    use,
  }
}
