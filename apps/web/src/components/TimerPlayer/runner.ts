import type { TimerSound } from '@aurboda/api-spec'

import { softDeleteActivity, startActivity, stopActivity } from '../../state/api'
import { queryClient } from '../../state/queryClient'
import { keepScreenAwake } from '../../utils/keepAwake'
import { invalidateRunningViews } from '../RunningActivities/queries'
import { createTimerAudio, previewCues } from './timerAudio'
import { createTimerRunner } from './timerRun'

/** The page's one audio player, shared by the runner and the editor's previews. */
export const timerAudio = createTimerAudio()

/** Plays a sound now, struck as often as set: the editor's preview button. */
export const previewTimerSound = (sound: TimerSound): void => {
  timerAudio.unlock()
  timerAudio.schedule(previewCues(sound), Date.now(), { vibrate: false })
}

/** The page's one timer runner, playing through the browser's audio. */
export const timerRunner = createTimerRunner({
  audio: timerAudio,
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  discardActivity: softDeleteActivity,
  keepAwake: () => keepScreenAwake(),
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
  onChanged: () => void invalidateRunningViews(queryClient),
  setTimer: (run, ms) => setTimeout(run, ms),
  startActivity,
  stopActivity,
})
