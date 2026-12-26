import { describe, expect, test } from 'vitest'

import { mcpCredentialKind } from './api-token-gate.ts'

describe('mcpCredentialKind', () => {
  test.each([
    ['aur_at_abc', 'oauth'],
    ['aur_pat_abc', 'api_token'],
    ['0123abcd', 'session'],
  ])('%s is %s', (token, kind) => {
    expect(mcpCredentialKind(token)).toBe(kind)
  })
})
