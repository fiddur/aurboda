import { type Timer, timerCues } from '@aurboda/api-spec'

import type { TimerAudio } from '../TimerPlayer/timerAudio'

import { heldSeconds, type HoldRun, holdPlayerTimer } from './holdModel'

export interface HoldRunnerDeps {
  audio: TimerAudio
  keepAwake: () => () => void
  newId: () => string
  now: () => number
}

/** A finished hold: the whole seconds held, from the start sound to Done. */
export interface HoldResult {
  end_time: string
  held_s: number
  start_time: string
}

export interface HoldHandle {
  run: HoldRun
  /** The device's own player plays it, with the screen off too. */
  native: boolean
  /** Stops the sounds; nothing is kept. */
  cancel: () => void
  /** Stops the sounds and answers what was held; undefined in the count-in, which holds nothing. */
  done: () => HoldResult | undefined
}

/** The type the device's player names in its notification; a hold logs no activity of its own. */
const HOLD_ACTIVITY_TYPE = 'strength_training'

/**
 * Starts a hold's count-in and sounds: through the device's own player where there is one (the Android app),
 * else on the page, keeping the screen awake. Call it from the tap that starts the hold, so the page may play
 * sound.
 */
export const startHold = (
  deps: HoldRunnerDeps,
  input: { goal_s: number | null; timer: Timer },
): HoldHandle => {
  const now = deps.now()
  const run: HoldRun = {
    count_in_started_at: now,
    goal_s: input.goal_s,
    run_id: deps.newId(),
    start_sound_at: now + input.timer.count_in_s * 1000,
    timer: input.timer,
  }
  deps.audio.unlock()
  const native = deps.audio.playRun?.({
    activity_type: HOLD_ACTIVITY_TYPE,
    count_in_from_ms: run.count_in_started_at,
    run_id: run.run_id,
    start_sound_at_ms: run.start_sound_at,
    timer: holdPlayerTimer(run.timer, run.goal_s),
  })
  let release: (() => void) | undefined
  if (native) {
    release = native.cancel
  } else {
    const cancelSounds = deps.audio.schedule(
      timerCues(run.timer, { length_s: run.goal_s }),
      run.start_sound_at,
      {
        vibrate: run.timer.vibrate,
      },
    )
    const awake = deps.keepAwake()
    release = () => {
      cancelSounds()
      awake()
    }
  }
  const end = () => {
    release?.()
    release = undefined
  }
  return {
    cancel: end,
    done: () => {
      const at = deps.now()
      end()
      const held_s = heldSeconds(run, at)
      if (at < run.start_sound_at || held_s < 1) return undefined
      return {
        end_time: new Date(at).toISOString(),
        held_s,
        start_time: new Date(run.start_sound_at).toISOString(),
      }
    },
    native: native !== undefined,
    run,
  }
}
