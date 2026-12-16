import { describe, expect, test } from 'vitest'

import {
  discardNeedsConfirm,
  elapsedLabel,
  isRunningActivity,
  runningAction,
  runListState,
  runningWindowEnd,
  sinceLabel,
} from './runningModel'

const START = new Date(2026, 11, 6, 9, 5, 0)

describe('isRunningActivity', () => {
  test('is in_progress true with no end', () => {
    expect(isRunningActivity({ data: { in_progress: true } })).toBe(true)
  })

  test('is not a finished, ended or plain activity', () => {
    expect(isRunningActivity({ data: { in_progress: false } })).toBe(false)
    expect(isRunningActivity({ data: { in_progress: true }, end_time: START })).toBe(false)
    expect(isRunningActivity({ data: {} })).toBe(false)
    expect(isRunningActivity({})).toBe(false)
  })
})

describe('elapsedLabel', () => {
  test('M:SS under an hour', () => {
    expect(elapsedLabel(START, START.getTime() + 72_000)).toBe('1:12')
    expect(elapsedLabel(START, START.getTime() + 5_400)).toBe('0:05')
  })

  test('H:MM:SS from an hour', () => {
    expect(elapsedLabel(START, START.getTime() + (3600 + 4 * 60 + 12) * 1000)).toBe('1:04:12')
  })

  test('never negative', () => {
    expect(elapsedLabel(START, START.getTime() - 3000)).toBe('0:00')
  })
})

describe('sinceLabel', () => {
  test('the time when started today', () => {
    expect(sinceLabel(START, new Date(2026, 11, 6, 11, 0))).toBe('since 09:05')
  })

  test('the day too when started on another', () => {
    expect(sinceLabel(START, new Date(2026, 11, 7, 1, 0))).toBe('since Sun 6 Dec 09:05')
  })
})

describe('runningAction', () => {
  test('a strength session continues on its live page', () => {
    expect(runningAction({ activity_type: 'strength_training', id: 'abc' })).toEqual({
      href: '/strength/session/abc',
      kind: 'continue',
    })
  })

  test('any other timer is stopped in place', () => {
    expect(runningAction({ activity_type: 'meditation', id: 'abc' })).toEqual({ kind: 'stop' })
  })
})

describe('discardNeedsConfirm', () => {
  test('only past half an hour', () => {
    expect(discardNeedsConfirm(START, START.getTime() + 30 * 60 * 1000)).toBe(false)
    expect(discardNeedsConfirm(START, START.getTime() + 30 * 60 * 1000 + 1)).toBe(true)
  })
})

describe('runningWindowEnd', () => {
  test('ends at the current minute', () => {
    expect(runningWindowEnd(START, new Date(2026, 11, 6, 9, 47, 31).getTime())).toEqual(
      new Date(2026, 11, 6, 9, 47, 0),
    )
  })

  test('never ends before the start', () => {
    expect(runningWindowEnd(START, new Date(2026, 11, 6, 9, 5, 20).getTime())).toEqual(START)
  })
})

describe('runListState', () => {
  const run = { activity_id: 'a1', started: false }

  test('the run has its own row until the running list has it', () => {
    expect(runListState(null, ['a1'], false)).toBe('none')
    expect(runListState(run, [], false)).toBe('own')
    expect(runListState({ ...run, started: true }, [], false)).toBe('own')
    expect(runListState({ ...run, started: true }, ['b', 'a1'], false)).toBe('listed')
  })

  test('a started run gone from the list it was in was stopped elsewhere', () => {
    expect(runListState({ ...run, started: true }, ['b'], true)).toBe('gone')
    expect(runListState(run, ['b'], true)).toBe('own')
  })
})
