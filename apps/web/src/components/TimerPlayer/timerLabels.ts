import {
  type Timer,
  type TimerCueSound,
  type TimerPhase,
  timerPhase,
  type TimerSoundName,
  timerSounds,
} from '@aurboda/api-spec'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

import { formatClock } from '../../pages/Strength/restTimer'

export const SOUND_LABELS: Record<TimerCueSound, string> = {
  beep: 'Beep',
  bell: 'Bell',
  bowl: 'Singing bowl',
  chime: 'Chime',
  gong: 'Gong',
  tick: 'Tick',
  wood: 'Wood block',
}

export const SOUND_OPTIONS: { label: string; value: TimerSoundName }[] = timerSounds.map((value) => ({
  label: SOUND_LABELS[value],
  value,
}))

/** "Get ready 0:07", "4:12 of 12:00", "4:12" with no length, "+0:12 over". */
export const phaseText = (phase: TimerPhase): string => {
  if (phase.phase === 'count_in') return `Get ready ${formatClock(Math.ceil(phase.remaining_s))}`
  if (phase.phase === 'over') return `+${formatClock(phase.over_s)} over`
  return phase.length_s !== null
    ? `${formatClock(phase.elapsed_s)} of ${formatClock(phase.length_s)}`
    : formatClock(phase.elapsed_s)
}

/** The player's texts: a title, the big clock and the line under it. */
export const ringText = (phase: TimerPhase): { big: string; sub: string; title: string } => {
  if (phase.phase === 'count_in') {
    return { big: formatClock(Math.ceil(phase.remaining_s)), sub: 'count-in', title: 'Get ready' }
  }
  if (phase.phase === 'over') {
    return {
      big: formatClock(phase.elapsed_s),
      sub: `+${formatClock(phase.over_s)} over`,
      title: 'Past the length',
    }
  }
  return {
    big: formatClock(phase.elapsed_s),
    sub: phase.length_s !== null ? `of ${formatClock(phase.length_s)}` : 'no length',
    title: 'Running',
  }
}

/** The sound of the bell that rings at `at_s`. */
const bellSoundAt = (timer: Pick<Timer, 'bells'>, at_s: number): TimerSoundName | undefined =>
  timer.bells.find((b) => (b.every_s !== undefined ? at_s % b.every_s === 0 : b.at_s === at_s))?.sound.sound

/** "Next gong in 1:48", "Ends in 0:30", "Keeps counting until you stop"; nothing in the count-in. */
export const nextText = (
  timer: Pick<Timer, 'at_length' | 'bells' | 'end_sound'>,
  phase: TimerPhase,
): string | undefined => {
  if (phase.phase === 'count_in') return undefined
  if (phase.phase === 'over') {
    return timer.at_length === 'keep_going' ? 'Keeps counting until you stop' : undefined
  }
  const { next } = phase
  if (!next) return undefined
  const left = formatClock(Math.ceil(next.at_s - phase.elapsed_s))
  if (next.kind === 'end') return timer.at_length === 'stop' ? `Ends in ${left}` : `Length reached in ${left}`
  const sound = bellSoundAt(timer, next.at_s)
  return `Next ${sound ? SOUND_LABELS[sound].toLowerCase() : 'bell'} in ${left}`
}

/** How far through its length a run is, 0 to 1; undefined in the count-in or with no length. */
export const progressFraction = (phase: TimerPhase): number | undefined => {
  if (phase.phase === 'over') return 1
  if (phase.phase === 'running' && phase.length_s !== null) {
    return Math.min(1, phase.elapsed_s / phase.length_s)
  }
  return undefined
}

/**
 * The timer a running activity was started from: the type's timer of its `timer_id`, else (a timer
 * since deleted) one made from the length written into the activity. Undefined without a `timer_id`.
 */
export const activityTimer = (
  activity: Pick<Activity, 'activity_type' | 'data'>,
  defs: Pick<ActivityTypeDefinition, 'name' | 'timers'>[],
): Timer | undefined => {
  const timerId = activity.data?.timer_id
  if (typeof timerId !== 'string') return undefined
  const def = defs.find((d) => d.name === activity.activity_type)
  const timer = def?.timers?.find((t) => t.id === timerId)
  if (timer) return timer
  const planned = activity.data?.planned_length_s
  const length_s = typeof planned === 'number' && planned > 0 ? planned : null
  return {
    at_length: activity.data?.stops_at_length === true && length_s !== null ? 'stop' : 'keep_going',
    bells: [],
    count_in_s: 0,
    count_in_ticks: false,
    end_sound: null,
    id: timerId,
    length_s,
    start_sound: null,
    vibrate: false,
  }
}

/**
 * The type's timer of a running activity whose sounds this page is not playing (after a reload, or
 * started on another device), for a Resume; undefined when it plays here or has no such timer.
 */
export const resumableTimer = (
  activity: Pick<Activity, 'activity_type' | 'data' | 'end_time' | 'id'>,
  defs: Pick<ActivityTypeDefinition, 'name' | 'timers'>[],
  playingId: string | undefined,
): Timer | undefined => {
  if (!activity.id || activity.id === playingId || activity.end_time || activity.data?.in_progress !== true) {
    return undefined
  }
  const timerId = activity.data?.timer_id
  return defs.find((d) => d.name === activity.activity_type)?.timers?.find((t) => t.id === timerId)
}

export interface TimerProgress {
  fraction?: number
  next?: string
  phase: TimerPhase
  text: string
}

/** Where a running activity's timer stands at `now`, counted from the activity's start. */
export const timerProgress = (timer: Timer, start: Date, now: number): TimerProgress => {
  const phase = timerPhase(timer, start, start, new Date(now))
  const next = nextText(timer, phase)
  const fraction = progressFraction(phase)
  return {
    ...(fraction !== undefined ? { fraction } : {}),
    ...(next ? { next } : {}),
    phase,
    text: phaseText(phase),
  }
}

/** The progress of a running activity started from a timer; undefined for a plain timer. */
export const activityTimerProgress = (
  activity: Pick<Activity, 'activity_type' | 'data' | 'start_time'>,
  defs: Pick<ActivityTypeDefinition, 'name' | 'timers'>[],
  now: number,
): TimerProgress | undefined => {
  const timer = activityTimer(activity, defs)
  return timer ? timerProgress(timer, activity.start_time, now) : undefined
}
