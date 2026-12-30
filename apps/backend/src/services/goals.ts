import {
  measureGoalTitle,
  activityMeasureUnits,
  type ActivityTypeDefinition,
  cumulativeMetrics,
  type CustomMetricDefinition,
  getMetricDisplayName,
  type Goal,
  type GoalPreviewBody,
  type GoalPreviewResponse,
  type GoalStreak,
  isCalendarBasedUnit,
  type MeasureGoal,
  type MeasureGoalProgress,
  measureFilterSubject,
  metricUnits,
  parseDuration,
  type GoalProgress,
  type MetricGoalProgress,
  type MetricType,
  type TrendGoal,
  type TrendGoalProgress,
  trendGoalTitle,
  type WidgetGoalProgress,
} from '@aurboda/api-spec'

import {
  getActivityTypeDefinitions,
  getDailyAggregates,
  getDailyAggregateValues,
  getHrZoneSecs,
  getRawDailySum,
} from '../db/index.ts'
import { getCustomMetrics } from './custom-metrics.ts'
import { dayEndInTz, dayKey, dayStartInTz, shiftDayKey } from './day-keys.ts'
import { measureGoalRound, measureGoalSessions } from './measure-goal-sessions.ts'
import { getEffectiveGoals, getEffectiveHrZones, getUserTimezone } from './settings.ts'
import { getTrend } from './trends.ts'

/**
 * Handles HR zone metrics specially (computed from heart_rate).
 * Uses deduplicated aggregates for cumulative metrics (steps, distance, etc.).
 */
const getMetricSum = async (
  user: string,
  metric: MetricType,
  start: Date,
  end: Date,
  tz: string,
): Promise<number> => {
  if (metric.startsWith('hr_zone_')) {
    const { zones } = await getEffectiveHrZones(user)
    const [row] = await getHrZoneSecs(user, start, end, zones)
    const zoneIndex = parseInt(metric.replace('hr_zone_', '').replace('_sec', ''), 10) as
      | 0
      | 1
      | 2
      | 3
      | 4
      | 5
    return row?.secs[zoneIndex] ?? 0
  }

  if (cumulativeMetrics.includes(metric)) {
    const values = await getDailyAggregateValues(user, metric, start, end, tz)
    if (values.size > 0) {
      let sum = 0
      for (const v of values.values()) sum += v
      return sum
    }

    // Fall back to raw data from ALL sources if no aggregates exist.
    // This may double-count but is better than showing 0.
    return getRawDailySum(user, metric, start, end)
  }

  const dailyData = await getDailyAggregates(user, [metric], start, end, tz)
  return dailyData.reduce((sum, day) => sum + day.sum, 0)
}

/**
 * The window ending `now` and its oldest day, as calendar days in `tz`: calendar units (days,
 * weeks, months) start at local midnight in `tz`, time units exactly the duration back.
 */
const goalWindow = (
  window: string,
  now: Date,
  tz: string,
): { oldestDayEnd: Date; oldestDayStart: Date; windowStart: Date } => {
  const { ms: windowMs, unit, value } = parseDuration(window)
  let windowStart: Date

  if (isCalendarBasedUnit(unit)) {
    const daysInWindow = unit === 'd' ? value : unit === 'w' ? value * 7 : value * 30
    windowStart = dayStartInTz(shiftDayKey(dayKey(now, tz), -(daysInWindow - 1)), tz)
  } else {
    windowStart = new Date(now.getTime() - windowMs)
  }

  const oldestKey = dayKey(windowStart, tz)
  return { oldestDayEnd: dayEndInTz(oldestKey, tz), oldestDayStart: dayStartInTz(oldestKey, tz), windowStart }
}

export const goalWindowStartDay = (window: string, now: Date, tz: string): string =>
  dayKey(goalWindow(window, now, tz).windowStart, tz)

const computeMetricGoalProgress = async (
  user: string,
  goal: { id: string; max?: number; metric: MetricType; min?: number; window: string },
  tz: string,
  now: Date,
): Promise<MetricGoalProgress> => {
  const { oldestDayEnd, oldestDayStart, windowStart } = goalWindow(goal.window, now, tz)

  const [current, losingTomorrow] = await Promise.all([
    getMetricSum(user, goal.metric, windowStart, now, tz),
    getMetricSum(user, goal.metric, oldestDayStart, oldestDayEnd, tz),
  ])

  return {
    current,
    goal_type: 'metric',
    id: goal.id,
    losing_tomorrow: losingTomorrow,
    max: goal.max,
    metric: goal.metric,
    min: goal.min,
    unit: metricUnits[goal.metric],
    window: goal.window,
  }
}

export interface DatedValue {
  time: Date
  value: number
}

/**
 * A measure goal's value over the window's session values, and what leaves with the oldest day:
 * for sum that day's total; for max, how far the best falls when every session holding it is on
 * that day (all of it when no later session has the measure).
 */
export const measureGoalValues = (
  values: DatedValue[],
  aggregation: MeasureGoal['aggregation'],
  oldestDayEnd: Date,
): { current: number; losing_tomorrow: number } => {
  const onOldestDay = (v: DatedValue) => v.time.getTime() <= oldestDayEnd.getTime()
  const oldest = values.filter(onOldestDay)
  const later = values.filter((v) => !onOldestDay(v))
  if (aggregation === 'sum') {
    const total = (list: DatedValue[]) => list.reduce((sum, v) => sum + v.value, 0)
    return { current: total(values), losing_tomorrow: total(oldest) }
  }
  if (values.length === 0) return { current: 0, losing_tomorrow: 0 }
  const current = Math.max(...values.map((v) => v.value))
  const laterBest = later.length > 0 ? Math.max(...later.map((v) => v.value)) : 0
  return { current, losing_tomorrow: laterBest < current ? current - laterBest : 0 }
}

const computeMeasureGoalProgress = async (
  user: string,
  goal: MeasureGoal,
  definitions: ActivityTypeDefinition[],
  tz: string,
  now: Date,
): Promise<MeasureGoalProgress> => {
  const { oldestDayEnd, windowStart } = goalWindow(goal.window, now, tz)
  const measured = await measureGoalSessions(user, goal, windowStart, now)
  const values = measured.flatMap(({ activity, measures }) => {
    const value = measures[goal.measure]
    return value === undefined ? [] : [{ time: activity.start_time, value }]
  })
  const round = measureGoalRound(goal)
  const totals = measureGoalValues(values, goal.aggregation, oldestDayEnd)
  const current = round(totals.current)
  const losing_tomorrow = round(totals.losing_tomorrow)

  return {
    activity_type: goal.activity_type,
    activity_type_name:
      definitions.find((d) => d.name === goal.activity_type)?.display_name ?? goal.activity_type,
    aggregation: goal.aggregation,
    current,
    filter_field: goal.filter_field,
    filter_value: goal.filter_value,
    goal_type: 'measure',
    id: goal.id,
    losing_tomorrow,
    max: goal.max,
    measure: goal.measure,
    min: goal.min,
    unit: activityMeasureUnits[goal.measure],
    window: goal.window,
  }
}

const trendPatternName = (
  { pattern, source_type }: TrendGoal,
  customMetrics: CustomMetricDefinition[],
  definitions: ActivityTypeDefinition[],
): string => {
  const named =
    source_type === 'metric'
      ? customMetrics.find((metric) => metric.name === pattern)?.description
      : definitions.find((definition) => definition.name === pattern)?.display_name
  return named || trendGoalTitle({ pattern, source_type })
}

/**
 * Compute progress for a trend goal (EMA value, or the decaying best of a measure).
 */
const computeTrendGoalProgress = async (
  user: string,
  goal: TrendGoal,
  customMetrics: CustomMetricDefinition[],
  definitions: ActivityTypeDefinition[],
  tz: string,
): Promise<TrendGoalProgress> => {
  const trend = await getTrend(user, {
    aggregation: goal.aggregation,
    custom_metrics: customMetrics,
    display_period: goal.display_period,
    filter_field: goal.filter_field,
    filter_value: goal.filter_value,
    half_life_days: goal.half_life_days,
    lookback_days: 90,
    measure: goal.measure,
    pattern: goal.pattern,
    source_type: goal.source_type,
    tz,
  })

  return {
    current: trend.current_value,
    display_period: goal.display_period,
    display_unit: trend.display_unit,
    filter_field: goal.filter_field,
    filter_value: goal.filter_value,
    goal_type: 'trend',
    id: goal.id,
    max: goal.max,
    measure: goal.measure,
    min: goal.min,
    pattern: goal.pattern,
    pattern_name: trendPatternName(goal, customMetrics, definitions),
    source_type: goal.source_type,
  }
}

export interface GoalsContext {
  goals: Goal[]
  now: Date
  tz: string
}

export const getGoalsContext = async (user: string, now: Date = new Date()): Promise<GoalsContext> => {
  const [goals, tz] = await Promise.all([getEffectiveGoals(user), getUserTimezone(user)])
  return { goals, now, tz }
}

export const goalsProgressIn = async (
  user: string,
  { goals, now, tz }: GoalsContext,
): Promise<GoalProgress[]> => {
  if (goals.length === 0) return []

  const [customMetrics, definitions] = await Promise.all([
    goals.some((goal) => goal.goal_type === 'trend') ? getCustomMetrics(user) : [],
    goals.some((goal) => goal.goal_type !== 'metric') ? getActivityTypeDefinitions(user) : [],
  ])

  return Promise.all(
    goals.map((goal) => {
      if (goal.goal_type === 'trend') {
        return computeTrendGoalProgress(user, goal, customMetrics, definitions, tz)
      }
      if (goal.goal_type === 'measure') return computeMeasureGoalProgress(user, goal, definitions, tz, now)
      return computeMetricGoalProgress(user, goal, tz, now)
    }),
  )
}

export const getGoalsProgress = async (user: string): Promise<GoalProgress[]> =>
  goalsProgressIn(user, await getGoalsContext(user))

/** The progress of a goal that is not saved: the ID and target only make it a goal, neither is part of the value. */
export const getGoalPreview = async (
  user: string,
  definition: GoalPreviewBody,
): Promise<Pick<GoalPreviewResponse, 'current' | 'title' | 'unit'>> => {
  const goal: Goal = { ...definition, id: '', min: 1 }
  const tz = await getUserTimezone(user)
  const [progress] = await goalsProgressIn(user, { goals: [goal], now: new Date(), tz })
  return {
    current: progress.current,
    title: toWidgetProgress(progress).title,
    unit: progress.goal_type === 'trend' ? progress.display_unit : progress.unit,
  }
}

const widgetStreakFields = (streak: GoalStreak | undefined) =>
  streak
    ? {
        streak_days: streak.days,
        ...(streak.needed_today !== undefined ? { streak_needed_today: streak.needed_today } : {}),
        streak_state: streak.state,
      }
    : {}

export const toWidgetProgress = (p: GoalProgress, streak?: GoalStreak): WidgetGoalProgress => {
  if (p.goal_type === 'trend') {
    return {
      current: p.current,
      id: p.id,
      losing_tomorrow: 0,
      max: p.max,
      min: p.min,
      title: trendGoalTitle(p),
      unit: p.display_unit,
      ...widgetStreakFields(streak),
    }
  }
  if (p.goal_type === 'measure') {
    return {
      current: p.current,
      id: p.id,
      losing_tomorrow: p.losing_tomorrow,
      max: p.max,
      min: p.min,
      title: measureGoalTitle(
        p.measure,
        measureFilterSubject(p.filter_field, p.filter_value),
        p.activity_type_name,
      ),
      unit: p.unit,
      ...widgetStreakFields(streak),
    }
  }
  return {
    current: p.current,
    id: p.id,
    losing_tomorrow: p.losing_tomorrow,
    max: p.max,
    min: p.min,
    title: getMetricDisplayName(p.metric),
    unit: p.unit,
    ...widgetStreakFields(streak),
  }
}
