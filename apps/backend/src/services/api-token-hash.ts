import { createHash } from 'node:crypto'

const LIMITED_FORM = 'v2:'

export const plainTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')

/** The form a token with a scope or an expiry is stored under, computed from its stored hash. */
export const limitedTokenHash = (storedHash: string): string =>
  storedHash.startsWith(LIMITED_FORM)
    ? storedHash
    : LIMITED_FORM + createHash('sha256').update(`aurboda:api-token:v2:${storedHash}`).digest('base64url')

/**
 * A version from before scopes and expiries can run on the same table, while a deploy overlaps or after a
 * rollback. It looks a token up by its plain hash and gives it the whole account for good, so it must only
 * find one that has neither. The form says nothing about access: `scopes` and `expires_at` do.
 */
export const storedTokenHash = (
  hash: string,
  { expires_at, scopes }: { expires_at: Date | null; scopes: readonly string[] | null },
): string => (scopes === null && expires_at === null ? hash : limitedTokenHash(hash))

/** Both forms a token can be stored under. */
export const tokenHashCandidates = (token: string): [string, string] => {
  const plain = plainTokenHash(token)
  return [plain, limitedTokenHash(plain)]
}
