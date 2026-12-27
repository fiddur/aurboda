import { describe, expect, test } from 'vitest'

import { assertSessionSecret, deriveKey, SESSION_SECRET_ERROR } from './derived-keys.ts'

const SECRET = 'test-secret-key-32-bytes-long!!!'

describe('derived keys', () => {
  test.each(['', 'too-short', 'x'.repeat(31), 'x'.repeat(33), 'å'.repeat(32)])(
    'a secret that is not 32 bytes is refused: %j',
    (secret) => {
      expect(() => assertSessionSecret(secret)).toThrow(SESSION_SECRET_ERROR)
      expect(() => deriveKey(secret, 'export')).toThrow(SESSION_SECRET_ERROR)
    },
  )

  test('32 bytes are accepted, however many characters they are', () => {
    expect(() => assertSessionSecret(SECRET)).not.toThrow()
    expect(() => assertSessionSecret('å'.repeat(16))).not.toThrow()
  })

  test('each purpose has its own 32-byte key, neither being the secret', () => {
    const invitation = deriveKey(SECRET, 'invitation')
    const exported = deriveKey(SECRET, 'export')
    expect(invitation).toHaveLength(32)
    expect(exported).toHaveLength(32)
    expect(invitation.equals(exported)).toBe(false)
    expect(invitation.equals(Buffer.from(SECRET))).toBe(false)
    expect(exported.equals(Buffer.from(SECRET))).toBe(false)
    const recipeSite = deriveKey(SECRET, 'recipe-site-state')
    expect([invitation, exported, Buffer.from(SECRET)].some((key) => key.equals(recipeSite))).toBe(false)
  })

  test('the derivation does not change between releases', () => {
    expect(deriveKey(SECRET, 'invitation').toString('hex')).toBe(
      '7ee31bed7de490ec8eb2193e2088134dcd5e6665cb28435c4822de3b9a27fff9',
    )
    expect(deriveKey(SECRET, 'invitation')).toEqual(deriveKey(SECRET, 'invitation'))
  })
})
