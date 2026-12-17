import { describe, expect, test } from 'vitest'

import { dateInZone, startOfDateInZone } from './zonedDay'

describe('dateInZone', () => {
  test('is the date where the zone is, not where UTC is', () => {
    const instant = new Date('2026-12-16T23:30:00Z')
    expect(dateInZone(instant, 'UTC')).toBe('2026-12-16')
    expect(dateInZone(instant, 'Europe/Stockholm')).toBe('2026-12-17')
    expect(dateInZone(instant, 'America/New_York')).toBe('2026-12-16')
  })
})

describe('startOfDateInZone', () => {
  test('is midnight in the zone', () => {
    expect(startOfDateInZone('2026-12-17', 'UTC').toISOString()).toBe('2026-12-17T00:00:00.000Z')
    expect(startOfDateInZone('2026-12-17', 'Europe/Stockholm').toISOString()).toBe('2026-12-16T23:00:00.000Z')
    expect(startOfDateInZone('2026-07-01', 'Europe/Stockholm').toISOString()).toBe('2026-06-30T22:00:00.000Z')
    expect(startOfDateInZone('2026-12-17', 'America/New_York').toISOString()).toBe('2026-12-17T05:00:00.000Z')
    expect(startOfDateInZone('2026-12-17', 'Asia/Kolkata').toISOString()).toBe('2026-12-16T18:30:00.000Z')
  })

  test('the days around a change of offset start at midnight', () => {
    expect(startOfDateInZone('2026-03-29', 'Europe/Stockholm').toISOString()).toBe('2026-03-28T23:00:00.000Z')
    expect(startOfDateInZone('2026-03-30', 'Europe/Stockholm').toISOString()).toBe('2026-03-29T22:00:00.000Z')
    expect(startOfDateInZone('2026-10-25', 'Europe/Stockholm').toISOString()).toBe('2026-10-24T22:00:00.000Z')
    expect(startOfDateInZone('2026-10-26', 'Europe/Stockholm').toISOString()).toBe('2026-10-25T23:00:00.000Z')
  })

  test('a day whose midnight is skipped starts when the clocks jump', () => {
    // Santiago moves from -04:00 to -03:00 at midnight on 6 September 2026.
    expect(startOfDateInZone('2026-09-06', 'America/Santiago').toISOString()).toBe('2026-09-06T04:00:00.000Z')
  })

  test('a day after the clocks go back across midnight starts at its own midnight', () => {
    // Santiago moves from -03:00 to -04:00 at midnight on 5 April 2026, back into 4 April.
    expect(startOfDateInZone('2026-04-05', 'America/Santiago').toISOString()).toBe('2026-04-05T04:00:00.000Z')
  })
})
