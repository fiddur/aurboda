import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import { assertSessionSecret } from './services/derived-keys.ts'

export interface Auth {
  createToken: (username: string, options?: TokenOptions) => string
  /** What a valid token says; throws `unauthenticated` for any other. */
  readToken: (token: string) => SessionToken
  getUsernameFromToken: (token: string) => string
}

export interface TokenOptions {
  issuedAt?: Date
  /** Expires after [[SESSION_MAX_AGE_MS]]: only for a client that is known to renew it. */
  renewable?: boolean
}

export interface SessionToken {
  username: string
  issuedAt: number | null
  renewable: boolean
}

export interface AuthOptions {
  /** When the account's sessions start being valid; tokens issued before it are refused. */
  sessionsValidFrom?: (username: string) => Date | null
  now?: () => number
}

/** A fixed token: it has no maximum age, since what holds it may not be able to store a new one. */
export const IAT_MARK = [0xa5, 0x01] as const
export const RENEWABLE_MARK = [0xa5, 0x02] as const
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60_000
/** An issued-at before this is not one this code wrote, so the IV is a legacy random one. */
export const IAT_SINCE_MS = Date.UTC(2026, 11, 1)
export const IAT_MAX_SKEW_MS = 5 * 60_000
const RANDOM_LENGTH = 12
/** Mark, 48-bit milliseconds, then a full 96 random bits; a 12-byte IV is always a legacy one. */
export const SESSION_IV_LENGTH = 2 + 6 + RANDOM_LENGTH

/**
 * The issued-at rides in the GCM IV so the token keeps the format older versions decode (Node takes
 * the GCM IV length from the buffer). GCM authenticates the IV, so changing the issued-at makes the
 * decrypt fail. The random part stays 96 bits: a nonce shared by two accounts' tokens would give
 * away the authentication key.
 */
export const sessionIv = (issuedAtMs: number, renewable = false): Buffer => {
  const iv = Buffer.alloc(SESSION_IV_LENGTH)
  iv.set(renewable ? RENEWABLE_MARK : IAT_MARK, 0)
  iv.writeUIntBE(issuedAtMs, 2, 6)
  randomBytes(RANDOM_LENGTH).copy(iv, 8)
  return iv
}

const hasMark = (iv: Buffer, mark: readonly [number, number]): boolean =>
  iv.length === SESSION_IV_LENGTH && iv[0] === mark[0] && iv[1] === mark[1]

export const isRenewableIv = (iv: Buffer): boolean => hasMark(iv, RENEWABLE_MARK)

export const issuedAtOf = (iv: Buffer, nowMs: number): number | null => {
  if (!hasMark(iv, IAT_MARK) && !hasMark(iv, RENEWABLE_MARK)) return null
  const at = iv.readUIntBE(2, 6)
  return at >= IAT_SINCE_MS && at <= nowMs + IAT_MAX_SKEW_MS ? at : null
}

/**
 * Strictly after: a token minted in the millisecond the sessions ended may come from an old session,
 * so the one the change hands out is issued at `validFrom + 1` ([[sessionAfter]]).
 */
export const isSessionCurrent = (issuedAtMs: number | null, validFrom: Date | null): boolean =>
  validFrom === null || (issuedAtMs !== null && issuedAtMs > validFrom.getTime())

export const isSessionFresh = (
  { issuedAt, renewable }: Pick<SessionToken, 'issuedAt' | 'renewable'>,
  nowMs: number,
): boolean => !renewable || (issuedAt !== null && nowMs - issuedAt <= SESSION_MAX_AGE_MS)

/** The issued-at of the session a password change, a reset or "Sign out everywhere" hands out: the first one still current. */
export const sessionAfter = (validFrom: Date): Date => new Date(validFrom.getTime() + 1)

// Not the signup rule, so no older account is locked out: it only has to refuse another token's JSON payload.
const NOT_IN_A_USERNAME = /[\p{Cc}{}"]/u

export const isSessionUsername = (text: string): boolean =>
  text.length > 0 && text.length <= 63 && !NOT_IN_A_USERNAME.test(text)

export function createAuth(sessionSalt: string, options: AuthOptions = {}): Auth {
  assertSessionSecret(sessionSalt)
  const now = options.now ?? Date.now

  const readToken = (token: string): SessionToken => {
    if (!token) throw new Error('unauthenticated')

    const parts = token.split('-')
    if (parts.length !== 3) throw new Error('unauthenticated')

    const [encrypted, iv, tag] = parts
    const ivBuf = Buffer.from(iv, 'base64')

    let username: string
    try {
      const decipher = createDecipheriv('aes-256-gcm', sessionSalt, ivBuf)
      decipher.setAuthTag(Buffer.from(tag, 'base64'))
      username = decipher.update(encrypted, 'base64', 'utf8') + decipher.final('utf8')
    } catch {
      throw new Error('unauthenticated')
    }
    if (!isSessionUsername(username)) throw new Error('unauthenticated')

    const nowMs = now()
    const session = { issuedAt: issuedAtOf(ivBuf, nowMs), renewable: isRenewableIv(ivBuf), username }
    if (
      !isSessionFresh(session, nowMs) ||
      !isSessionCurrent(session.issuedAt, options.sessionsValidFrom?.(username) ?? null)
    ) {
      throw new Error('unauthenticated')
    }
    return session
  }

  return {
    createToken(username: string, { issuedAt, renewable = false }: TokenOptions = {}): string {
      if (!isSessionUsername(username)) throw new Error('not a username')
      const iv = sessionIv(issuedAt ? issuedAt.getTime() : now(), renewable)
      const cipher = createCipheriv('aes-256-gcm', sessionSalt, iv)
      return (
        cipher.update(username, 'utf8', 'base64') +
        cipher.final('base64') +
        `-${iv.toString('base64')}-${cipher.getAuthTag().toString('base64')}`
      )
    },

    getUsernameFromToken: (token: string): string => readToken(token).username,

    readToken,
  }
}
