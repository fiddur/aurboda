import type { HrZoneThresholds } from '@aurboda/api-spec'

import { floorToHour } from '../training-load/banister.ts'

export const WORKOUT_EFFORTS_STATE_NAME = 'workout_efforts'
export const WORKOUT_EFFORTS_VERSION = 1

const HOUR_MS = 60 * 60 * 1000
export const CHUNK_MS = 28 * 24 * HOUR_MS
export const RECHECK_SPAN_MS = 48 * HOUR_MS
export const RECHECK_INTERVAL_MS = HOUR_MS

export interface WorkoutEffortsState {
  /** The rules the stored values were computed with; other rules restart the computation. */
  rules: string
  dirty_rev: number
  /** Workouts from here on must be recomputed. */
  watermark?: string
  /** The stored values cover the workouts from here on. */
  computed_from?: string
  /** The stored values reach back to the earliest workout. */
  complete?: boolean
  rechecked_at?: string
}

export const effortRulesKey = (zones: HrZoneThresholds): string =>
  JSON.stringify([WORKOUT_EFFORTS_VERSION, zones[2], zones[4]])

const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string'

/** The stored state as it is, whatever its rules; undefined when there is none or it does not parse. */
export const decodeState = (stamp: string | null): WorkoutEffortsState | undefined => {
  if (stamp === null) return undefined
  try {
    const parsed = JSON.parse(stamp) as Record<string, unknown> | null
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.rules !== 'string' ||
      typeof parsed.dirty_rev !== 'number' ||
      !isOptionalString(parsed.watermark) ||
      !isOptionalString(parsed.computed_from) ||
      !isOptionalString(parsed.rechecked_at) ||
      (parsed.complete !== undefined && typeof parsed.complete !== 'boolean')
    ) {
      return undefined
    }
    return parsed as unknown as WorkoutEffortsState
  } catch {
    return undefined
  }
}

/** The stored state under `rules`: a state of other rules, or one that does not parse, starts over. */
export const parseState = (stamp: string | null, rules: string): WorkoutEffortsState => {
  const decoded = decodeState(stamp)
  if (!decoded) return { dirty_rev: 0, rules }
  if (decoded.rules !== rules) return { dirty_rev: decoded.dirty_rev, rules }
  return decoded
}

export const serializeState = (state: WorkoutEffortsState): string => JSON.stringify(state)

const earlier = (stored: string | undefined, candidate: Date): string =>
  stored && new Date(stored) <= candidate ? stored : candidate.toISOString()

/**
 * Where the forward pass may start: the hour of the computed range's start. Marks are floored to the hour, so a
 * mark on the earliest workout lies before the range's exact start but not before its hour.
 */
const forwardFloor = (computedFrom: string): Date => floorToHour(new Date(computedFrom))

/**
 * Workouts from `from` on need recomputing: the watermark moves back to it and the dirty rev counts the mark. A mark
 * before the hour of the computed range (a workout older than the earliest one known) reopens the backward fill.
 */
export const withDirtyMark = (current: WorkoutEffortsState | undefined, from: Date): WorkoutEffortsState => {
  const state = current ?? { dirty_rev: 0, rules: '' }
  const before = state.computed_from !== undefined && from < forwardFloor(state.computed_from)
  return {
    ...state,
    ...(before ? { complete: undefined } : {}),
    dirty_rev: state.dirty_rev + 1,
    watermark: earlier(state.watermark, from),
  }
}

/** Nothing is computed yet: the stored values cover nothing from now on, and the fill starts here. */
export const withStart = (state: WorkoutEffortsState, now: Date): WorkoutEffortsState =>
  state.computed_from
    ? state
    : {
        ...state,
        complete: undefined,
        computed_from: now.toISOString(),
        rechecked_at: now.toISOString(),
        watermark: undefined,
      }

export const recheckDue = (state: WorkoutEffortsState, now: Date): boolean =>
  !state.rechecked_at || now.getTime() - new Date(state.rechecked_at).getTime() > RECHECK_INTERVAL_MS

const later = (a: Date, b: Date): Date => (a > b ? a : b)

/**
 * Where the forward pass starts: the watermark, or 48 hours back when the recheck is due, whichever is earlier, but
 * not before the hour of the computed range (the fill covers that). Undefined when nothing is due before now.
 */
export const forwardStart = (state: WorkoutEffortsState, now: Date): Date | undefined => {
  if (!state.computed_from) return undefined
  const candidates = [
    ...(state.watermark ? [new Date(state.watermark).getTime()] : []),
    ...(recheckDue(state, now) ? [now.getTime() - RECHECK_SPAN_MS] : []),
  ]
  if (candidates.length === 0) return undefined
  const start = later(new Date(Math.min(...candidates)), forwardFloor(state.computed_from))
  return start < now ? start : undefined
}

/**
 * After the forward pass wrote [.., chunkEnd): where it continues (undefined when it reached now) and the state to
 * store. With no dirty mark since `revBefore` was read, everything before `chunkEnd` is done. A mark made meanwhile
 * may lie inside the chunk just written (its data read before the change), so a watermark before `chunkEnd` is kept
 * and the pass goes back to it.
 */
export const settleChunk = (
  state: WorkoutEffortsState,
  revBefore: number,
  chunkEnd: Date,
  now: Date,
): { next: Date | undefined; state: WorkoutEffortsState } => {
  const atEnd = chunkEnd >= now
  const moved = { ...state, watermark: atEnd ? undefined : chunkEnd.toISOString() }
  const onward = atEnd ? undefined : chunkEnd
  if (state.dirty_rev === revBefore) return { next: onward, state: moved }
  const stored = state.watermark
  if (stored && new Date(stored) < chunkEnd) {
    const back = state.computed_from
      ? later(new Date(stored), forwardFloor(state.computed_from))
      : new Date(stored)
    return { next: back < now ? back : undefined, state }
  }
  return { next: onward, state: atEnd ? state : moved }
}

/** The next chunk of the backward fill, or undefined when the stored values reach the earliest workout. */
export const nextFillChunk = (
  state: WorkoutEffortsState,
  earliest: Date | undefined,
): { end: Date; start: Date } | undefined => {
  if (state.complete || !state.computed_from) return undefined
  const end = new Date(state.computed_from)
  if (!earliest || earliest >= end) return undefined
  return { end, start: later(earliest, new Date(end.getTime() - CHUNK_MS)) }
}

const markedBefore = (state: WorkoutEffortsState, revBefore: number, at: Date): boolean =>
  state.dirty_rev !== revBefore && state.watermark !== undefined && new Date(state.watermark) < at

/**
 * The fill wrote `chunk`: the computed range reaches back to its start, and is complete once that is the earliest
 * workout. Left as it is when another run moved the range meanwhile; not complete when a workout before the range
 * was marked since the earliest start was read.
 */
export const withFilled = (
  state: WorkoutEffortsState,
  chunk: { end: Date; start: Date },
  earliest: Date | undefined,
  revBefore: number,
): WorkoutEffortsState => {
  if (state.computed_from !== chunk.end.toISOString()) return state
  const reached =
    earliest !== undefined && chunk.start <= earliest && !markedBefore(state, revBefore, chunk.start)
  return { ...state, complete: reached ? true : undefined, computed_from: chunk.start.toISOString() }
}

/** The fill found nothing left before `computedFrom`. */
export const withFillComplete = (
  state: WorkoutEffortsState,
  computedFrom: string,
  revBefore: number,
): WorkoutEffortsState =>
  state.computed_from !== computedFrom || markedBefore(state, revBefore, new Date(computedFrom))
    ? state
    : { ...state, complete: true }
