import type { Timer } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  exerciseTimerOf,
  hasTimedSets,
  heldSeconds,
  holdGoal,
  holdPhase,
  holdPlayerTimer,
  type HoldRun,
  holdText,
  holdTimerDraft,
  holdTimerSummary,
  lastHoldOf,
} from './holdModel'

const T0 = Date.parse('2026-12-16T08:00:00Z')

const hold = (over: Partial<Timer> = {}): Timer => ({
  at_length: 'keep_going',
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  id: '00000000-0000-4000-8000-000000000001',
  length_s: null,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
  ...over,
})

const run = (goal_s: number | null, timer = hold()): HoldRun => ({
  count_in_started_at: T0,
  goal_s,
  run_id: 'run-1',
  start_sound_at: T0 + timer.count_in_s * 1000,
  timer,
})

describe('exerciseTimerOf', () => {
  test('finds the exercise timer ignoring case and surrounding spaces', () => {
    const own = hold({ count_in_s: 10 })
    const timers = [{ exercise: 'Dead hang', timer: own }]
    expect(exerciseTimerOf(timers, ' dead HANG ')).toBe(own)
    expect(exerciseTimerOf(timers, 'Plank')).toBeUndefined()
    expect(exerciseTimerOf(undefined, 'Plank')).toBeUndefined()
  })
})

describe('holdGoal', () => {
  test('takes the planned time, else the typed seconds, else the last hold', () => {
    expect(holdGoal({ last: 40, planned: 60, typed: 45 })).toBe(60)
    expect(holdGoal({ last: 40, typed: 45 })).toBe(45)
    expect(holdGoal({ last: 40 })).toBe(40)
  })

  test('has no goal without a positive number, and rounds to whole seconds', () => {
    expect(holdGoal({})).toBeNull()
    expect(holdGoal({ last: 0, planned: undefined, typed: Number.NaN })).toBeNull()
    expect(holdGoal({ typed: 44.6 })).toBe(45)
  })
})

describe('lastHoldOf', () => {
  test('is the newest set with a time', () => {
    expect(lastHoldOf([{ time: 30 }, { time: 42 }, { reps: 5 }])).toBe(42)
    expect(lastHoldOf([{ reps: 5 }])).toBeUndefined()
    expect(lastHoldOf([])).toBeUndefined()
  })
})

describe('holdPlayerTimer', () => {
  test('makes the goal the length and keeps counting past it', () => {
    expect(holdPlayerTimer(hold({ at_length: 'stop', length_s: 90 }), 45)).toMatchObject({
      at_length: 'keep_going',
      length_s: 45,
    })
    expect(holdPlayerTimer(hold(), null).length_s).toBeNull()
  })
})

describe('holdPhase and holdText', () => {
  test('counts in, then holds towards the goal, then past it', () => {
    const r = run(45)
    expect(holdText(holdPhase(r, T0 + 2000))).toEqual({ big: '0:03', sub: 'count-in', title: 'Get ready' })
    expect(holdText(holdPhase(r, T0 + 5000 + 30_000))).toEqual({
      big: '0:30',
      sub: 'goal 0:45',
      title: 'Hold',
    })
    expect(holdText(holdPhase(r, T0 + 5000 + 52_000))).toEqual({
      big: '0:52',
      sub: '+0:07 past the goal',
      title: 'Goal reached',
    })
  })

  test("ignores the timer's own length: a hold without a goal is open-ended", () => {
    const r = run(null, hold({ at_length: 'stop', length_s: 20 }))
    expect(holdText(holdPhase(r, T0 + 5000 + 60_000))).toEqual({ big: '1:00', sub: 'no goal', title: 'Hold' })
  })
})

describe('heldSeconds', () => {
  test('counts whole seconds from the start sound, never below zero', () => {
    expect(heldSeconds({ start_sound_at: T0 }, T0 + 52_900)).toBe(52)
    expect(heldSeconds({ start_sound_at: T0 }, T0 - 1000)).toBe(0)
  })
})

describe('holdTimerSummary', () => {
  test('says the count-in and the sounds, never a length', () => {
    expect(holdTimerSummary(hold({ length_s: 60 }))).toBe(
      '5 s count-in with ticks · start beep · end gong at the goal',
    )
    expect(
      holdTimerSummary(
        hold({
          bells: [{ every_s: 15, sound: { sound: 'wood', strikes: 1 } }],
          count_in_s: 0,
          end_sound: { sound: 'bowl', strikes: 2 },
          start_sound: null,
        }),
      ),
    ).toBe('No count-in · start none · 1 bell · end singing bowl ×2 at the goal')
  })
})

describe('hasTimedSets', () => {
  test('is true when a session has a longest time', () => {
    expect(hasTimedSets([{ measures: { e1rm: 80 } }, { measures: { max_time: 45 } }])).toBe(true)
    expect(hasTimedSets([{ measures: { e1rm: 80 } }, {}])).toBe(false)
  })
})

describe('holdTimerDraft', () => {
  test("keeps the id of the exercise's own timer and drops the default's", () => {
    expect(holdTimerDraft(hold(), true).id).toBe(hold().id)
    expect(holdTimerDraft(hold(), false)).not.toHaveProperty('id')
    expect(holdTimerDraft(hold(), false)).toMatchObject({
      at_length: 'keep_going',
      count_in_s: 5,
      length_min: 0,
    })
  })
})
