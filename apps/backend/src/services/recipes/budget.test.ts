import { describe, expect, test } from 'vitest'

import { createUserBudget } from './budget.ts'

describe('createUserBudget', () => {
  test('allows `limit` uses in any window, per user', () => {
    let at = 0
    const budget = createUserBudget({ limit: 2, now: () => at, windowMs: 1000 })
    expect(budget.take('a')).toBe(true)
    at = 600
    expect(budget.take('a')).toBe(true)
    expect(budget.take('a')).toBe(false)
    expect(budget.take('b')).toBe(true)
    at = 1000
    expect(budget.take('a')).toBe(true)
    expect(budget.take('a')).toBe(false)
    at = 1600
    expect(budget.take('a')).toBe(true)
  })
})
