import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'

import { limitedTokenHash, plainTokenHash, storedTokenHash, tokenHashCandidates } from './api-token-hash.ts'

const TOKEN = 'aur_pat_a-token-for-tests'

describe('plainTokenHash', () => {
  test('is the hex SHA-256 every token was stored under before scopes', () => {
    expect(plainTokenHash(TOKEN)).toBe(createHash('sha256').update(TOKEN).digest('hex'))
  })
})

describe('limitedTokenHash', () => {
  test("a limited token's stored hash is not the plain SHA-256", () => {
    const scoped = limitedTokenHash(plainTokenHash(TOKEN))
    expect(scoped).not.toBe(plainTokenHash(TOKEN))
    expect(scoped).toMatch(/^v2:[\w-]{43}$/)
  })

  test('it can be computed from the plain hash', () => {
    const expected = createHash('sha256')
      .update(`aurboda:api-token:v2:${plainTokenHash(TOKEN)}`)
      .digest('base64url')
    expect(limitedTokenHash(plainTokenHash(TOKEN))).toBe(`v2:${expected}`)
  })

  test('converting twice changes nothing', () => {
    const scoped = limitedTokenHash(plainTokenHash(TOKEN))
    expect(limitedTokenHash(scoped)).toBe(scoped)
  })

  test('also when read back padded from CHAR(64)', () => {
    const padded = limitedTokenHash(plainTokenHash(TOKEN)).padEnd(64)
    expect(limitedTokenHash(padded)).toBe(padded)
  })

  test('fits 64 characters', () => {
    expect(limitedTokenHash(plainTokenHash(TOKEN)).length).toBeLessThanOrEqual(64)
  })

  test('two tokens differ', () => {
    expect(limitedTokenHash(plainTokenHash('a'))).not.toBe(limitedTokenHash(plainTokenHash('b')))
  })
})

describe('storedTokenHash', () => {
  const plain = plainTokenHash(TOKEN)
  const limited = limitedTokenHash(plain)
  const expires_at = new Date('2027-01-01T00:00:00Z')

  test('a version from before scopes and expiries finds only a token that has neither', () => {
    expect(storedTokenHash(plain, { expires_at: null, scopes: null })).toBe(plain)
    expect(storedTokenHash(plain, { expires_at: null, scopes: ['source:owntracks'] })).toBe(limited)
    expect(storedTokenHash(plain, { expires_at: null, scopes: [] })).toBe(limited)
    expect(storedTokenHash(plain, { expires_at, scopes: null })).toBe(limited)
    expect(storedTokenHash(plain, { expires_at, scopes: ['source:owntracks'] })).toBe(limited)
  })

  test('once limited, the plain form cannot come back', () => {
    expect(storedTokenHash(limited, { expires_at: null, scopes: null })).toBe(limited)
  })
})

describe('tokenHashCandidates', () => {
  test('are the plain and the limited form', () => {
    expect(tokenHashCandidates(TOKEN)).toEqual([
      plainTokenHash(TOKEN),
      limitedTokenHash(plainTokenHash(TOKEN)),
    ])
  })
})
