import type { Timer } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  type TimerAudio,
  type TimerAudioRun,
  type TimerSoundsBridge,
  withNativeTimerSounds,
} from './timerAudio'

const timer: Timer = {
  at_length: 'stop',
  bells: [],
  count_in_s: 10,
  count_in_ticks: false,
  end_sound: null,
  id: '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b',
  length_s: 720,
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
}

const run: TimerAudioRun = {
  activity_type: 'meditation',
  count_in_from_ms: 1000,
  run_id: 'a1',
  start_sound_at_ms: 11_000,
  timer,
}

const webAudio: TimerAudio = { schedule: () => () => undefined, unlock: () => undefined }

const bridge = (answer: string | Error) => {
  const calls: string[] = []
  const fake: TimerSoundsBridge = {
    attach: (runId, activityId) => calls.push(`attach ${runId} ${activityId}`),
    cancel: (runId) => calls.push(`cancel ${runId}`),
    play: (json) => {
      calls.push(`play ${json}`)
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { calls, fake }
}

describe('withNativeTimerSounds', () => {
  test('a page outside the app plays its own sounds', () => {
    expect(withNativeTimerSounds(webAudio, undefined).playRun).toBeUndefined()
  })

  test("hands the run to the app's player and reaches it by the run's id", () => {
    const { calls, fake } = bridge('ok')
    const sounds = withNativeTimerSounds(webAudio, fake).playRun?.(run)

    expect(calls).toEqual([`play ${JSON.stringify(run)}`])
    sounds?.attach('act-1')
    sounds?.cancel()
    expect(calls.slice(1)).toEqual(['attach a1 act-1', 'cancel a1'])
  })

  test('falls back to the page when the player will not play', () => {
    expect(withNativeTimerSounds(webAudio, bridge('refused').fake).playRun?.(run)).toBeUndefined()
    expect(withNativeTimerSounds(webAudio, bridge(new Error('gone')).fake).playRun?.(run)).toBeUndefined()
  })

  test('keeps the web audio for previews', () => {
    expect(withNativeTimerSounds(webAudio, bridge('ok').fake).schedule).toBe(webAudio.schedule)
  })
})
