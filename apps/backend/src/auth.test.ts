import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { describe, expect, test } from 'vitest'

import {
  createAuth,
  IAT_MAX_SKEW_MS,
  IAT_SINCE_MS,
  isRenewableIv,
  isSessionCurrent,
  isSessionFresh,
  isSessionUsername,
  issuedAtOf,
  SESSION_IV_LENGTH,
  SESSION_MAX_AGE_MS,
  sessionAfter,
  sessionIv,
} from './auth.ts'
import { createInvitationAuth } from './services/invitation.ts'

const VALID_SALT = 'test-secret-key-32-bytes-long!!!' // exactly 32 bytes

describe('auth', () => {
  describe('createAuth', () => {
    test('throws if sessionSalt is empty', () => {
      expect(() => createAuth('')).toThrow('SESSION_SECRET must be set and be exactly 32 bytes (256 bits)')
    })

    test('throws if sessionSalt is too short', () => {
      expect(() => createAuth('too-short')).toThrow(
        'SESSION_SECRET must be set and be exactly 32 bytes (256 bits)',
      )
    })

    test('throws if sessionSalt is too long', () => {
      expect(() => createAuth('this-is-way-too-long-for-a-256-bit-key-it-has-too-many-bytes')).toThrow(
        'SESSION_SECRET must be set and be exactly 32 bytes (256 bits)',
      )
    })

    test('succeeds with exactly 32 bytes', () => {
      expect(() => createAuth(VALID_SALT)).not.toThrow()
    })
  })

  describe('createToken', () => {
    const auth = createAuth(VALID_SALT)

    test('creates a token with expected format (3 parts separated by dashes)', () => {
      const token = auth.createToken('testuser')
      const parts = token.split('-')
      expect(parts).toHaveLength(3)
    })

    test('creates different tokens for same username (unique IV each time)', () => {
      const token1 = auth.createToken('testuser')
      const token2 = auth.createToken('testuser')
      expect(token1).not.toBe(token2)
    })

    test('can create multiple tokens without error (fresh cipher each time)', () => {
      expect(() => {
        auth.createToken('user1')
        auth.createToken('user2')
        auth.createToken('user3')
      }).not.toThrow()
    })
  })

  describe('getUsernameFromToken', () => {
    const auth = createAuth(VALID_SALT)

    test('decrypts token to original username', () => {
      const token = auth.createToken('testuser')
      const username = auth.getUsernameFromToken(token)
      expect(username).toBe('testuser')
    })

    test('can decrypt the same token multiple times (no cipher reuse bug)', () => {
      const token = auth.createToken('testuser')

      const username1 = auth.getUsernameFromToken(token)
      const username2 = auth.getUsernameFromToken(token)

      expect(username1).toBe('testuser')
      expect(username2).toBe('testuser')
    })

    test('can decrypt different tokens consecutively', () => {
      const token1 = auth.createToken('user1')
      const token2 = auth.createToken('user2')

      expect(auth.getUsernameFromToken(token1)).toBe('user1')
      expect(auth.getUsernameFromToken(token2)).toBe('user2')
      expect(auth.getUsernameFromToken(token1)).toBe('user1')
    })

    test('throws "unauthenticated" on empty token', () => {
      expect(() => auth.getUsernameFromToken('')).toThrow('unauthenticated')
    })

    test('throws "unauthenticated" on malformed token (wrong number of parts)', () => {
      expect(() => auth.getUsernameFromToken('only-two-parts')).toThrow('unauthenticated')
      expect(() => auth.getUsernameFromToken('too-many-parts-here-now')).toThrow('unauthenticated')
    })

    test('throws "unauthenticated" on tampered token', () => {
      const token = auth.createToken('testuser')
      const parts = token.split('-')
      parts[0] = 'tampered' + parts[0]
      const tamperedToken = parts.join('-')
      expect(() => auth.getUsernameFromToken(tamperedToken)).toThrow('unauthenticated')
    })

    test('throws "unauthenticated" on invalid base64 in token', () => {
      expect(() => auth.getUsernameFromToken('invalid!base64-also!bad-more!bad')).toThrow('unauthenticated')
    })
  })

  describe('round-trip token creation and validation', () => {
    const auth = createAuth(VALID_SALT)

    test('handles usernames with special characters', () => {
      const usernames = ['user@example.com', 'user-name', 'user_name', 'user.name']
      for (const username of usernames) {
        const token = auth.createToken(username)
        expect(auth.getUsernameFromToken(token)).toBe(username)
      }
    })

    test('handles unicode usernames', () => {
      const token = auth.createToken('用户名')
      expect(auth.getUsernameFromToken(token)).toBe('用户名')
    })

    test('stress test: create and validate many tokens without cipher reuse errors', () => {
      for (let i = 0; i < 100; i++) {
        const username = `user${i}`
        const token = auth.createToken(username)
        expect(auth.getUsernameFromToken(token)).toBe(username)
      }
    })
  })

  describe('a token whose plaintext is not a username', () => {
    const auth = createAuth(VALID_SALT)

    const encryptRaw = (plaintext: string): Buffer[] => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', VALID_SALT, iv)
      const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      return [encrypted, iv, cipher.getAuthTag()]
    }
    const sessionFormat = (parts: Buffer[]): string => parts.map((part) => part.toString('base64')).join('-')

    const exp = Math.floor(Date.now() / 1000) + 3600

    test('the helper builds tokens that are accepted for a username', () => {
      expect(auth.getUsernameFromToken(sessionFormat(encryptRaw('ada')))).toBe('ada')
    })

    test('an invitation minted with the raw secret is refused', () => {
      const token = sessionFormat(encryptRaw(JSON.stringify({ exp, iat: exp - 3600, type: 'invitation' })))
      expect(() => auth.readToken(token)).toThrow('unauthenticated')
    })

    test('an export token minted with the raw secret and re-encoded is refused', () => {
      const exportToken = encryptRaw(JSON.stringify({ exp, nonce: 'abc', type: 'export', user: 'ada' }))
        .map((part) => part.toString('base64url'))
        .join('.')
      const token = sessionFormat(exportToken.split('.').map((part) => Buffer.from(part, 'base64url')))
      expect(() => auth.readToken(token)).toThrow('unauthenticated')
    })

    test('an empty plaintext is refused', () => {
      expect(() => auth.readToken(sessionFormat(encryptRaw('')))).toThrow('unauthenticated')
    })

    test('a new invitation is refused', () => {
      const token = createInvitationAuth(VALID_SALT, {
        cancelledAt: async () => null,
      }).createInvitationToken()
      expect(() => auth.getUsernameFromToken(token)).toThrow('unauthenticated')
    })

    test('createToken refuses to mint one', () => {
      expect(() => auth.createToken('{"a":1}')).toThrow('not a username')
      expect(() => auth.createToken('')).toThrow('not a username')
    })

    test('isSessionUsername takes any name an account could have, but no JSON', () => {
      for (const name of [
        'admin',
        'Ada',
        '1',
        'user@example.com',
        'user-name',
        '用户名',
        'a b',
        'a+b',
        'a'.repeat(63),
      ]) {
        expect(isSessionUsername(name)).toBe(true)
      }
      for (const name of ['', 'a'.repeat(64), 'ada\n', '{}', '"ada"', '{"type":"invitation"}']) {
        expect(isSessionUsername(name)).toBe(false)
      }
    })
  })

  describe('isolation between auth instances', () => {
    test('tokens from one auth instance cannot be decoded by another', () => {
      const auth1 = createAuth('salt-one-32-bytes-exactly-here!!')
      const auth2 = createAuth('salt-two-32-bytes-exactly-here!!')

      const token = auth1.createToken('testuser')

      expect(() => auth2.getUsernameFromToken(token)).toThrow('unauthenticated')
    })
  })

  describe('issued-at', () => {
    const NOW = Date.UTC(2026, 11, 15, 12)
    const auth = createAuth(VALID_SALT, { now: () => NOW })
    const ivOf = (token: string) => Buffer.from(token.split('-')[1], 'base64')

    const legacyDecode = (token: string): string => {
      const [encrypted, iv, tag] = token.split('-')
      const decipher = createDecipheriv('aes-256-gcm', VALID_SALT, Buffer.from(iv, 'base64'))
      decipher.setAuthTag(Buffer.from(tag, 'base64'))
      return decipher.update(encrypted, 'base64', 'utf8') + decipher.final('utf8')
    }

    const legacyToken = (username: string): string => {
      const iv = randomBytes(12)
      iv[0] = 0x00
      const cipher = createCipheriv('aes-256-gcm', VALID_SALT, iv)
      return (
        cipher.update(username, 'utf8', 'base64') +
        cipher.final('base64') +
        `-${iv.toString('base64')}-${cipher.getAuthTag().toString('base64')}`
      )
    }

    test('a new token keeps three parts and decodes with the old algorithm', () => {
      const token = auth.createToken('ada')
      expect(token.split('-')).toHaveLength(3)
      expect(legacyDecode(token)).toBe('ada')
    })

    test('issuedAtOf reads the time createToken wrote, defaulting to now', () => {
      const at = new Date(NOW - 60_000)
      expect(issuedAtOf(ivOf(auth.createToken('ada', { issuedAt: at })), NOW)).toBe(at.getTime())
      expect(issuedAtOf(ivOf(auth.createToken('ada')), NOW)).toBe(NOW)
    })

    test('issuedAtOf is null without the mark, for implausible times and for a wrong length', () => {
      const unmarked = sessionIv(NOW)
      unmarked[0] = 0x00
      expect(issuedAtOf(unmarked, NOW)).toBeNull()
      expect(issuedAtOf(sessionIv(IAT_SINCE_MS - 1), NOW)).toBeNull()
      expect(issuedAtOf(sessionIv(NOW + IAT_MAX_SKEW_MS + 1), NOW)).toBeNull()
      expect(issuedAtOf(sessionIv(NOW + IAT_MAX_SKEW_MS), NOW)).toBe(NOW + IAT_MAX_SKEW_MS)
      expect(issuedAtOf(sessionIv(NOW).subarray(0, SESSION_IV_LENGTH - 1), NOW)).toBeNull()
      expect(issuedAtOf(sessionIv(NOW).subarray(0, 12), NOW)).toBeNull()
      expect(sessionIv(NOW)).toHaveLength(20)
    })

    test('a legacy token is accepted until the account has a valid-from', () => {
      const token = legacyToken('ada')
      let validFrom: Date | null = null
      const checked = createAuth(VALID_SALT, { now: () => NOW, sessionsValidFrom: () => validFrom })
      expect(checked.getUsernameFromToken(token)).toBe('ada')
      validFrom = new Date(IAT_SINCE_MS)
      expect(() => checked.getUsernameFromToken(token)).toThrow('unauthenticated')
    })

    test('a new token is refused when issued at or before valid-from, accepted after it', () => {
      const validFrom = new Date(NOW - 1000)
      const checked = createAuth(VALID_SALT, { now: () => NOW, sessionsValidFrom: () => validFrom })
      expect(() =>
        checked.getUsernameFromToken(checked.createToken('ada', { issuedAt: new Date(NOW - 1001) })),
      ).toThrow('unauthenticated')
      expect(() => checked.getUsernameFromToken(checked.createToken('ada', { issuedAt: validFrom }))).toThrow(
        'unauthenticated',
      )
      expect(
        checked.getUsernameFromToken(checked.createToken('ada', { issuedAt: sessionAfter(validFrom) })),
      ).toBe('ada')
      expect(checked.getUsernameFromToken(checked.createToken('ada', { issuedAt: new Date(NOW) }))).toBe(
        'ada',
      )
    })

    test('valid-from is looked up for the decrypted user', () => {
      const checked = createAuth(VALID_SALT, {
        now: () => NOW,
        sessionsValidFrom: (username) => (username === 'ada' ? new Date(NOW) : null),
      })
      const before = new Date(NOW - 1)
      expect(() => checked.getUsernameFromToken(checked.createToken('ada', { issuedAt: before }))).toThrow()
      expect(checked.getUsernameFromToken(checked.createToken('bob', { issuedAt: before }))).toBe('bob')
    })

    test('flipping a bit of the issued-at breaks the token', () => {
      const token = auth.createToken('ada', { issuedAt: new Date(NOW - 5000) })
      const [encrypted, iv, tag] = token.split('-')
      const ivBuf = Buffer.from(iv, 'base64')
      ivBuf[7] ^= 0x01
      expect(() => auth.getUsernameFromToken(`${encrypted}-${ivBuf.toString('base64')}-${tag}`)).toThrow(
        'unauthenticated',
      )
    })

    test('two tokens minted in one millisecond do not share a nonce', () => {
      const ivs = new Set(Array.from({ length: 1000 }, () => sessionIv(NOW).toString('hex')))
      expect(ivs.size).toBe(1000)
      expect(sessionIv(NOW).subarray(8)).toHaveLength(12)
    })

    describe('renewable tokens', () => {
      const at = (now: number, validFrom: Date | null = null) =>
        createAuth(VALID_SALT, { now: () => now, sessionsValidFrom: () => validFrom })
      const renewable = auth.createToken('ada', { renewable: true })

      test('round trip, and the reader tells the kinds apart', () => {
        expect(auth.getUsernameFromToken(renewable)).toBe('ada')
        expect(auth.readToken(renewable)).toEqual({ issuedAt: NOW, renewable: true, username: 'ada' })
        expect(auth.readToken(auth.createToken('ada'))).toEqual({
          issuedAt: NOW,
          renewable: false,
          username: 'ada',
        })
        expect(auth.readToken(legacyToken('ada'))).toEqual({
          issuedAt: null,
          renewable: false,
          username: 'ada',
        })
        expect(() => auth.readToken('a-b-c')).toThrow('unauthenticated')
      })

      test('a release from before them still decodes the username', () => {
        expect(legacyDecode(renewable)).toBe('ada')
      })

      test('last 30 days to the millisecond', () => {
        expect(SESSION_MAX_AGE_MS).toBe(30 * 86_400_000)
        expect(at(NOW + SESSION_MAX_AGE_MS).getUsernameFromToken(renewable)).toBe('ada')
        expect(() => at(NOW + SESSION_MAX_AGE_MS + 1).getUsernameFromToken(renewable)).toThrow(
          'unauthenticated',
        )
      })

      test('fixed and legacy tokens have no maximum age', () => {
        const muchLater = at(NOW + 1000 * SESSION_MAX_AGE_MS)
        expect(muchLater.getUsernameFromToken(auth.createToken('ada'))).toBe('ada')
        expect(muchLater.getUsernameFromToken(legacyToken('ada'))).toBe('ada')
      })

      test('are refused when issued at or before valid-from', () => {
        expect(() => at(NOW, new Date(NOW)).getUsernameFromToken(renewable)).toThrow('unauthenticated')
        expect(at(NOW, new Date(NOW - 1)).getUsernameFromToken(renewable)).toBe('ada')
      })

      test('cannot be turned into a fixed one by changing the mark', () => {
        const [encrypted, iv, tag] = renewable.split('-')
        const ivBuf = Buffer.from(iv, 'base64')
        expect(isRenewableIv(ivBuf)).toBe(true)
        ivBuf[1] = 0x01
        expect(isRenewableIv(ivBuf)).toBe(false)
        expect(() => auth.getUsernameFromToken(`${encrypted}-${ivBuf.toString('base64')}-${tag}`)).toThrow(
          'unauthenticated',
        )
      })

      test('are refused with an implausible issue time', () => {
        const future = auth.createToken('ada', {
          issuedAt: new Date(NOW + IAT_MAX_SKEW_MS + 1),
          renewable: true,
        })
        expect(() => auth.getUsernameFromToken(future)).toThrow('unauthenticated')
      })

      test('isSessionFresh', () => {
        expect(isSessionFresh({ issuedAt: null, renewable: false }, NOW)).toBe(true)
        expect(isSessionFresh({ issuedAt: 0, renewable: false }, NOW)).toBe(true)
        expect(isSessionFresh({ issuedAt: null, renewable: true }, NOW)).toBe(false)
        expect(isSessionFresh({ issuedAt: NOW - SESSION_MAX_AGE_MS, renewable: true }, NOW)).toBe(true)
        expect(isSessionFresh({ issuedAt: NOW - SESSION_MAX_AGE_MS - 1, renewable: true }, NOW)).toBe(false)
      })
    })

    test('isSessionCurrent', () => {
      const validFrom = new Date(NOW)
      expect(isSessionCurrent(null, null)).toBe(true)
      expect(isSessionCurrent(NOW - 1, null)).toBe(true)
      expect(isSessionCurrent(null, validFrom)).toBe(false)
      expect(isSessionCurrent(NOW - 1, validFrom)).toBe(false)
      expect(isSessionCurrent(NOW, validFrom)).toBe(false)
      expect(isSessionCurrent(NOW + 1, validFrom)).toBe(true)
    })
  })
})
