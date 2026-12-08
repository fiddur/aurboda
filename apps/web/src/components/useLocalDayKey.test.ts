import { describe, expect, test } from 'vitest'

import { msToNextLocalDay } from './useLocalDayKey'

describe('msToNextLocalDay', () => {
  test('the time left until the next local midnight', () => {
    expect(msToNextLocalDay(new Date(2026, 4, 4, 23, 59, 0))).toBe(60_000)
    expect(msToNextLocalDay(new Date(2026, 4, 4, 12, 0, 0))).toBe(12 * 60 * 60_000)
  })

  test('at midnight, a whole day', () => {
    expect(msToNextLocalDay(new Date(2026, 4, 4))).toBe(24 * 60 * 60_000)
  })
})
