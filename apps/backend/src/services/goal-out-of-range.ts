import { getMetricDisplayName, type GoalProgress, goalStatus } from '@aurboda/api-spec'

import type { GoalRangeStateRecord, NotificationRecord } from '../db/types.ts'

import { dayKey } from './day-keys.ts'
import { formatMeasureValue } from './feed-exercises.ts'
import { goalWindowStartDay, toWidgetProgress } from './goals.ts'

/** Exactly the max is in range, and so is a value below the min. */
export const isOverMax = (p: GoalProgress): boolean =>
  p.max !== undefined && goalStatus(p.current, p.min, p.max) === 'over'

export interface GoalRangeStep {
  raise: GoalProgress[]
  save: GoalRangeStateRecord[]
  drop: string[]
}

/**
 * Raises only on a stored in-range state turning over. A goal first seen, or seen with another
 * max, is stored as it is without raising, so one already over waits until it was back in range.
 */
export const goalRangeStep = (progress: GoalProgress[], stored: GoalRangeStateRecord[]): GoalRangeStep => {
  const storedById = new Map(stored.map((row) => [row.goal_id, row]))
  const withMax = progress.filter((p): p is GoalProgress & { max: number } => p.max !== undefined)
  const raise: GoalProgress[] = []
  const save: GoalRangeStateRecord[] = []
  for (const p of withMax) {
    const over = isOverMax(p)
    const row = storedById.get(p.id)
    const next = { goal_id: p.id, max: p.max, over }
    if (row === undefined || row.max !== p.max) {
      save.push(next)
    } else if (row.over !== over) {
      if (over) raise.push(p)
      save.push(next)
    }
  }
  const kept = new Set(withMax.map((p) => p.id))
  const drop = stored.filter((row) => !kept.has(row.goal_id)).map((row) => row.goal_id)
  return { drop, raise, save }
}

/** The first day of the goal's rolling window; a trend goal has none, so its day. */
export const goalRangeWindowDay = (p: GoalProgress, now: Date, tz: string): string =>
  p.goal_type === 'trend' ? dayKey(now, tz) : goalWindowStartDay(p.window, now, tz)

export const goalOutOfRangeDedupeKey = (goalId: string, day: string): string =>
  `goal_out_of_range:${goalId}:${day}`

const goalRangeLabel = (p: GoalProgress): string =>
  p.goal_type === 'trend' && p.source_type === 'metric' && !p.measure
    ? getMetricDisplayName(p.pattern)
    : toWidgetProgress(p).title

const metricValueText = (unit: string, v: number): string => {
  switch (unit) {
    case 'sec': {
      const minutes = Math.round(v / 60)
      if (minutes < 60) return `${minutes} min`
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    }
    case 'm':
      return `${(v / 1000).toFixed(1)} km`
    case 'count':
      return Math.round(v).toLocaleString('en-US')
    default:
      return `${Number(v.toFixed(1))} ${unit}`
  }
}

const goalValueText = (p: GoalProgress, v: number): string => {
  if (p.goal_type === 'measure') return formatMeasureValue(p.measure, v)
  if (p.goal_type === 'trend') {
    return p.measure ? formatMeasureValue(p.measure, v) : `${Number(v.toFixed(2))} ${p.display_unit}`.trim()
  }
  return metricValueText(p.unit, v)
}

export const goalOutOfRangeText = (p: GoalProgress): { title: string } => {
  const label = goalRangeLabel(p)
  const maxText = goalValueText(p, p.max ?? 0)
  const valueText = goalValueText(p, p.current)
  return {
    title:
      valueText === maxText
        ? `${label}: over your ${maxText}`
        : `${label}: ${valueText}, over your ${maxText}`,
  }
}

export const outOfRangeData = (row: NotificationRecord): { goal_id: string } | null => {
  const data = row.data as { kind?: unknown; goal_id?: unknown } | null
  if (data?.kind !== 'over' || typeof data.goal_id !== 'string') return null
  return { goal_id: data.goal_id }
}
