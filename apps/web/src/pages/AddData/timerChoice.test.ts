import type { Timer } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { chosenTimer, timerChoices } from './timerChoice'

const timer = (id: string): Timer => ({
  at_length: 'stop',
  bells: [],
  count_in_s: 10,
  count_in_ticks: false,
  end_sound: { sound: 'bell', strikes: 3 },
  id,
  length_s: 720,
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
})

describe('timerChoices', () => {
  test("offers the type's timers for Starting now only", () => {
    const def = { timers: [timer('a'), timer('b')] }
    expect(timerChoices(def, 'now').map((t) => t.id)).toEqual(['a', 'b'])
    expect(timerChoices(def, 'earlier')).toEqual([])
    expect(timerChoices(def, 'moment')).toEqual([])
  })

  test('offers nothing for a type without timers or no type', () => {
    expect(timerChoices({ timers: [] }, 'now')).toEqual([])
    expect(timerChoices({}, 'now')).toEqual([])
    expect(timerChoices(undefined, 'now')).toEqual([])
  })
})

describe('chosenTimer', () => {
  test('is No timer by default and when the chosen one is no longer offered', () => {
    const choices = [timer('a')]
    expect(chosenTimer(choices, undefined)).toBeUndefined()
    expect(chosenTimer(choices, 'a')?.id).toBe('a')
    expect(chosenTimer([], 'a')).toBeUndefined()
  })
})
