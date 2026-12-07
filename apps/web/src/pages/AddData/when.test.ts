import { describe, expect, test } from 'vitest'

import {
  activityTimes,
  endsBeforeStart,
  missingTime,
  initialTimes,
  initialWhen,
  lengthLabel,
  startForLength,
  submitLabel,
} from './when'

const now = new Date(2026, 11, 7, 14, 30, 42)
const isoAt = (hour: number, minute: number, day = 7) => new Date(2026, 11, day, hour, minute).toISOString()

describe('initialWhen', () => {
  test('starts a timer when nothing is prefilled', () => {
    expect(initialWhen(undefined)).toBe('now')
    expect(initialWhen('')).toBe('now')
  })

  test('logs an earlier activity when a time is prefilled', () => {
    expect(initialWhen(isoAt(9, 0))).toBe('earlier')
  })

  test('ignores an unparseable prefill', () => {
    expect(initialWhen('not a date')).toBe('now')
  })
})

describe('initialTimes', () => {
  test('without a prefill, the last hour up to now', () => {
    expect(initialTimes(undefined, now)).toEqual({
      end: '2026-12-07T14:30',
      moment: '2026-12-07T14:30',
      start: '2026-12-07T13:30',
    })
  })

  test('an unparseable prefill is treated as none', () => {
    expect(initialTimes('garbage', now)).toEqual(initialTimes(undefined, now))
  })

  test('a prefill well in the past starts there and lasts an hour', () => {
    expect(initialTimes(isoAt(9, 15), now)).toEqual({
      end: '2026-12-07T10:15',
      moment: '2026-12-07T09:15',
      start: '2026-12-07T09:15',
    })
  })

  test('a prefill less than an hour ago ends now', () => {
    expect(initialTimes(isoAt(14, 0), now)).toEqual({
      end: '2026-12-07T14:30',
      moment: '2026-12-07T14:00',
      start: '2026-12-07T14:00',
    })
  })

  test('a prefill in the future lasts an hour', () => {
    expect(initialTimes(isoAt(18, 0), now)).toEqual({
      end: '2026-12-07T19:00',
      moment: '2026-12-07T18:00',
      start: '2026-12-07T18:00',
    })
  })

  test('a prefill seconds ago never ends before it starts', () => {
    const justBefore = new Date(2026, 11, 7, 14, 30, 30).toISOString()
    const times = initialTimes(justBefore, now)
    expect(times.start).toBe('2026-12-07T14:30')
    expect(times.end).toBe('2026-12-07T14:30')
  })
})

describe('lengthLabel', () => {
  test('minutes under an hour', () => {
    expect(lengthLabel('2026-12-07T10:00', '2026-12-07T10:45')).toBe('45 min')
  })

  test('whole hours', () => {
    expect(lengthLabel('2026-12-07T10:00', '2026-12-07T11:00')).toBe('1 h')
  })

  test('hours and minutes', () => {
    expect(lengthLabel('2026-12-07T10:00', '2026-12-07T11:15')).toBe('1 h 15 min')
  })

  test('across midnight', () => {
    expect(lengthLabel('2026-12-06T23:30', '2026-12-07T01:00')).toBe('1 h 30 min')
  })

  test('equal times', () => {
    expect(lengthLabel('2026-12-07T10:00', '2026-12-07T10:00')).toBe('0 min')
  })

  test('nothing when the end is before the start', () => {
    expect(lengthLabel('2026-12-07T10:00', '2026-12-07T09:59')).toBeUndefined()
  })

  test('nothing when either time is unparseable', () => {
    expect(lengthLabel('', '2026-12-07T10:00')).toBeUndefined()
    expect(lengthLabel('2026-12-07T10:00', 'x')).toBeUndefined()
  })
})

describe('endsBeforeStart', () => {
  test('true only when the end is earlier', () => {
    expect(endsBeforeStart('2026-12-07T10:00', '2026-12-07T09:00')).toBe(true)
    expect(endsBeforeStart('2026-12-07T10:00', '2026-12-07T10:00')).toBe(false)
    expect(endsBeforeStart('2026-12-07T10:00', '2026-12-07T11:00')).toBe(false)
  })

  test('false when either time is unparseable', () => {
    expect(endsBeforeStart('', '2026-12-07T09:00')).toBe(false)
    expect(endsBeforeStart('2026-12-07T10:00', '')).toBe(false)
  })
})

describe('missingTime', () => {
  const times = { end: '2026-12-07T11:00', moment: '2026-12-07T10:30', start: '2026-12-07T10:00' }

  test('never asks for a time when starting now', () => {
    expect(missingTime('now', { end: '', moment: '', start: '' })).toBe(false)
  })

  test('needs both ends for an earlier activity', () => {
    expect(missingTime('earlier', times)).toBe(false)
    expect(missingTime('earlier', { ...times, start: '' })).toBe(true)
    expect(missingTime('earlier', { ...times, end: '' })).toBe(true)
    expect(missingTime('earlier', { ...times, moment: '' })).toBe(false)
  })

  test('needs the one time for a moment', () => {
    expect(missingTime('moment', times)).toBe(false)
    expect(missingTime('moment', { ...times, moment: '' })).toBe(true)
    expect(missingTime('moment', { ...times, start: '', end: '' })).toBe(false)
  })
})

describe('startForLength', () => {
  test('counts back from the end', () => {
    expect(startForLength('2026-12-07T10:00', 15)).toBe('2026-12-07T09:45')
    expect(startForLength('2026-12-07T10:00', 30)).toBe('2026-12-07T09:30')
    expect(startForLength('2026-12-07T00:30', 60)).toBe('2026-12-06T23:30')
  })

  test('empty when the end is unparseable', () => {
    expect(startForLength('', 15)).toBe('')
  })
})

describe('activityTimes', () => {
  const times = { end: '2026-12-07T11:00', moment: '2026-12-07T12:00', start: '2026-12-07T10:00' }

  test('earlier sends start and end', () => {
    expect(activityTimes('earlier', times)).toEqual({ end_time: isoAt(11, 0), start_time: isoAt(10, 0) })
  })

  test('a moment sends only its time', () => {
    expect(activityTimes('moment', times)).toEqual({ start_time: isoAt(12, 0) })
  })
})

describe('submitLabel', () => {
  test('a timer starts', () => {
    expect(submitLabel('now', false)).toBe('Start timer')
    expect(submitLabel('now', true)).toBe('Starting...')
  })

  test('anything else is added', () => {
    expect(submitLabel('earlier', false)).toBe('Add activity')
    expect(submitLabel('moment', false)).toBe('Add activity')
    expect(submitLabel('moment', true)).toBe('Adding...')
  })
})
