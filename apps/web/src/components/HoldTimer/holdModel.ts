import {
  type ActivityMeasures,
  type ExerciseTimer,
  type Timer,
  type TimerPhase,
  timerPhase,
  type TimerSound,
} from '@aurboda/api-spec'

import { draftFromTimer, type TimerDraft } from '../../pages/ActivityTypeMeta/timerEditor'
import { formatClock } from '../../pages/Strength/restTimer'
import { SOUND_LABELS } from '../TimerPlayer/timerLabels'

/** One hold on the page: its count-in, the start sound and the goal it is measured against. Times are epoch ms. */
export interface HoldRun {
  count_in_started_at: number
  goal_s: number | null
  run_id: string
  start_sound_at: number
  timer: Timer
}

const nameKey = (name: string): string => name.trim().toLowerCase()

/** The exercise's own timer, matched as the server matches it: trimmed and ignoring case. */
export const exerciseTimerOf = (timers: ExerciseTimer[] | undefined, exercise: string): Timer | undefined =>
  timers?.find((t) => nameKey(t.exercise) === nameKey(exercise))?.timer

const wholePositive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.round(value) : undefined

/** The newest `time` of the sets, newest last; undefined when none has one. */
export const lastHoldOf = (sets: readonly Record<string, unknown>[]): number | undefined =>
  sets
    .map((set) => wholePositive(set.time))
    .filter((time): time is number => time !== undefined)
    .at(-1)

/**
 * The goal of a hold, in whole seconds: the planned time of the set, else the Seconds typed, else the
 * exercise's last hold; null for none (open-ended, no end sound).
 */
export const holdGoal = (sources: { last?: unknown; planned?: unknown; typed?: unknown }): number | null =>
  wholePositive(sources.planned) ?? wholePositive(sources.typed) ?? wholePositive(sources.last) ?? null

/** The timer a device's own player plays for a hold: the goal as its length, counting on past it. */
export const holdPlayerTimer = (timer: Timer, goal_s: number | null): Timer => ({
  ...timer,
  at_length: 'keep_going',
  length_s: goal_s,
})

export const holdPhase = (run: HoldRun, now: number): TimerPhase =>
  timerPhase(run.timer, new Date(run.start_sound_at), new Date(run.count_in_started_at), new Date(now), {
    length_s: run.goal_s,
  })

/** The whole seconds held at `at`, counted from the start sound. */
export const heldSeconds = (run: Pick<HoldRun, 'start_sound_at'>, at: number): number =>
  Math.max(0, Math.floor((at - run.start_sound_at) / 1000))

/** The player's texts: "Get ready" and the count-in, then the held time, the goal and "+0:07 past the goal". */
export const holdText = (phase: TimerPhase): { big: string; sub: string; title: string } => {
  if (phase.phase === 'count_in') {
    return { big: formatClock(Math.ceil(phase.remaining_s)), sub: 'count-in', title: 'Get ready' }
  }
  if (phase.phase === 'over') {
    return {
      big: formatClock(phase.elapsed_s),
      sub: `+${formatClock(phase.over_s)} past the goal`,
      title: 'Goal reached',
    }
  }
  return {
    big: formatClock(phase.elapsed_s),
    sub: phase.length_s !== null ? `goal ${formatClock(phase.length_s)}` : 'no goal',
    title: 'Hold',
  }
}

const soundText = (sound: TimerSound | null): string =>
  sound
    ? `${SOUND_LABELS[sound.sound].toLowerCase()}${sound.strikes > 1 ? ` ×${sound.strikes}` : ''}`
    : 'none'

/** "5 s count-in with ticks · start beep · end gong at the goal": a hold timer, whose length is not used. */
export const holdTimerSummary = (timer: Timer): string =>
  [
    timer.count_in_s > 0
      ? `${timer.count_in_s} s count-in${timer.count_in_ticks ? ' with ticks' : ''}`
      : 'No count-in',
    `start ${soundText(timer.start_sound)}`,
    ...(timer.bells.length > 0 ? [timer.bells.length === 1 ? '1 bell' : `${timer.bells.length} bells`] : []),
    `end ${soundText(timer.end_sound)} at the goal`,
  ].join(' · ')

/** Whether any of the sessions has a timed set: an exercise held for seconds, which a hold timer times. */
export const hasTimedSets = (sessions: readonly { measures?: ActivityMeasures }[]): boolean =>
  sessions.some((s) => (s.measures?.max_time ?? 0) > 0)

/** The editor's form for a hold timer: the exercise's own keeps its id; one made from the default gets its own. */
export const holdTimerDraft = (timer: Timer, own: boolean): TimerDraft => {
  const draft = draftFromTimer(timer)
  if (own) return draft
  const { id: _, ...rest } = draft
  return rest
}
