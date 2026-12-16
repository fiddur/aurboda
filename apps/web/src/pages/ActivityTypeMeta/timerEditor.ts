import {
  type Timer,
  type TimerBell,
  type TimerInput,
  TIMER_MAX_PER_TYPE,
  type TimerSound,
} from '@aurboda/api-spec'

/** The editor's form: one repeating bell is edited, any other bells are kept as they are. */
export interface TimerDraft {
  at_length: Timer['at_length']
  count_in_s: number
  count_in_ticks: boolean
  end_sound: TimerSound | null
  every_s: number
  every_sound: TimerSound
  id?: string
  length_min: number
  length_sec: number
  name: string
  other_bells: TimerBell[]
  start_sound: TimerSound | null
  vibrate: boolean
}

export const EVERY_CHOICES_S = [10, 15, 30, 60, 120, 180, 300, 600]

const MAX_LENGTH_S = 86400

export const newTimerDraft = (): TimerDraft => ({
  at_length: 'stop',
  count_in_s: 10,
  count_in_ticks: false,
  end_sound: { sound: 'bell', strikes: 3 },
  every_s: 0,
  every_sound: { sound: 'gong', strikes: 1 },
  length_min: 10,
  length_sec: 0,
  name: '',
  other_bells: [],
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
})

export const draftFromTimer = (timer: Timer): TimerDraft => {
  const repeating = timer.bells.find((b) => b.every_s !== undefined)
  return {
    at_length: timer.at_length,
    count_in_s: timer.count_in_s,
    count_in_ticks: timer.count_in_ticks,
    end_sound: timer.end_sound,
    every_s: repeating?.every_s ?? 0,
    every_sound: repeating?.sound ?? { sound: 'gong', strikes: 1 },
    id: timer.id,
    length_min: timer.length_s !== null ? Math.floor(timer.length_s / 60) : 0,
    length_sec: timer.length_s !== null ? timer.length_s % 60 : 0,
    name: timer.name ?? '',
    other_bells: timer.bells.filter((b) => b !== repeating),
    start_sound: timer.start_sound,
    vibrate: timer.vibrate,
  }
}

const wholeIn = (value: number, min: number, max: number): boolean =>
  Number.isInteger(value) && value >= min && value <= max

/** The timer the form describes, or why it cannot be saved. */
export const timerFromDraft = (draft: TimerDraft): { error: string } | { timer: TimerInput } => {
  if (!wholeIn(draft.count_in_s, 0, 300)) return { error: 'The count-in is 0 to 300 seconds.' }
  if (!wholeIn(draft.length_min, 0, MAX_LENGTH_S / 60) || !wholeIn(draft.length_sec, 0, 59)) {
    return { error: 'The length is whole minutes and 0 to 59 seconds.' }
  }
  const length = draft.length_min * 60 + draft.length_sec
  if (length > MAX_LENGTH_S) return { error: 'The length is at most 24 hours.' }
  const length_s = length > 0 ? length : null
  if (draft.at_length === 'stop' && length_s === null) {
    return { error: 'Stop and log needs a length; choose Keep counting for a timer with none.' }
  }
  const name = draft.name.trim()
  const bells =
    draft.every_s > 0
      ? [{ every_s: draft.every_s, sound: draft.every_sound }, ...draft.other_bells]
      : draft.other_bells
  return {
    timer: {
      at_length: draft.at_length,
      bells,
      count_in_s: draft.count_in_s,
      count_in_ticks: draft.count_in_ticks,
      end_sound: draft.end_sound,
      ...(draft.id ? { id: draft.id } : {}),
      length_s,
      ...(name ? { name } : {}),
      start_sound: draft.start_sound,
      vibrate: draft.vibrate,
    },
  }
}

/** "Every 10 s", "Every minute", "Every 2 min", "Every 1 min 30 s". */
export const everyLabel = (seconds: number): string => {
  if (seconds === 60) return 'Every minute'
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  if (m === 0) return `Every ${s} s`
  return s === 0 ? `Every ${m} min` : `Every ${m} min ${s} s`
}

/** The interval choices, with the timer's own when it is not one of them. */
export const everyChoices = (current: number): number[] =>
  current > 0 && !EVERY_CHOICES_S.includes(current)
    ? [...EVERY_CHOICES_S, current].sort((a, b) => a - b)
    : EVERY_CHOICES_S

/** The type's timers with `timer` put in place of the one with its id, or added at the end. */
export const timersWith = (timers: Timer[], timer: TimerInput): TimerInput[] =>
  timer.id && timers.some((t) => t.id === timer.id)
    ? timers.map((t) => (t.id === timer.id ? timer : t))
    : [...timers, timer]

export const timersWithout = (timers: Timer[], id: string): Timer[] => timers.filter((t) => t.id !== id)

export const canAddTimer = (timers: Timer[]): boolean => timers.length < TIMER_MAX_PER_TYPE
