import {
  activityMeasureUnits,
  cumulativeMetrics,
  type Goal,
  type GoalDayStatus,
  type GoalHistoryDay,
  type GoalHistoryMonth,
  type GoalHistoryQuery,
  type GoalHistoryResponse,
  type GoalHistorySummary,
  type GoalLongestStreak,
  goalStatus,
  isCalendarBasedUnit,
  type MeasureGoal,
  type MetricGoal,
  metricUnits,
  type MetricType,
  parseDuration,
  type TrendGoal,
} from '@aurboda/api-spec'

import {
  getDailyAggregates,
  getDailyAggregateValues,
  getFirstMetricDay,
  getHrZoneSecs,
  getRawDailySums,
} from '../db/index.ts'
import { type ChartFirstDaySource, getChartFirstDay } from './chart-first-day.ts'
import { getCustomMetrics } from './custom-metrics.ts'
import { dayKey, dayKeysEndingAt, dayStartInTz, shiftDayKey } from './day-keys.ts'
import { measureGoalRound, measureGoalSessions } from './measure-goal-sessions.ts'
import { getEffectiveGoals, getEffectiveHrZones, getUserTimezone } from './settings.ts'
import { getTrend } from './trends.ts'

const DAY_MS = 24 * 60 * 60 * 1000

export const windowDays = (window: string): number => {
  const { ms, unit, value } = parseDuration(window)
  if (isCalendarBasedUnit(unit)) return unit === 'd' ? value : unit === 'w' ? value * 7 : value * 30
  return Math.max(1, Math.ceil(ms / DAY_MS))
}

export const rollingSeries = (
  daily: Map<string, number>,
  days: string[],
  windowLength: number,
  todayKey: string,
): Omit<GoalHistoryDay, 'status'>[] =>
  days.map((date) => {
    let value = 0
    for (let i = 0; i < windowLength; i++) value += daily.get(shiftDayKey(date, -i)) ?? 0
    return { contribution: daily.get(date) ?? 0, date, partial: date === todayKey, value }
  })

/** Like `rollingSeries` with the window's max: `contribution` is the day's own best, 0 when none. */
export const rollingMaxSeries = (
  daily: Map<string, number>,
  days: string[],
  windowLength: number,
  todayKey: string,
): Omit<GoalHistoryDay, 'status'>[] =>
  days.map((date) => {
    let value = 0
    for (let i = 0; i < windowLength; i++) value = Math.max(value, daily.get(shiftDayKey(date, -i)) ?? 0)
    return { contribution: daily.get(date) ?? 0, date, partial: date === todayKey, value }
  })

const emptyCounts = (): GoalHistorySummary => ({ days_below: 0, days_met: 0, days_over: 0, days_total: 0 })

const countDay = (counts: GoalHistorySummary, status: GoalDayStatus): void => {
  counts[`days_${status}`]++
  counts.days_total++
}

/** The longest run of completed `met` days, the most recent when tied. */
export const longestStreak = (days: GoalHistoryDay[]): GoalLongestStreak | undefined => {
  let best: GoalLongestStreak | undefined
  let run = 0
  for (const d of days) {
    if (d.partial) continue
    run = d.status === 'met' ? run + 1 : 0
    if (run > 0 && run >= (best?.days ?? 0)) best = { days: run, end_date: d.date }
  }
  return best
}

export const summarize = (
  days: GoalHistoryDay[],
  streakDays: GoalHistoryDay[] = days,
): GoalHistorySummary => {
  const counts = emptyCounts()
  for (const d of days) if (!d.partial) countDay(counts, d.status)
  const longest = longestStreak(streakDays)
  return longest ? { ...counts, longest_streak: longest } : counts
}

/**
 * Where a goal's streak may start: its first day with data (`YYYY-MM-DD`), `null` when it has
 * none, or `undefined` when there is no cut (a trend goal's history starts at its first sample).
 */
export type GoalFirstDay = string | null | undefined

export interface GoalFirstDayDeps {
  getChartFirstDay: (user: string, source: ChartFirstDaySource) => Promise<string | undefined>
  getFirstMetricDay: typeof getFirstMetricDay
}

const goalFirstDayDeps: GoalFirstDayDeps = {
  getChartFirstDay: (user, source) => getChartFirstDay(user, source),
  getFirstMetricDay: (...args) => getFirstMetricDay(...args),
}

export const goalFirstDay = async (
  user: string,
  goal: Goal,
  tz: string,
  deps: GoalFirstDayDeps = goalFirstDayDeps,
): Promise<GoalFirstDay> => {
  if (goal.goal_type === 'trend') return undefined
  const source =
    goal.goal_type === 'metric'
      ? { pattern: goal.metric, source_type: 'metric' as const, tz }
      : { pattern: goal.activity_type, source_type: 'activity_type' as const, tz }
  const first = await deps.getChartFirstDay(user, source)
  if (first !== undefined) return first
  if (goal.goal_type !== 'metric' || !cumulativeMetrics.includes(goal.metric)) return null
  // Every source, as getDailyMetricSums falls back to raw sums: the cut has to agree with the series.
  return (await deps.getFirstMetricDay(user, goal.metric, null, tz)) ?? null
}

/** The days a streak may count: from the first day with data on, none when there is no data. */
export const streakDaysFrom = (days: GoalHistoryDay[], firstDay: GoalFirstDay): GoalHistoryDay[] => {
  if (firstDay === undefined) return days
  if (firstDay === null) return []
  return days.filter((d) => d.date >= firstDay)
}

export const foldMonths = (days: GoalHistoryDay[]): GoalHistoryMonth[] => {
  const months = new Map<string, GoalHistoryMonth>()
  for (const d of days) {
    const month = d.date.slice(0, 7)
    const entry = months.getOrInsertComputed(month, () => ({ ...emptyCounts(), month, partial: false }))
    if (d.partial) entry.partial = true
    else countDay(entry, d.status)
  }
  return [...months.values()]
}

const sumByDay = (rows: { date: string; sum: number }[]): Map<string, number> => {
  const sums = new Map<string, number>()
  for (const row of rows) sums.set(row.date, (sums.get(row.date) ?? 0) + row.sum)
  return sums
}

export const getDailyMetricSums = async (
  user: string,
  metric: MetricType,
  start: Date,
  end: Date,
  tz: string,
): Promise<Map<string, number>> => {
  if (metric.startsWith('hr_zone_')) {
    const { zones } = await getEffectiveHrZones(user)
    const rows = await getHrZoneSecs(user, start, end, zones, '1d', tz)
    const zoneIndex = parseInt(metric.replace('hr_zone_', '').replace('_sec', ''), 10) as
      | 0
      | 1
      | 2
      | 3
      | 4
      | 5
    const sums = new Map<string, number>()
    for (const row of rows) {
      if (row.bucket_start) sums.set(dayKey(row.bucket_start, tz), row.secs[zoneIndex] ?? 0)
    }
    return sums
  }

  if (cumulativeMetrics.includes(metric)) {
    const values = await getDailyAggregateValues(user, metric, start, end, tz)
    // Same last resort as getMetricSum in goals.ts: every source, so the history
    // agrees with the progress bar when steps come from a non-aggregate source.
    return values.size > 0 ? values : sumByDay(await getRawDailySums(user, metric, start, end, tz))
  }

  return sumByDay(await getDailyAggregates(user, [metric], start, end, tz))
}

const metricGoalDays = async (
  user: string,
  goal: MetricGoal,
  days: string[],
  today: Date,
  tz: string,
): Promise<GoalHistoryDay[]> => {
  const w = windowDays(goal.window)
  const start = dayStartInTz(shiftDayKey(days[0], -(w - 1)), tz)
  const daily = await getDailyMetricSums(user, goal.metric, start, today, tz)
  return rollingSeries(daily, days, w, dayKey(today, tz)).map((d) => ({
    ...d,
    status: goalStatus(d.value, goal.min, goal.max),
  }))
}

const measureGoalDays = async (
  user: string,
  goal: MeasureGoal,
  days: string[],
  today: Date,
  tz: string,
): Promise<GoalHistoryDay[]> => {
  const w = windowDays(goal.window)
  const start = dayStartInTz(shiftDayKey(days[0], -(w - 1)), tz)
  const measured = await measureGoalSessions(user, goal, start, today)
  const combine = goal.aggregation === 'max' ? Math.max : (a: number, b: number) => a + b
  const daily = new Map<string, number>()
  for (const { activity, measures } of measured) {
    const value = measures[goal.measure]
    if (value === undefined) continue
    const key = dayKey(activity.start_time, tz)
    const prev = daily.get(key)
    daily.set(key, prev === undefined ? value : combine(prev, value))
  }
  const series = goal.aggregation === 'max' ? rollingMaxSeries : rollingSeries
  const round = measureGoalRound(goal)
  return series(daily, days, w, dayKey(today, tz)).map((d) => {
    const value = round(d.value)
    return {
      ...d,
      ...(d.contribution === undefined ? {} : { contribution: round(d.contribution) }),
      status: goalStatus(value, goal.min, goal.max),
      value,
    }
  })
}

const trendGoalHistory = async (
  user: string,
  goal: TrendGoal,
  lookbackDays: number,
  todayKey: string,
  tz: string,
): Promise<{ days: GoalHistoryDay[]; unit: string }> => {
  const customMetrics = await getCustomMetrics(user)
  const trend = await getTrend(user, {
    aggregation: goal.aggregation,
    custom_metrics: customMetrics,
    display_period: goal.display_period,
    filter_field: goal.filter_field,
    filter_value: goal.filter_value,
    half_life_days: goal.half_life_days,
    lookback_days: lookbackDays,
    measure: goal.measure,
    pattern: goal.pattern,
    source_type: goal.source_type,
    tz,
  })
  const days = trend.history.map(({ date, value }) => ({
    date,
    partial: date === todayKey,
    status: goalStatus(value, goal.min, goal.max),
    value,
  }))
  return { days, unit: trend.display_unit }
}

export const goalDaysAndUnit = async (
  user: string,
  goal: Goal,
  query: GoalHistoryQuery,
  today: Date,
  tz: string,
): Promise<{ days: GoalHistoryDay[]; unit: string }> => {
  if (goal.goal_type === 'trend') {
    return trendGoalHistory(user, goal, query.lookback_days, dayKey(today, tz), tz)
  }
  const keys = dayKeysEndingAt(today, query.lookback_days + 1, tz)
  if (goal.goal_type === 'measure') {
    return {
      days: await measureGoalDays(user, goal, keys, today, tz),
      unit: activityMeasureUnits[goal.measure],
    }
  }
  return { days: await metricGoalDays(user, goal, keys, today, tz), unit: metricUnits[goal.metric] }
}

export const getGoalHistory = async (
  user: string,
  goalId: string,
  query: GoalHistoryQuery,
): Promise<GoalHistoryResponse | null> => {
  const [goals, tz] = await Promise.all([getEffectiveGoals(user), getUserTimezone(user)])
  const goal = goals.find((g) => g.id === goalId)
  if (!goal) return null

  const [{ days, unit }, firstDay] = await Promise.all([
    goalDaysAndUnit(user, goal, query, new Date(), tz),
    goalFirstDay(user, goal, tz),
  ])

  return {
    bucket: query.bucket,
    ...(query.bucket === 'month' ? { months: foldMonths(days) } : { days }),
    goal,
    max: goal.max,
    min: goal.min,
    success: true,
    summary: summarize(days, streakDaysFrom(days, firstDay)),
    unit,
  }
}
