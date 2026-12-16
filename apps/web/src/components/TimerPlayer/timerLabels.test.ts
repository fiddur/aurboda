import type { Timer } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  activityTimer,
  activityTimerProgress,
  nextText,
  phaseText,
  progressFraction,
  resumableTimer,
  ringText,
} from './timerLabels'

const TIMER_ID = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'
const START = new Date('2026-12-16T08:00:00Z')

const sit = (over: Partial<Timer> = {}): Timer => ({
  at_length: 'stop',
  bells: [{ every_s: 120, sound: { sound: 'gong', strikes: 1 } }],
  count_in_s: 10,
  count_in_ticks: false,
  end_sound: { sound: 'bell', strikes: 3 },
  id: TIMER_ID,
  length_s: 720,
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
  ...over,
})

const at = (s: number) => START.getTime() + s * 1000

describe('phaseText', () => {
  test('names each phase', () => {
    expect(phaseText({ phase: 'count_in', remaining_s: 6.2 })).toBe('Get ready 0:07')
    expect(phaseText({ elapsed_s: 252, length_s: 720, phase: 'running' })).toBe('4:12 of 12:00')
    expect(phaseText({ elapsed_s: 252, length_s: null, phase: 'running' })).toBe('4:12')
    expect(phaseText({ elapsed_s: 732, over_s: 12, phase: 'over' })).toBe('+0:12 over')
  })
})

describe('nextText', () => {
  test('names the next bell by its sound, then the end', () => {
    const timer = sit()
    expect(
      nextText(timer, { elapsed_s: 12, length_s: 720, next: { at_s: 120, kind: 'bell' }, phase: 'running' }),
    ).toBe('Next gong in 1:48')
    expect(
      nextText(timer, { elapsed_s: 690, length_s: 720, next: { at_s: 720, kind: 'end' }, phase: 'running' }),
    ).toBe('Ends in 0:30')
    expect(
      nextText(sit({ at_length: 'keep_going' }), {
        elapsed_s: 690,
        length_s: 720,
        next: { at_s: 720, kind: 'end' },
        phase: 'running',
      }),
    ).toBe('Length reached in 0:30')
  })

  test('says a keep-counting timer runs on, and nothing in the count-in', () => {
    expect(nextText(sit({ at_length: 'keep_going' }), { elapsed_s: 800, over_s: 80, phase: 'over' })).toBe(
      'Keeps counting until you stop',
    )
    expect(nextText(sit(), { phase: 'count_in', remaining_s: 3 })).toBeUndefined()
  })
})

describe('progressFraction', () => {
  test('is the share of the length, full once over, and absent otherwise', () => {
    expect(progressFraction({ elapsed_s: 180, length_s: 720, phase: 'running' })).toBe(0.25)
    expect(progressFraction({ elapsed_s: 800, over_s: 80, phase: 'over' })).toBe(1)
    expect(progressFraction({ elapsed_s: 180, length_s: null, phase: 'running' })).toBeUndefined()
    expect(progressFraction({ phase: 'count_in', remaining_s: 3 })).toBeUndefined()
  })
})

describe('activityTimer', () => {
  const defs = [{ name: 'meditation', timers: [sit()] }]

  test("finds the type's timer of the activity", () => {
    expect(activityTimer({ activity_type: 'meditation', data: { timer_id: TIMER_ID } }, defs)).toEqual(sit())
  })

  test('falls back to the length in the data for a timer since deleted', () => {
    expect(
      activityTimer(
        {
          activity_type: 'meditation',
          data: { planned_length_s: 600, stops_at_length: true, timer_id: 'gone' },
        },
        defs,
      ),
    ).toMatchObject({ at_length: 'stop', bells: [], length_s: 600 })
  })

  test('is absent for a plain timer', () => {
    expect(activityTimer({ activity_type: 'meditation', data: { in_progress: true } }, defs)).toBeUndefined()
  })
})

describe('activityTimerProgress', () => {
  const defs = [{ name: 'meditation', timers: [sit()] }]
  const activity = { activity_type: 'meditation', data: { timer_id: TIMER_ID }, start_time: START }

  test('counts from the activity start', () => {
    expect(activityTimerProgress(activity, defs, at(252))).toMatchObject({
      fraction: 252 / 720,
      next: 'Next gong in 1:48',
      text: '4:12 of 12:00',
    })
    expect(activityTimerProgress(activity, defs, at(732))).toMatchObject({ fraction: 1, text: '+0:12 over' })
  })

  test('is absent for a plain timer', () => {
    expect(activityTimerProgress({ ...activity, data: { in_progress: true } }, defs, at(252))).toBeUndefined()
  })
})

describe('ringText', () => {
  test('titles each phase with its clock', () => {
    expect(ringText({ phase: 'count_in', remaining_s: 6.2 })).toEqual({
      big: '0:07',
      sub: 'count-in',
      title: 'Get ready',
    })
    expect(ringText({ elapsed_s: 252, length_s: 720, phase: 'running' })).toEqual({
      big: '4:12',
      sub: 'of 12:00',
      title: 'Running',
    })
    expect(ringText({ elapsed_s: 252, length_s: null, phase: 'running' })).toEqual({
      big: '4:12',
      sub: 'no length',
      title: 'Running',
    })
    expect(ringText({ elapsed_s: 732, over_s: 12, phase: 'over' })).toEqual({
      big: '12:12',
      sub: '+0:12 over',
      title: 'Past the length',
    })
  })
})

describe('resumableTimer', () => {
  const defs = [{ name: 'meditation', timers: [sit()] }]
  const running = { activity_type: 'meditation', data: { in_progress: true, timer_id: TIMER_ID }, id: 'a1' }

  test("is the type's timer of a running activity this page does not play", () => {
    expect(resumableTimer(running, defs, undefined)).toEqual(sit())
    expect(resumableTimer(running, defs, 'other')).toEqual(sit())
  })

  test('is absent while it plays here, once stopped, or for a timer since deleted', () => {
    expect(resumableTimer(running, defs, 'a1')).toBeUndefined()
    expect(
      resumableTimer({ ...running, data: { in_progress: false, timer_id: TIMER_ID } }, defs, undefined),
    ).toBeUndefined()
    expect(
      resumableTimer({ ...running, data: { in_progress: true, timer_id: 'gone' } }, defs, undefined),
    ).toBeUndefined()
    expect(resumableTimer({ ...running, data: { in_progress: true } }, defs, undefined)).toBeUndefined()
  })
})
