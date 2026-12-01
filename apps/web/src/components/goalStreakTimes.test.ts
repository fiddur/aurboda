import { describe, expect, test } from 'vitest'

import { snapStreakTime, streakTimeRow, streakTimesUpdate } from './goalStreakTimes'

describe('streakTimeRow', () => {
  test('a stored time is on', () => {
    expect(streakTimeRow({ last_call: '18:00', morning: '06:30' }, {}, 'morning')).toEqual({
      on: true,
      time: '06:30',
    })
  })

  test('an off slot shows the time remembered on the page, else the default', () => {
    const stored = { last_call: null, morning: null }
    expect(streakTimeRow(stored, { last_call: '19:15' }, 'last_call')).toEqual({ on: false, time: '19:15' })
    expect(streakTimeRow(stored, {}, 'last_call')).toEqual({ on: false, time: '18:00' })
    expect(streakTimeRow(stored, {}, 'morning')).toEqual({ on: false, time: '07:00' })
  })

  test('no settings yet reads as off with the default', () => {
    expect(streakTimeRow(undefined, {}, 'morning')).toEqual({ on: false, time: '07:00' })
  })
})

describe('snapStreakTime', () => {
  test('down to the five-minute step', () => {
    expect(snapStreakTime('07:03')).toBe('07:00')
    expect(snapStreakTime('18:45')).toBe('18:45')
    expect(snapStreakTime('23:59')).toBe('23:55')
    expect(snapStreakTime('07:05:30')).toBe('07:05')
  })

  test('null for no time', () => {
    expect(snapStreakTime('')).toBeNull()
    expect(snapStreakTime('25:00')).toBeNull()
  })
})

describe('streakTimesUpdate', () => {
  test('sets one slot and keeps the other', () => {
    const stored = { last_call: '18:00', morning: '07:00' }
    expect(streakTimesUpdate(stored, 'morning', { on: false, time: '07:00' })).toEqual({
      last_call: '18:00',
      morning: null,
    })
    expect(
      streakTimesUpdate({ last_call: null, morning: null }, 'last_call', { on: true, time: '19:30' }),
    ).toEqual({
      last_call: '19:30',
      morning: null,
    })
  })

  test('starts from the defaults when nothing is stored', () => {
    expect(streakTimesUpdate(undefined, 'morning', { on: true, time: '06:00' })).toEqual({
      last_call: '18:00',
      morning: '06:00',
    })
  })
})
