import { expect, test } from 'vitest'

import { createRecentKeys } from './recent-keys.ts'

test('remembers a key until its time is up, counted from the last time it was added', () => {
  let at = 0
  const recent = createRecentKeys({ now: () => at, ttlMs: 100 })
  recent.add('a')
  at = 60
  recent.add('a')
  at = 159

  expect(recent.has('a')).toBe(true)
  expect(recent.has('b')).toBe(false)
  at = 160
  expect(recent.has('a')).toBe(false)
})

test('keeps the latest keys when full', () => {
  const recent = createRecentKeys({ maxKeys: 2, now: () => 0, ttlMs: 100 })
  for (const key of ['a', 'b', 'c']) recent.add(key)

  expect(['a', 'b', 'c'].map(recent.has)).toEqual([false, true, true])
})
