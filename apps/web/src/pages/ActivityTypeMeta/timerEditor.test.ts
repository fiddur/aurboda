import type { Timer } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  canAddTimer,
  draftFromTimer,
  everyChoices,
  everyLabel,
  newTimerDraft,
  timerFromDraft,
  timersWith,
  timersWithout,
} from './timerEditor'

const ID = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'

const sit: Timer = {
  at_length: 'stop',
  bells: [
    { every_s: 120, sound: { sound: 'gong', strikes: 1 } },
    { at_s: 360, sound: { sound: 'chime', strikes: 2 } },
  ],
  count_in_s: 10,
  count_in_ticks: true,
  end_sound: { sound: 'bell', strikes: 3 },
  id: ID,
  length_s: 750,
  name: 'Morning sit',
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: true,
}

describe('the timer editor', () => {
  test('round-trips a timer, keeping the bells it does not edit', () => {
    const draft = draftFromTimer(sit)
    expect(draft).toMatchObject({ every_s: 120, length_min: 12, length_sec: 30, name: 'Morning sit' })
    expect(timerFromDraft(draft)).toEqual({ timer: sit })
  })

  test('a new timer is a valid ten-minute sit', () => {
    expect(timerFromDraft(newTimerDraft())).toMatchObject({
      timer: { at_length: 'stop', bells: [], length_s: 600 },
    })
    expect(timerFromDraft(newTimerDraft())).not.toHaveProperty('timer.id')
  })

  test('no interval drops the repeating bell', () => {
    expect(timerFromDraft({ ...draftFromTimer(sit), every_s: 0 })).toMatchObject({
      timer: { bells: [{ at_s: 360 }] },
    })
  })

  test('no length is open-ended, which only Keep counting allows', () => {
    const open = { ...newTimerDraft(), length_min: 0, length_sec: 0 }
    expect(timerFromDraft(open)).toEqual({
      error: 'Stop and log needs a length; choose Keep counting for a timer with none.',
    })
    expect(timerFromDraft({ ...open, at_length: 'keep_going' })).toMatchObject({ timer: { length_s: null } })
  })

  test('refuses counts out of range', () => {
    expect(timerFromDraft({ ...newTimerDraft(), count_in_s: 301 })).toHaveProperty('error')
    expect(timerFromDraft({ ...newTimerDraft(), count_in_s: 2.5 })).toHaveProperty('error')
    expect(timerFromDraft({ ...newTimerDraft(), length_sec: 60 })).toHaveProperty('error')
    expect(timerFromDraft({ ...newTimerDraft(), length_min: 1441 })).toHaveProperty('error')
  })

  test('drops a blank name', () => {
    expect(timerFromDraft({ ...newTimerDraft(), name: '  ' })).not.toHaveProperty('timer.name')
  })
})

describe('interval labels', () => {
  test('reads as the editor offers it', () => {
    expect(everyLabel(10)).toBe('Every 10 s')
    expect(everyLabel(60)).toBe('Every minute')
    expect(everyLabel(120)).toBe('Every 2 min')
    expect(everyLabel(90)).toBe('Every 1 min 30 s')
  })

  test("offers the timer's own interval too", () => {
    expect(everyChoices(120)).not.toContain(90)
    expect(everyChoices(90)).toContain(90)
  })
})

describe('the list of timers', () => {
  test('a saved timer replaces the one with its id, a new one is added', () => {
    const changed = { ...sit, length_s: 900 }
    expect(timersWith([sit], changed)).toEqual([changed])
    const { id: _id, ...fresh } = sit
    expect(timersWith([sit], fresh)).toEqual([sit, fresh])
  })

  test('a delete removes it by id', () => {
    expect(timersWithout([sit], ID)).toEqual([])
  })

  test('holds five', () => {
    expect(canAddTimer(Array.from({ length: 4 }, () => sit))).toBe(true)
    expect(canAddTimer(Array.from({ length: 5 }, () => sit))).toBe(false)
  })
})
