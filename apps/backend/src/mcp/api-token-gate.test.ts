import { describe, expect, test } from 'vitest'

import { mcpCredentialKind, missingNeed, missingToolNeed } from './api-token-gate.ts'

describe('mcpCredentialKind', () => {
  test.each([
    ['aur_at_abc', 'oauth'],
    ['aur_pat_abc', 'api_token'],
    ['0123abcd', 'session'],
  ])('%s is %s', (token, kind) => {
    expect(mcpCredentialKind(token)).toBe(kind)
  })
})

describe('what a tool asks for that the scopes do not have', () => {
  test('is nothing with full access', () => {
    expect(missingNeed(null, ['unlisted'])).toBeNull()
    expect(missingNeed(null, null)).toBeNull()
  })

  test('is every need, not one of them, for a tool that does several things', () => {
    expect(missingNeed(['read'], ['read', 'write:food'])).toBe('write:food')
    expect(missingNeed(['write:food'], ['read', 'write:food'])).toBe('read')
    expect(missingNeed(['read', 'write:food'], ['read', 'write:food'])).toBeNull()
  })

  test('is something no scope gives for a tool without a REST twin, except describe_tools', () => {
    expect(missingNeed(['account'], null)).toBe('unlisted')
    for (const tool of ['a_new_tool', 'constructor', '__proto__', '']) {
      expect(missingToolNeed(['account'], tool)).toBe('unlisted')
      expect(missingToolNeed(null, tool)).toBeNull()
    }
    expect(missingToolNeed(['read'], 'describe_tools')).toBeNull()
  })

  test('is all of it for no scopes, and for scopes this version does not know', () => {
    expect(missingToolNeed([], 'query_metrics')).toBe('read')
    expect(missingToolNeed(['read:everything', 'unlisted', 'full'], 'query_metrics')).toBe('read')
  })
})
