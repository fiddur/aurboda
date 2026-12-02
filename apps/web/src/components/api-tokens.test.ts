import { describe, expect, test } from 'vitest'

import { apiTokenName, formatTokenDate, revokeConfirmMessage } from './api-tokens'

describe('formatTokenDate', () => {
  test('says Never for a token not used yet', () => {
    expect(formatTokenDate(null)).toBe('Never')
  })

  test('formats a date', () => {
    const formatted = formatTokenDate('2026-12-01T12:00:00Z')
    expect(formatted).not.toBe('Never')
    expect(formatted).toMatch(/2026/)
  })
})

describe('revokeConfirmMessage', () => {
  test('names the token', () => {
    expect(revokeConfirmMessage('OwnTracks')).toBe('Revoke "OwnTracks"? Anything using it stops working.')
  })
})

describe('apiTokenName', () => {
  test('trims the name', () => {
    expect(apiTokenName('  OwnTracks on my phone ')).toBe('OwnTracks on my phone')
  })

  test('refuses a blank or too long name', () => {
    expect(apiTokenName('   ')).toBeNull()
    expect(apiTokenName('x'.repeat(101))).toBeNull()
    expect(apiTokenName('x'.repeat(100))).toBe('x'.repeat(100))
  })
})
