import { describe, expect, test } from 'vitest'

import { createUserTurns } from './user-turns.ts'

describe('createUserTurns', () => {
  test('refuses a task past the bound without running it, per user', async () => {
    const inTurn = createUserTurns(2)
    const { promise, resolve } = Promise.withResolvers<void>()
    const held = [inTurn('alice', () => promise), inTurn('alice', () => promise)]
    let ran = false

    expect(
      inTurn('alice', async () => {
        ran = true
      }),
    ).toBeNull()
    expect(await inTurn('bob', async () => 'bob')).toBe('bob')

    resolve()
    await Promise.all(held)
    expect(ran).toBe(false)
    expect(await inTurn('alice', async () => 'alice')).toBe('alice')
  })

  test('a failed task frees its place', async () => {
    const inTurn = createUserTurns(1)
    await expect(inTurn('alice', () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(await inTurn('alice', async () => 'next')).toBe('next')
  })
})
