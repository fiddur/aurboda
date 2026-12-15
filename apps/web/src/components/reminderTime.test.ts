import { describe, expect, test } from 'vitest'

import { snapToFiveMinutes } from './reminderTime'

describe('snapToFiveMinutes', () => {
  test('down to the five-minute step', () => {
    expect(snapToFiveMinutes('07:03')).toBe('07:00')
    expect(snapToFiveMinutes('18:45')).toBe('18:45')
    expect(snapToFiveMinutes('23:59')).toBe('23:55')
    expect(snapToFiveMinutes('07:05:30')).toBe('07:05')
  })

  test('null for no time', () => {
    expect(snapToFiveMinutes('')).toBeNull()
    expect(snapToFiveMinutes('25:00')).toBeNull()
  })
})
