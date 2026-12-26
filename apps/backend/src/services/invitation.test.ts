import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'

import { createInvitationAuth, invitationRefusalMessage } from './invitation.ts'

const VALID_SALT = 'test-secret-key-32-bytes-long!!!' // exactly 32 bytes
const neverCancelled = { cancelledAt: async () => null }

const rawSecretToken = (payload: Record<string, unknown>): string => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', VALID_SALT, iv)
  return (
    cipher.update(JSON.stringify(payload), 'utf8', 'base64') +
    cipher.final('base64') +
    `-${iv.toString('base64')}-${cipher.getAuthTag().toString('base64')}`
  )
}

describe('invitation', () => {
  describe('createInvitationAuth', () => {
    test('throws if sessionSalt is empty', () => {
      expect(() => createInvitationAuth('', neverCancelled)).toThrow(
        'SESSION_SECRET must be set and be exactly 32 bytes (256 bits)',
      )
    })

    test('throws if sessionSalt is too short', () => {
      expect(() => createInvitationAuth('too-short', neverCancelled)).toThrow(
        'SESSION_SECRET must be set and be exactly 32 bytes (256 bits)',
      )
    })

    test('throws if sessionSalt is too long', () => {
      expect(() =>
        createInvitationAuth('this-is-way-too-long-for-a-256-bit-key-it-has-too-many-bytes', neverCancelled),
      ).toThrow('SESSION_SECRET must be set and be exactly 32 bytes (256 bits)')
    })

    test('succeeds with exactly 32 bytes', () => {
      expect(() => createInvitationAuth(VALID_SALT, neverCancelled)).not.toThrow()
    })
  })

  describe('createInvitationToken', () => {
    const auth = createInvitationAuth(VALID_SALT, neverCancelled)

    test('creates a token with expected format (3 parts separated by dashes)', () => {
      const token = auth.createInvitationToken()
      const parts = token.split('-')
      expect(parts).toHaveLength(3)
    })

    test('creates different tokens each time (unique IV)', () => {
      const token1 = auth.createInvitationToken()
      const token2 = auth.createInvitationToken()
      expect(token1).not.toBe(token2)
    })

    test('creates valid tokens with default 7-day expiry', async () => {
      const token = auth.createInvitationToken()
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(true)
    })

    test('creates valid tokens with custom expiry', async () => {
      const token = auth.createInvitationToken(24) // 24 hours
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(true)
    })
  })

  describe('validateInvitationToken', () => {
    const auth = createInvitationAuth(VALID_SALT, neverCancelled)

    test('validates a valid token', async () => {
      const token = auth.createInvitationToken()
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(true)
      expect(result.expired).toBeUndefined()
      expect(result.error).toBeUndefined()
    })

    test('returns invalid for empty token', async () => {
      const result = await auth.validateInvitationToken('')
      expect(result.valid).toBe(false)
      expect(result.error).toBe('Invalid token')
    })

    test('returns invalid for malformed token (wrong number of parts)', async () => {
      expect((await auth.validateInvitationToken('only-two-parts')).valid).toBe(false)
      expect((await auth.validateInvitationToken('too-many-parts-here-now')).valid).toBe(false)
    })

    test('returns invalid for tampered token', async () => {
      const token = auth.createInvitationToken()
      const parts = token.split('-')
      parts[0] = 'tampered' + parts[0]
      const tamperedToken = parts.join('-')
      const result = await auth.validateInvitationToken(tamperedToken)
      expect(result.valid).toBe(false)
      expect(result.error).toBe('Invalid token')
    })

    test('returns invalid for token from different salt', async () => {
      const otherAuth = createInvitationAuth('other-secret-key-32-bytes-long!!', neverCancelled) // exactly 32 bytes
      const token = otherAuth.createInvitationToken()
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(false)
      expect(result.error).toBe('Invalid token')
    })
  })

  describe('token expiry', () => {
    let clock = new Date('2024-01-15T12:00:00Z')
    const auth = createInvitationAuth(VALID_SALT, { ...neverCancelled, now: () => clock.getTime() })

    test('token expires after specified time', async () => {
      clock = new Date('2024-01-15T12:00:00Z')

      const token = auth.createInvitationToken(1) // 1 hour

      // Still valid after 59 minutes
      clock = new Date('2024-01-15T12:59:00Z')
      expect((await auth.validateInvitationToken(token)).valid).toBe(true)

      // Expired after 61 minutes
      clock = new Date('2024-01-15T13:01:00Z')
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(false)
      expect(result.expired).toBe(true)
      expect(result.error).toBe('Token expired')
    })

    test('default expiry is 7 days', async () => {
      clock = new Date('2024-01-15T12:00:00Z')

      const token = auth.createInvitationToken()

      // Still valid after 6 days
      clock = new Date('2024-01-21T12:00:00Z')
      expect((await auth.validateInvitationToken(token)).valid).toBe(true)

      // Expired after 8 days
      clock = new Date('2024-01-23T12:00:00Z')
      const result = await auth.validateInvitationToken(token)
      expect(result.valid).toBe(false)
      expect(result.expired).toBe(true)
    })
  })

  describe('getTokenExpiry', () => {
    let clock = new Date('2024-01-15T12:00:00Z')
    const auth = createInvitationAuth(VALID_SALT, { ...neverCancelled, now: () => clock.getTime() })

    test('returns correct expiry date', () => {
      clock = new Date('2024-01-15T12:00:00Z')

      const token = auth.createInvitationToken(24) // 24 hours
      const expiry = auth.getTokenExpiry(token)

      expect(expiry).toEqual(new Date('2024-01-16T12:00:00Z'))
    })

    test('returns null for invalid token', () => {
      expect(auth.getTokenExpiry('')).toBeNull()
      expect(auth.getTokenExpiry('invalid-token-here')).toBeNull()
    })
  })

  describe('keys', () => {
    const auth = createInvitationAuth(VALID_SALT, neverCancelled)
    const nowSeconds = Math.floor(Date.now() / 1000)

    const decryptWithRawSecret = (token: string): string => {
      const [encrypted, iv, tag] = token.split('-')
      const decipher = createDecipheriv('aes-256-gcm', VALID_SALT, Buffer.from(iv, 'base64'))
      decipher.setAuthTag(Buffer.from(tag, 'base64'))
      return decipher.update(encrypted, 'base64', 'utf8') + decipher.final('utf8')
    }

    test('an invitation minted with the raw secret still validates and reports its expiry', async () => {
      const exp = nowSeconds + 3600
      const token = rawSecretToken({ exp, iat: nowSeconds, type: 'invitation' })
      expect(await auth.validateInvitationToken(token)).toEqual({ valid: true })
      expect(auth.getTokenExpiry(token)).toEqual(new Date(exp * 1000))
    })

    test('an expired one is refused', async () => {
      const token = rawSecretToken({ exp: nowSeconds - 60, iat: nowSeconds - 3600, type: 'invitation' })
      expect(await auth.validateInvitationToken(token)).toEqual({
        error: 'Token expired',
        expired: true,
        valid: false,
      })
    })

    test('a raw-secret token of another type is refused', async () => {
      const token = rawSecretToken({ exp: nowSeconds + 3600, nonce: 'abc', type: 'export', user: 'ada' })
      expect(await auth.validateInvitationToken(token)).toEqual({ error: 'Invalid token type', valid: false })
    })

    test('a new invitation does not decrypt with the raw secret', () => {
      const legacy = rawSecretToken({ type: 'invitation' })
      expect(decryptWithRawSecret(legacy)).toBe('{"type":"invitation"}')
      expect(() => decryptWithRawSecret(auth.createInvitationToken())).toThrow()
    })
  })

  describe('cancelling', () => {
    const cancelledAt = new Date('2024-01-15T12:00:00.500Z')

    const setup = (issuedAt: string, cancelled: () => Promise<Date | null> = async () => cancelledAt) => {
      let clock = new Date(issuedAt)
      const cancelledAtSpy = vi.fn(cancelled)
      const auth = createInvitationAuth(VALID_SALT, {
        cancelledAt: cancelledAtSpy,
        now: () => clock.getTime(),
      })
      return { auth, cancelledAtSpy, setClock: (iso: string) => (clock = new Date(iso)) }
    }
    const cancelled = { cancelled: true, error: 'Invitation cancelled', valid: false }

    test.each([
      ['before', '2024-01-15T12:00:00.499Z', cancelled],
      ['in the same millisecond', '2024-01-15T12:00:00.500Z', cancelled],
      ['just after', '2024-01-15T12:00:00.501Z', { valid: true }],
    ])('an invitation created %s', async (_when, issuedAt, expected) => {
      const { auth } = setup(issuedAt)
      expect(await auth.validateInvitationToken(auth.createInvitationToken())).toEqual(expected)
    })

    test.each([
      ['in the second of the cancellation', '2024-01-15T12:00:00Z', cancelled],
      ['in the second after it', '2024-01-15T12:00:01Z', { valid: true }],
    ])('an invitation without iat_ms created %s', async (_when, issuedAt, expected) => {
      const { auth } = setup(issuedAt)
      const iat = Date.parse(issuedAt) / 1000
      const token = rawSecretToken({ exp: iat + 3600, iat, type: 'invitation' })
      expect(await auth.validateInvitationToken(token)).toEqual(expected)
    })

    test('an expired and cancelled one reads as expired', async () => {
      const { auth, setClock } = setup('2024-01-15T11:00:00Z')
      const token = auth.createInvitationToken(1)
      setClock('2024-01-15T13:00:00Z')
      expect(await auth.validateInvitationToken(token)).toEqual({
        error: 'Token expired',
        expired: true,
        valid: false,
      })
    })

    test('the cancellation is not read for a token that does not decrypt', async () => {
      const { auth, cancelledAtSpy } = setup('2024-01-15T12:00:00Z')
      expect(await auth.validateInvitationToken('not-an-invitation')).toMatchObject({ valid: false })
      expect(cancelledAtSpy).not.toHaveBeenCalled()
    })

    test('a cancellation that cannot be read fails the validation', async () => {
      const { auth } = setup('2024-01-15T12:00:00Z', async () => {
        throw new Error('central db down')
      })
      await expect(auth.validateInvitationToken(auth.createInvitationToken())).rejects.toThrow(
        'central db down',
      )
    })
  })

  test.each([
    [{ expired: true }, 'Invitation has expired'],
    [{ cancelled: true }, 'This invitation has been cancelled'],
    [{ cancelled: true, expired: true }, 'Invitation has expired'],
    [{}, 'Invalid invitation'],
  ])('%o reads as "%s"', (result, message) => {
    expect(invitationRefusalMessage(result)).toBe(message)
  })

  describe('stress test', () => {
    const auth = createInvitationAuth(VALID_SALT, neverCancelled)

    test('can create and validate many tokens without errors', async () => {
      for (let i = 0; i < 100; i++) {
        const token = auth.createInvitationToken()
        expect((await auth.validateInvitationToken(token)).valid).toBe(true)
      }
    })
  })
})
