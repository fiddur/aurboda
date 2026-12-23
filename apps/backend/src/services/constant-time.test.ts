import { describe, expect, it } from 'vitest'

import { constantTimeEqual } from './constant-time.ts'

describe('constantTimeEqual', () => {
  it('answers whether two strings are equal, whatever their lengths', () => {
    expect(constantTimeEqual('token', 'token')).toBe(true)
    expect(constantTimeEqual('token', 'tokem')).toBe(false)
    expect(constantTimeEqual('token', 'token-longer')).toBe(false)
    expect(constantTimeEqual('', '')).toBe(true)
  })
})
