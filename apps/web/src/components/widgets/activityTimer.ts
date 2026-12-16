import type { ActivityTimerConfig, ActivityTypeCatalogEntry, Timer } from '@aurboda/api-spec'

import { format } from 'date-fns'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

import { toDisplayName } from '../../utils/displayName'
import { definitionOrCatalogEntry } from '../activityTypeCatalog'
import { isRunningActivity, runningAction } from '../RunningActivities/runningModel'

export const MIS_TAP_MS = 30 * 1000
export const UNDO_MS = 10 * 60 * 1000

export interface TimerTile {
  name: string
  displayName: string
  icon?: string
  running?: Activity
  /** The type's timer with sounds the tile starts; none for a plain timer. */
  timer?: Timer
}

type TimerIds = ActivityTimerConfig['timer_ids']

/** The timer with sounds a tile of `type` runs: the chosen one while the type still has it. */
export const tileTimer = (
  def: Pick<ActivityTypeDefinition, 'timers'> | undefined,
  timerIds: TimerIds,
  type: string,
): Timer | undefined => {
  const id = timerIds?.[type]
  return id === undefined ? undefined : def?.timers?.find((t) => t.id === id)
}

/** The card's timer choices with `type` set to `timerId` (undefined: a plain timer); undefined when none is left. */
export const withTileTimer = (timerIds: TimerIds, type: string, timerId: string | undefined): TimerIds => {
  const { [type]: _dropped, ...rest } = timerIds ?? {}
  const next = timerId ? { ...rest, [type]: timerId } : rest
  return Object.keys(next).length > 0 ? next : undefined
}

/** The timer choices of the types still on the card. */
export const keptTileTimers = (timerIds: TimerIds, types: string[]): TimerIds => {
  const kept = Object.fromEntries(Object.entries(timerIds ?? {}).filter(([type]) => types.includes(type)))
  return Object.keys(kept).length > 0 ? kept : undefined
}

const newestRunning = (type: string, activities: Activity[]): Activity | undefined =>
  activities
    .filter((a) => a.activity_type === type && isRunningActivity(a))
    .reduce<Activity | undefined>(
      (newest, a) => (!newest || a.start_time > newest.start_time ? a : newest),
      undefined,
    )

/**
 * One tile per configured type, in config order, with the newest running activity of that type and the
 * timer with sounds chosen for it (never with one tap).
 */
export const timerTiles = (
  types: string[],
  running: Activity[],
  defs: ActivityTypeDefinition[],
  catalog: ActivityTypeCatalogEntry[],
  timerIds?: TimerIds,
): TimerTile[] =>
  types.map((name) => {
    const def = definitionOrCatalogEntry(name, defs, catalog)
    const timer = tileTimer(
      defs.find((d) => d.name === name),
      timerIds,
      name,
    )
    return {
      displayName: def?.display_name || toDisplayName(name),
      icon: def?.icon || undefined,
      name,
      running: newestRunning(name, running),
      ...(timer ? { timer } : {}),
    }
  })

/** A stop this soon after the start was a mis-tap: the activity is deleted, not saved. */
export const isMisTap = (start: Date, now: number): boolean => now - start.getTime() < MIS_TAP_MS

export interface SwitchStop {
  id: string
  type: string
  discard: boolean
}

/**
 * The running activities of the card's other types, stopped before `startType` starts. Types off the
 * card are left alone, and so is a live strength session, which is finished on its own page.
 */
export const switchStops = (
  types: string[],
  running: Activity[],
  startType: string,
  now: number,
): SwitchStop[] =>
  running.flatMap((a) =>
    a.id &&
    a.activity_type !== startType &&
    types.includes(a.activity_type) &&
    isRunningActivity(a) &&
    runningAction(a).kind === 'stop'
      ? [{ discard: isMisTap(a.start_time, now), id: a.id, type: a.activity_type }]
      : [],
  )

/** Minutes per type of the finished activities, counted from `dayStart`. */
export const todayMinutes = (activities: Activity[], dayStart: Date): Record<string, number> =>
  activities.reduce<Record<string, number>>((sums, a) => {
    if (!a.end_time || isRunningActivity(a)) return sums
    const start = Math.max(a.start_time.getTime(), dayStart.getTime())
    const minutes = (a.end_time.getTime() - start) / 60_000
    if (minutes <= 0) return sums
    return { ...sums, [a.activity_type]: (sums[a.activity_type] ?? 0) + minutes }
  }, {})

/** `35 min`, `1 h`, `1 h 35 min`; at least a minute. */
export const durationLabel = (minutes: number): string => {
  const total = Math.max(1, Math.round(minutes))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

export const todayLabel = (minutes: number | undefined): string | undefined =>
  minutes !== undefined && Math.round(minutes) >= 1 ? `Today ${durationLabel(minutes)}` : undefined

export const savedLabel = (start: Date, now: number): string =>
  `Saved · ${durationLabel((now - start.getTime()) / 60_000)}`

export const loggedLabel = (at: Date): string => `Logged ${format(at, 'HH:mm')}`

export const MIS_TAP_LABEL = 'Under 30 s, not saved'

/** One tap logs a point-in-time activity: only with the flag and exactly one type. */
export const isSingleTap = (config: Pick<ActivityTimerConfig, 'activity_types' | 'single_tap'>): boolean =>
  config.single_tap === true && config.activity_types.length === 1

export const canUndo = (loggedAt: Date, now: number): boolean => now - loggedAt.getTime() < UNDO_MS

/**
 * Whether starting `type` on the card cancels the page's run: another type's run still in its count-in, so
 * nothing of it is logged yet, since the card runs one at a time.
 */
export const cancelsCountIn = (
  playing: { activity_type: string; start_sound_at: number } | null,
  type: string,
  now: number,
): boolean => playing !== null && playing.activity_type !== type && now < playing.start_sound_at
