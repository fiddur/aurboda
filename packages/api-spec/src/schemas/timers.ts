import { z } from 'zod'

export const timerSounds = ['bell', 'gong', 'bowl', 'chime', 'wood', 'beep'] as const

export type TimerSoundName = (typeof timerSounds)[number]

/** The sounds a cue can play: the timer sounds and the count-in tick. */
export type TimerCueSound = TimerSoundName | 'tick'

export const TIMER_MAX_PER_TYPE = 5
export const TIMER_MAX_BELLS = 10

const MAX_SECONDS = 86400

export const timerSoundSchema = z
  .object({
    sound: z.enum(timerSounds).meta({ description: 'Which recording plays' }),
    strikes: z
      .number()
      .int()
      .min(1)
      .max(5)
      .meta({ description: 'How many times it is struck, one after the other (1 to 5)' }),
  })
  .meta({ description: 'A sound a timer plays, struck one to five times', id: 'TimerSound' })

export type TimerSound = z.infer<typeof timerSoundSchema>

export const timerBellSchema = z
  .object({
    at_s: z.number().int().min(1).max(MAX_SECONDS).optional().meta({
      description: 'Ring once, this many seconds after the start sound. Exactly one of every_s and at_s',
    }),
    every_s: z.number().int().min(5).max(MAX_SECONDS).optional().meta({
      description:
        'Ring at every multiple of this many seconds after the start sound, before the length. Exactly one of every_s and at_s',
    }),
    sound: timerSoundSchema,
  })
  .refine((bell) => (bell.every_s === undefined) !== (bell.at_s === undefined), {
    message: 'A bell has exactly one of every_s and at_s',
  })
  .meta({ description: 'An interval bell: repeating (every_s) or once (at_s)', id: 'TimerBell' })

export type TimerBell = z.infer<typeof timerBellSchema>

const timerFields = {
  at_length: z.enum(['stop', 'keep_going']).meta({
    description:
      '`stop`: the activity is stopped and logged at exactly the length; `keep_going`: the end sound rings and the activity runs on until stopped',
  }),
  bells: z.array(timerBellSchema).max(TIMER_MAX_BELLS).meta({ description: 'Interval bells, at most 10' }),
  count_in_s: z.number().int().min(0).max(300).meta({
    description:
      'Seconds of count-in before the start sound (0 to 300). Not logged: the activity starts when the start sound plays',
  }),
  count_in_ticks: z.boolean().meta({ description: 'Tick each of the last three seconds of the count-in' }),
  end_sound: timerSoundSchema.nullable().meta({ description: 'Played at the length; null for none' }),
  id: z.uuid().meta({ description: 'Stable id; a widget or card that picked the timer keeps it by this id' }),
  length_s: z.number().int().min(1).max(MAX_SECONDS).nullable().meta({
    description: 'Planned length in seconds, from the start sound; null for open-ended',
  }),
  name: z
    .string()
    .trim()
    .max(80)
    .optional()
    .meta({ description: 'Optional label, shown instead of the summary' }),
  start_sound: timerSoundSchema
    .nullable()
    .meta({ description: 'Played when the activity starts; null for none' }),
  vibrate: z.boolean().meta({ description: 'Vibrate with each sound where the device can' }),
}

const stopNeedsLength = <T extends { at_length: 'keep_going' | 'stop'; length_s: number | null }>(timer: T) =>
  timer.at_length !== 'stop' || timer.length_s !== null

const stopNeedsLengthIssue = {
  message: 'at_length stop needs a length_s: there is nothing to stop at',
  path: ['at_length'],
}

export const timerSchema = z.object(timerFields).refine(stopNeedsLength, stopNeedsLengthIssue).meta({
  description:
    "A timer with sounds on an activity type: a count-in, a start sound, interval bells, a length with an end sound, and whether the activity stops at the length. Starting one starts the type's activity timer when the start sound plays",
  id: 'Timer',
})

export type Timer = z.infer<typeof timerSchema>

export const timerInputSchema = z
  .object({
    ...timerFields,
    id: timerFields.id.optional().meta({
      description: 'Keep to update an existing timer; leave out for a new one, which the server gives an id',
    }),
  })
  .refine(stopNeedsLength, stopNeedsLengthIssue)
  .meta({ description: 'A timer to store; the server fills a missing id', id: 'TimerInput' })

export type TimerInput = z.infer<typeof timerInputSchema>

/** True when two of the timers carry the same id. */
export const hasDuplicateTimerIds = (timers: { id?: string }[]): boolean => {
  const ids = timers.flatMap((t) => (t.id ? [t.id.toLowerCase()] : []))
  return new Set(ids).size !== ids.length
}

/** Seconds between the strikes of one sound: long rings get room to decay. */
export const TIMER_STRIKE_GAP_S: Record<TimerCueSound, number> = {
  beep: 0.3,
  bell: 1.4,
  bowl: 2.6,
  chime: 1.1,
  gong: 2.4,
  tick: 0,
  wood: 0.3,
}

export type TimerCueKind = 'bell' | 'end' | 'start' | 'tick'

/** One strike: `at_s` is seconds from the start sound (negative in the count-in), `strike` counts from 1. */
export interface TimerCue {
  at_s: number
  kind: TimerCueKind
  sound: TimerCueSound
  strike: number
}

export const TIMER_DEFAULT_HORIZON_S = 4 * 3600

const TICK_COUNT = 3

const strikesOf = (at_s: number, kind: TimerCueKind, sound: TimerSound): TimerCue[] =>
  Array.from({ length: sound.strikes }, (_, i) => ({
    at_s: at_s + i * TIMER_STRIKE_GAP_S[sound.sound],
    kind,
    sound: sound.sound,
    strike: i + 1,
  }))

/** The times a bell rings, below `limit` (the length, or the horizon plus one when open-ended). */
const bellTimes = (bell: TimerBell, limit: number): number[] => {
  if (bell.at_s !== undefined) return bell.at_s < limit ? [bell.at_s] : []
  const every = bell.every_s!
  return Array.from({ length: Math.max(0, Math.ceil(limit / every) - 1) }, (_, i) => (i + 1) * every)
}

const kindOrder: Record<TimerCueKind, number> = { bell: 2, end: 3, start: 1, tick: 0 }

const withLength = <T extends Pick<Timer, 'length_s'>>(timer: T, length_s: number | null | undefined): T =>
  length_s === undefined ? timer : { ...timer, length_s }

/**
 * Every strike the timer plays, sorted by time: count-in ticks (the last three seconds, when on), the
 * start sound at 0, the bells strictly before the length and the end sound at the length. An
 * open-ended timer's bells run up to `horizon_s`. `length_s` overrides the timer's own length.
 */
export const timerCues = (
  source: Pick<Timer, 'bells' | 'count_in_s' | 'count_in_ticks' | 'end_sound' | 'length_s' | 'start_sound'>,
  { horizon_s = TIMER_DEFAULT_HORIZON_S, length_s }: { horizon_s?: number; length_s?: number | null } = {},
): TimerCue[] => {
  const timer = withLength(source, length_s)
  const ticks: TimerCue[] = timer.count_in_ticks
    ? Array.from({ length: Math.min(TICK_COUNT, timer.count_in_s) }, (_, i) => ({
        at_s: -(i + 1),
        kind: 'tick' as const,
        sound: 'tick' as const,
        strike: 1,
      }))
    : []
  const limit = timer.length_s ?? horizon_s + 1
  const bells = timer.bells.flatMap((bell) =>
    bellTimes(bell, limit).flatMap((at) => strikesOf(at, 'bell', bell.sound)),
  )
  const start = timer.start_sound ? strikesOf(0, 'start', timer.start_sound) : []
  const end =
    timer.end_sound && timer.length_s !== null ? strikesOf(timer.length_s, 'end', timer.end_sound) : []
  return [...ticks, ...start, ...bells, ...end].sort(
    (a, b) => a.at_s - b.at_s || kindOrder[a.kind] - kindOrder[b.kind] || a.strike - b.strike,
  )
}

/** The next bell or end after `elapsed_s`, or undefined when none is left. */
export const timerNextCue = (
  timer: Pick<Timer, 'bells' | 'end_sound' | 'length_s'>,
  elapsed_s: number,
): { at_s: number; kind: 'bell' | 'end' } | undefined => {
  const limit = timer.length_s ?? Number.POSITIVE_INFINITY
  const bellAt = timer.bells
    .map((bell) => {
      const next =
        bell.at_s !== undefined
          ? bell.at_s > elapsed_s
            ? bell.at_s
            : undefined
          : (Math.floor(elapsed_s / bell.every_s!) + 1) * bell.every_s!
      return next !== undefined && next < limit ? next : undefined
    })
    .filter((at): at is number => at !== undefined)
  const nextBell = bellAt.length > 0 ? Math.min(...bellAt) : undefined
  const end = timer.length_s !== null && timer.length_s > elapsed_s ? timer.length_s : undefined
  if (nextBell !== undefined && (end === undefined || nextBell < end)) return { at_s: nextBell, kind: 'bell' }
  if (end !== undefined) return { at_s: end, kind: 'end' }
  return undefined
}

export type TimerPhase =
  | { phase: 'count_in'; remaining_s: number }
  | {
      elapsed_s: number
      length_s: number | null
      next?: { at_s: number; kind: 'bell' | 'end' }
      phase: 'running'
    }
  | { elapsed_s: number; over_s: number; phase: 'over' }

/**
 * Where a run stands at `now`. Until the start sound has a time, it is due `count_in_s` after the
 * count-in started. `length_s` overrides the timer's own length.
 */
export const timerPhase = (
  source: Pick<Timer, 'bells' | 'count_in_s' | 'end_sound' | 'length_s'>,
  startSoundAt: Date | null,
  countInStartedAt: Date,
  now: Date,
  { length_s }: { length_s?: number | null } = {},
): TimerPhase => {
  const timer = withLength(source, length_s)
  const start = startSoundAt?.getTime() ?? countInStartedAt.getTime() + timer.count_in_s * 1000
  const elapsed_s = (now.getTime() - start) / 1000
  if (elapsed_s < 0) return { phase: 'count_in', remaining_s: -elapsed_s }
  if (timer.length_s !== null && elapsed_s >= timer.length_s) {
    return { elapsed_s, over_s: elapsed_s - timer.length_s, phase: 'over' }
  }
  const next = timerNextCue(timer, elapsed_s)
  return { elapsed_s, length_s: timer.length_s, ...(next ? { next } : {}), phase: 'running' }
}

/** "12 min", "1 h 30 min", "45 s", "2 min 30 s". */
export const formatTimerLength = (seconds: number): string => {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const parts = [h > 0 ? `${h} h` : '', m > 0 ? `${m} min` : '', s > 0 || seconds === 0 ? `${s} s` : '']
  return parts.filter(Boolean).join(' ')
}

const bellSummary = (bell: TimerBell): string =>
  bell.every_s !== undefined
    ? `${bell.sound.sound} every ${formatTimerLength(bell.every_s)}`
    : `${bell.sound.sound} at ${formatTimerLength(bell.at_s!)}`

/** The timer's label: its name when set, else e.g. "12 min · gong every 2 min". */
export const timerSummary = (timer: Pick<Timer, 'at_length' | 'bells' | 'length_s' | 'name'>): string => {
  if (timer.name) return timer.name
  const length = timer.length_s !== null ? formatTimerLength(timer.length_s) : 'Open-ended'
  const [first, ...rest] = timer.bells
  const bells = first ? [bellSummary(first), ...(rest.length > 0 ? [`+${rest.length} more`] : [])] : []
  const keepGoing = timer.length_s !== null && timer.at_length === 'keep_going' ? ['keeps counting'] : []
  return [length, ...bells, ...keepGoing].join(' · ')
}

export interface TimerActivityData {
  planned_length_s?: number
  stops_at_length: boolean
  timer_id: string
}

/** The facts the server writes into a started activity's data. */
export const timerActivityData = (
  timer: Pick<Timer, 'at_length' | 'id' | 'length_s'>,
): TimerActivityData => ({
  ...(timer.length_s !== null ? { planned_length_s: timer.length_s } : {}),
  stops_at_length: timer.at_length === 'stop' && timer.length_s !== null,
  timer_id: timer.id,
})

/**
 * When a running activity started from a timer that stops at its length should have stopped, once
 * `now` has reached that time; null otherwise.
 */
export const overdueStopTime = (
  data: Record<string, unknown> | null | undefined,
  start_time: Date,
  now: Date,
): Date | null => {
  if (!data || data.in_progress !== true || data.stops_at_length !== true) return null
  const planned = data.planned_length_s
  if (typeof planned !== 'number' || !Number.isFinite(planned) || planned <= 0) return null
  const end = new Date(start_time.getTime() + planned * 1000)
  return now >= end ? end : null
}
