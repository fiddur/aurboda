import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export interface Auth {
  createToken: (username: string, issuedAt?: Date) => string
  getUsernameFromToken: (token: string) => string
}

export interface AuthOptions {
  /** When the account's sessions start being valid; tokens issued before it are refused. */
  sessionsValidFrom?: (username: string) => Date | null
  now?: () => number
}

export const IAT_MARK = [0xa5, 0x01] as const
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
export const sessionIv = (issuedAtMs: number, random: Buffer = randomBytes(RANDOM_LENGTH)): Buffer => {
  const iv = Buffer.alloc(SESSION_IV_LENGTH)
  iv[0] = IAT_MARK[0]
  iv[1] = IAT_MARK[1]
  iv.writeUIntBE(issuedAtMs, 2, 6)
  random.copy(iv, 8, 0, RANDOM_LENGTH)
  return iv
}

export const issuedAtOf = (iv: Buffer, nowMs: number): number | null => {
  if (iv.length !== SESSION_IV_LENGTH || iv[0] !== IAT_MARK[0] || iv[1] !== IAT_MARK[1]) return null
  const at = iv.readUIntBE(2, 6)
  return at >= IAT_SINCE_MS && at <= nowMs + IAT_MAX_SKEW_MS ? at : null
}

/**
 * Strictly after: a token minted in the millisecond the sessions ended may come from an old session,
 * so the one the change hands out is issued at `validFrom + 1` ([[sessionAfter]]).
 */
export const isSessionCurrent = (issuedAtMs: number | null, validFrom: Date | null): boolean =>
  validFrom === null || (issuedAtMs !== null && issuedAtMs > validFrom.getTime())

/** The issued-at of the session a password change or reset hands out: the first one still current. */
export const sessionAfter = (validFrom: Date): Date => new Date(validFrom.getTime() + 1)

export function createAuth(sessionSalt: string, options: AuthOptions = {}): Auth {
  if (!sessionSalt || Buffer.from(sessionSalt).length !== 32) {
    throw new Error('SESSION_SECRET must be set and be exactly 32 bytes (256 bits)')
  }
  const now = options.now ?? Date.now

  return {
    createToken(username: string, issuedAt?: Date): string {
      const iv = sessionIv(issuedAt ? issuedAt.getTime() : now())
      const cipher = createCipheriv('aes-256-gcm', sessionSalt, iv)
      return (
        cipher.update(username, 'utf8', 'base64') +
        cipher.final('base64') +
        `-${iv.toString('base64')}-${cipher.getAuthTag().toString('base64')}`
      )
    },

    getUsernameFromToken(token: string): string {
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
      if (!isSessionCurrent(issuedAtOf(ivBuf, now()), options.sessionsValidFrom?.(username) ?? null)) {
        throw new Error('unauthenticated')
      }
      return username
    },
  }
}
