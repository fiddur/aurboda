import type { Timer } from '@aurboda/api-spec'

import { useEffect, useState } from 'preact/hooks'

import { useHeldPage } from '../../state/page-hold'
import { keepScreenAwake } from '../../utils/keepAwake'
import { timerAudio } from '../TimerPlayer/runner'
import { type HoldHandle, type HoldRunnerDeps, startHold } from './holdRun'

const holdDeps = (keepAwake: boolean): HoldRunnerDeps => ({
  audio: timerAudio,
  keepAwake: keepAwake ? () => keepScreenAwake() : () => () => undefined,
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
})

/**
 * The page's hold, stopped when the page leaves it. `keepAwake` false for a page that already keeps the screen
 * on (the live session), whose keep-awake a hold must not let go of.
 */
export const useHold = ({ keepAwake }: { keepAwake: boolean }) => {
  const [hold, setHold] = useState<HoldHandle>()
  useHeldPage(hold !== undefined)
  useEffect(() => () => hold?.cancel(), [hold])
  return {
    clear: () => setHold(undefined),
    hold,
    start: (timer: Timer, goal_s: number | null) =>
      setHold(startHold(holdDeps(keepAwake), { goal_s, timer })),
  }
}
