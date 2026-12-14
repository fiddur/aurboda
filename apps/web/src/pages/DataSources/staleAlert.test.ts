import { describe, expect, it } from 'vitest'

import { parseStaleDaysInput, STALE_DAYS_ERROR } from './staleAlert'

describe('parseStaleDaysInput', () => {
  it('reads empty and 0 as off', () => {
    expect(parseStaleDaysInput('')).toEqual({ days: 0 })
    expect(parseStaleDaysInput('  ')).toEqual({ days: 0 })
    expect(parseStaleDaysInput('0')).toEqual({ days: 0 })
  })

  it('reads whole days from 1 to 365', () => {
    expect(parseStaleDaysInput('1')).toEqual({ days: 1 })
    expect(parseStaleDaysInput(' 14 ')).toEqual({ days: 14 })
    expect(parseStaleDaysInput('365')).toEqual({ days: 365 })
  })

  it('refuses anything else', () => {
    for (const raw of ['366', '-1', '2.5', 'abc', '1e2']) {
      expect(parseStaleDaysInput(raw)).toEqual({ error: STALE_DAYS_ERROR })
    }
  })
})
