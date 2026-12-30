import { describe, expect, test } from 'vitest'

import { parseHalfLife } from './half-life'

describe('parseHalfLife', () => {
  test('takes whole days that a trend can have', () => {
    expect(parseHalfLife('30', 15)).toBe(30)
    expect(parseHalfLife('3650', 15)).toBe(3650)
  })

  test.each([undefined, '', '0', '-7', '7.5', '3651', 'slow'])('falls back for %s', (raw) => {
    expect(parseHalfLife(raw, 15)).toBe(15)
  })
})
