import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'

import { plainTokenHash, scopedTokenHash, tokenHashCandidates } from './api-token-hash.ts'

const TOKEN = 'aur_pat_a-token-for-tests'

describe('plainTokenHash', () => {
  test('is the hex SHA-256 every token was stored under before scopes', () => {
    expect(plainTokenHash(TOKEN)).toBe(createHash('sha256').update(TOKEN).digest('hex'))
  })
})

describe('scopedTokenHash', () => {
  test("a scoped token's stored hash is not the plain SHA-256", () => {
    const scoped = scopedTokenHash(plainTokenHash(TOKEN))
    expect(scoped).not.toBe(plainTokenHash(TOKEN))
    expect(scoped).toMatch(/^v2:[\w-]{43}$/)
  })

  test('it can be computed from the plain hash', () => {
    const expected = createHash('sha256')
      .update(`aurboda:api-token:v2:${plainTokenHash(TOKEN)}`)
      .digest('base64url')
    expect(scopedTokenHash(plainTokenHash(TOKEN))).toBe(`v2:${expected}`)
  })

  test('converting twice changes nothing', () => {
    const scoped = scopedTokenHash(plainTokenHash(TOKEN))
    expect(scopedTokenHash(scoped)).toBe(scoped)
  })

  test('also when read back padded from CHAR(64)', () => {
    const padded = scopedTokenHash(plainTokenHash(TOKEN)).padEnd(64)
    expect(scopedTokenHash(padded)).toBe(padded)
  })

  test('fits 64 characters', () => {
    expect(scopedTokenHash(plainTokenHash(TOKEN)).length).toBeLessThanOrEqual(64)
  })

  test('two tokens differ', () => {
    expect(scopedTokenHash(plainTokenHash('a'))).not.toBe(scopedTokenHash(plainTokenHash('b')))
  })
})

describe('tokenHashCandidates', () => {
  test('are the plain and the scoped form', () => {
    expect(tokenHashCandidates(TOKEN)).toEqual([
      plainTokenHash(TOKEN),
      scopedTokenHash(plainTokenHash(TOKEN)),
    ])
  })
})
