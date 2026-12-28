import { createHash } from 'node:crypto'

const SCOPED_FORM = 'v2:'

export const plainTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')

/**
 * The form a limited token is stored under, computed from its stored hash. While a deploy overlaps, a
 * version from before scopes runs on the same table: it looks a token up by its plain hash and gives it
 * the whole account, so it must not find a limited one. The form says nothing about access: `scopes` does.
 */
export const scopedTokenHash = (storedHash: string): string =>
  storedHash.startsWith(SCOPED_FORM)
    ? storedHash
    : SCOPED_FORM + createHash('sha256').update(`aurboda:api-token:v2:${storedHash}`).digest('base64url')

/** Both forms a token can be stored under. */
export const tokenHashCandidates = (token: string): [string, string] => {
  const plain = plainTokenHash(token)
  return [plain, scopedTokenHash(plain)]
}
