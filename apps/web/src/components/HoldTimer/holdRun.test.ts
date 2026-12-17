import type { Timer, TimerCue } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { TimerAudio, TimerAudioRun } from '../TimerPlayer/timerAudio'

import { startHold } from './holdRun'

const T0 = Date.parse('2026-12-16T08:00:00Z')

const hold = (over: Partial<Timer> = {}): Timer => ({
  at_length: 'keep_going',
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  id: '00000000-0000-4000-8000-000000000001',
  length_s: 90,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
  ...over,
})

const setup = ({ native = false }: { native?: boolean } = {}) => {
  const log: string[] = []
  const scheduled: { cues: TimerCue[]; startSoundAtMs: number }[] = []
  const played: TimerAudioRun[] = []
  let now = T0
  const audio: TimerAudio = {
    schedule: (cues, startSoundAtMs) => {
      scheduled.push({ cues, startSoundAtMs })
      return () => log.push('silenced')
    },
    unlock: () => log.push('unlocked'),
    ...(native
      ? {
          playRun: (r: TimerAudioRun) => {
            played.push(r)
            return { attach: () => log.push('attach'), cancel: () => log.push('native cancelled') }
          },
        }
      : {}),
  }
  const deps = {
    audio,
    keepAwake: () => {
      log.push('awake')
      return () => log.push('asleep')
    },
    newId: () => 'run-1',
    now: () => now,
  }
  return { deps, log, played, scheduled, setNow: (t: number) => (now = t) }
}

describe('startHold', () => {
  test('plays the count-in and the goal as the length on the page, keeping the screen awake', () => {
    const { deps, log, scheduled } = setup()
    const handle = startHold(deps, { goal_s: 45, timer: hold() })
    expect(handle.run).toMatchObject({ count_in_started_at: T0, goal_s: 45, start_sound_at: T0 + 5000 })
    expect(log).toEqual(['unlocked', 'awake'])
    expect(handle.native).toBe(false)
    expect(scheduled[0]?.startSoundAtMs).toBe(T0 + 5000)
    expect(scheduled[0]?.cues.map((c) => [c.at_s, c.kind])).toEqual([
      [-3, 'tick'],
      [-2, 'tick'],
      [-1, 'tick'],
      [0, 'start'],
      [45, 'end'],
    ])
  })

  test('Done answers the whole seconds held from the start sound and stops the sounds', () => {
    const { deps, log, setNow } = setup()
    const handle = startHold(deps, { goal_s: 45, timer: hold() })
    setNow(T0 + 5000 + 52_400)
    expect(handle.done()).toEqual({
      end_time: new Date(T0 + 57_400).toISOString(),
      held_s: 52,
      start_time: new Date(T0 + 5000).toISOString(),
    })
    expect(log).toEqual(['unlocked', 'awake', 'silenced', 'asleep'])
  })

  test('Done in the count-in holds nothing; cancel stops the sounds once', () => {
    const { deps, log, setNow } = setup()
    const handle = startHold(deps, { goal_s: null, timer: hold() })
    setNow(T0 + 2000)
    expect(handle.done()).toBeUndefined()
    handle.cancel()
    expect(log).toEqual(['unlocked', 'awake', 'silenced', 'asleep'])
  })

  test('Done in the first second after the start sound holds nothing either (#2462)', () => {
    const { deps, setNow } = setup()
    const handle = startHold(deps, { goal_s: 45, timer: hold() })
    setNow(T0 + 5000 + 900)
    expect(handle.done()).toBeUndefined()
  })

  test("hands the run to the device's player with the goal as a length it counts past, without an activity", () => {
    const { deps, log, played, scheduled } = setup({ native: true })
    const handle = startHold(deps, { goal_s: 30, timer: hold({ at_length: 'stop' }) })
    expect(scheduled).toEqual([])
    expect(handle.native).toBe(true)
    expect(played[0]).toMatchObject({
      count_in_from_ms: T0,
      run_id: 'run-1',
      start_sound_at_ms: T0 + 5000,
      timer: { at_length: 'keep_going', length_s: 30 },
    })
    handle.cancel()
    expect(log).toEqual(['unlocked', 'native cancelled'])
  })
})
