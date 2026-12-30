import type {
  ActivityTypeDefinition,
  CustomMetricDefinition,
  GoalProgress,
  MetricGoalProgress,
  MetricType,
} from '@aurboda/api-spec'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { MergedActivity } from '../db/types.ts'

import * as db from '../db/index.ts'
import * as customMetrics from './custom-metrics.ts'
import { getGoalPreview, getGoalsProgress, measureGoalValues, toWidgetProgress } from './goals.ts'
import * as measureSeries from './queries/activity-measure-series.ts'
import * as settings from './settings.ts'
import * as trends from './trends.ts'

vi.mock('../db', () => ({
  getActivityTypeDefinitions: vi.fn(async () => []),
  getDailyAggregates: vi.fn(),
  getDailyAggregateValues: vi.fn(),
  getGoals: vi.fn(),
  getHrZoneSecs: vi.fn(),
  getRawDailySum: vi.fn(),
}))

vi.mock('./settings', () => ({
  getEffectiveGoals: vi.fn(),
  getEffectiveHrZones: vi.fn(),
  getUserTimezone: vi.fn(async () => 'UTC'),
}))

vi.mock('./queries/activity-measure-series', async (importOriginal) => ({
  ...(await importOriginal<typeof measureSeries>()),
  queryMeasuredActivities: vi.fn(),
  queryMuscleGroupMeasuredActivities: vi.fn(),
}))

vi.mock('./trends', () => ({
  getTrend: vi.fn(),
}))

vi.mock('./custom-metrics', () => ({
  getCustomMetrics: vi.fn(async () => [{ aggregation: 'sum', name: 'ibuprofen_mg', unit: 'mg' }]),
}))

/** Stands in for the DB: the per-day values of `perDay` whose UTC day falls in `[start's day, end's day]`. */
const fakeDailyValues =
  (perDay: Record<string, number>) =>
  async (_user: string, _metric: string, start: Date, end: Date): Promise<Map<string, number>> => {
    const from = start.toISOString().slice(0, 10)
    const to = end.toISOString().slice(0, 10)
    return new Map(Object.entries(perDay).filter(([day]) => day >= from && day <= to))
  }

const widgetProgress = async (user: string) => (await getGoalsProgress(user)).map((p) => toWidgetProgress(p))

describe('getGoalsProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-02T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('returns empty array when no goals', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([])

    const result = await getGoalsProgress('testuser')

    expect(result).toEqual([])
  })

  test('uses getDailyAggregateValues for cumulative metrics like steps', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 10000, window: '1d' },
    ])

    // For a 1d window with day-based duration, we only include today (1 calendar day);
    // losingTomorrow queries today separately (same day for 1d window)
    vi.mocked(db.getDailyAggregateValues).mockImplementation(
      fakeDailyValues({ '2026-02-01': 9999, '2026-02-02': 4672 }),
    )

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].current).toBe(4672) // only today
    expect((result[0] as { losing_tomorrow: number }).losing_tomorrow).toBe(4672)
    expect((result[0] as { metric: string }).metric).toBe('steps')

    // One range query per sum, not one per day, and not getDailyAggregates
    expect(db.getDailyAggregateValues).toHaveBeenCalledTimes(2)
    expect(db.getDailyAggregates).not.toHaveBeenCalled()
  })

  test('falls back to getRawDailySum when no aggregate value exists for cumulative metric', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 10000, window: '1d' },
    ])

    // No aggregate value exists
    vi.mocked(db.getDailyAggregateValues).mockResolvedValue(new Map())
    // getRawDailySum queries ALL sources as fallback
    vi.mocked(db.getRawDailySum)
      .mockResolvedValueOnce(4672) // current window
      .mockResolvedValueOnce(4672) // losingTomorrow window

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].current).toBe(4672)
    // Should use getRawDailySum as fallback, not getDailyAggregates
    expect(db.getRawDailySum).toHaveBeenCalled()
    expect(db.getDailyAggregates).not.toHaveBeenCalled()
  })

  test('sums aggregate values across multiple days for 7d window', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 70000, window: '7d' },
    ])

    // For a 7d window with day-based duration, we include exactly 7 calendar days
    // (today + 6 previous days)
    // At 2026-02-02T12:00:00Z, this is Jan 27 through Feb 2; Jan 26 is outside the window
    // and Jan 29 has no value
    vi.mocked(db.getDailyAggregateValues).mockImplementation(
      fakeDailyValues({
        '2026-01-26': 99999,
        '2026-01-27': 10000,
        '2026-01-28': 12000,
        '2026-01-30': 20000,
        '2026-01-31': 13000,
        '2026-02-01': 8000,
        '2026-02-02': 5000,
      }),
    )

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    // Sum of the days present in the window = 68000
    expect(result[0].current).toBe(68000)
    expect((result[0] as { losing_tomorrow: number }).losing_tomorrow).toBe(10000)
  })

  test('uses rolling time for hour-based windows (24h spans 2 calendar days at noon)', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 10000, window: '24h' },
    ])

    // For a 24h window at noon, we use rolling hours (not calendar days)
    // At 2026-02-02T12:00:00Z, this is yesterday 12:00 through now
    // This spans 2 calendar days: Feb 1 (partial) and Feb 2 (partial)
    vi.mocked(db.getDailyAggregateValues).mockImplementation(
      fakeDailyValues({ '2026-01-31': 99999, '2026-02-01': 5000, '2026-02-02': 4672 }),
    )

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    // 24h rolling window spans 2 days
    expect(result[0].current).toBe(9672) // 5000 + 4672
    expect((result[0] as { losing_tomorrow: number }).losing_tomorrow).toBe(5000)
  })

  test('uses getHrZoneSecs for HR zone metrics', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'hr_zone_2_sec', min: 9000, window: '7d' },
    ])
    vi.mocked(settings.getEffectiveHrZones).mockResolvedValue({
      source: 'default',
      zones: { 1: 90, 2: 108, 3: 126, 4: 144, 5: 162 },
    })
    vi.mocked(db.getHrZoneSecs)
      .mockResolvedValueOnce([
        { bucket_start: null, sample_count: 10, secs: { 0: 0, 1: 0, 2: 9000, 3: 0, 4: 0, 5: 0 } },
      ])
      .mockResolvedValueOnce([])

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].current).toBe(9000)
    // No samples on the oldest day → no row → 0
    expect((result[0] as { losing_tomorrow: number }).losing_tomorrow).toBe(0)
    expect(db.getHrZoneSecs).toHaveBeenCalledWith('testuser', expect.any(Date), expect.any(Date), {
      1: 90,
      2: 108,
      3: 126,
      4: 144,
      5: 162,
    })
  })

  test('returns goals in configured order', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        aggregation: 'count',
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 30,
        id: 'slow-trend',
        pattern: 'x',
        source_type: 'activity_type',
      },
      { goal_type: 'metric', id: 'fast-metric', metric: 'steps', min: 1, window: '1d' },
    ])
    vi.mocked(trends.getTrend).mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                aggregation: 'count',
                current_value: 1,
                display_period: 'monthly',
                display_unit: 'per month',
                half_life_days: 30,
                history: [],
                lookback_days: 90,
                pattern: 'x',
                source_type: 'activity_type',
              }),
            50,
          ),
        ),
    )
    vi.mocked(db.getDailyAggregateValues).mockImplementation(fakeDailyValues({ '2026-02-02': 1 }))

    const pending = getGoalsProgress('testuser')
    await vi.advanceTimersByTimeAsync(50)
    const result = await pending

    expect(result.map((g) => g.id)).toEqual(['slow-trend', 'fast-metric'])
  })

  test('computes trend goal progress using getTrend', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        aggregation: 'count',
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 30,
        id: 'goal-trend-1',
        max: 0.7,
        pattern: 'alcohol',
        source_type: 'activity_type',
      },
    ])

    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'count',
      current_value: 0.85,
      display_period: 'monthly',
      display_unit: 'per month',
      half_life_days: 30,
      history: [],
      lookback_days: 90,
      pattern: 'alcohol',
      source_type: 'activity_type',
    })

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].goal_type).toBe('trend')
    expect(result[0].current).toBe(0.85)
    expect(result[0].max).toBe(0.7)
    expect((result[0] as { pattern: string }).pattern).toBe('alcohol')
    expect((result[0] as { display_unit: string }).display_unit).toBe('per month')

    expect(trends.getTrend).toHaveBeenCalledWith('testuser', {
      aggregation: 'count',
      custom_metrics: [{ aggregation: 'sum', name: 'ibuprofen_mg', unit: 'mg' }],
      display_period: 'monthly',
      half_life_days: 30,
      lookback_days: 90,
      pattern: 'alcohol',
      source_type: 'activity_type',
      tz: 'UTC',
    })

    // Should not touch the db directly for trend goals
    expect(db.getDailyAggregateValues).not.toHaveBeenCalled()
    expect(db.getDailyAggregates).not.toHaveBeenCalled()
  })

  test('a trend goal without aggregation lets getTrend pick the per-source default, fetching custom metrics once', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        display_period: 'daily',
        goal_type: 'trend',
        half_life_days: 15,
        id: 'goal-trend-metric',
        max: 400,
        pattern: 'ibuprofen_mg',
        source_type: 'metric',
      },
      {
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 15,
        id: 'goal-trend-activity',
        max: 10,
        pattern: 'coffee',
        source_type: 'activity_type',
      },
    ])
    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'sum',
      current_value: 120,
      display_period: 'daily',
      display_unit: 'mg per day',
      half_life_days: 15,
      history: [],
      lookback_days: 90,
      pattern: 'ibuprofen_mg',
      source_type: 'metric',
    })

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(2)
    expect(trends.getTrend).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        aggregation: undefined,
        custom_metrics: [{ aggregation: 'sum', name: 'ibuprofen_mg', unit: 'mg' }],
        pattern: 'ibuprofen_mg',
        source_type: 'metric',
        tz: 'UTC',
      }),
    )
    expect(customMetrics.getCustomMetrics).toHaveBeenCalledTimes(1)
  })

  test('uses getDailyAggregates for non-cumulative metrics', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'weight', min: 70, window: '1d' },
    ])
    vi.mocked(db.getDailyAggregates).mockResolvedValue([
      { avg: 72.5, date: '2026-02-02', metric: 'weight', sum: 72.5 },
    ])

    const result = await getGoalsProgress('testuser')

    expect(result).toHaveLength(1)
    // Non-cumulative metrics still use getDailyAggregates
    expect(db.getDailyAggregates).toHaveBeenCalled()
    expect(db.getDailyAggregateValues).not.toHaveBeenCalled()
  })

  describe("in the user's device timezone", () => {
    beforeEach(() => {
      vi.mocked(settings.getUserTimezone).mockResolvedValue('Pacific/Auckland')
    })

    afterEach(() => {
      vi.mocked(settings.getUserTimezone).mockResolvedValue('UTC')
    })

    test('a 1d window and its losing-tomorrow day start at local midnight', async () => {
      vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
        { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 10000, window: '1d' },
      ])
      vi.mocked(db.getDailyAggregateValues).mockResolvedValue(new Map([['2026-02-03', 1200]]))

      const result = await getGoalsProgress('testuser')

      expect(result[0].current).toBe(1200)
      const localMidnight = new Date('2026-02-02T11:00:00Z')
      expect(db.getDailyAggregateValues).toHaveBeenCalledWith(
        'testuser',
        'steps',
        localMidnight,
        new Date('2026-02-02T12:00:00Z'),
        'Pacific/Auckland',
      )
      expect(db.getDailyAggregateValues).toHaveBeenCalledWith(
        'testuser',
        'steps',
        localMidnight,
        new Date('2026-02-03T10:59:59.999Z'),
        'Pacific/Auckland',
      )
    })

    test('a 7d window starts at local midnight six days back', async () => {
      vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
        { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 70000, window: '7d' },
      ])
      vi.mocked(db.getDailyAggregateValues).mockResolvedValue(new Map([['2026-01-28', 1000]]))

      await getGoalsProgress('testuser')

      const windowStart = new Date('2026-01-27T11:00:00Z')
      expect(db.getDailyAggregateValues).toHaveBeenCalledWith(
        'testuser',
        'steps',
        windowStart,
        new Date('2026-02-02T12:00:00Z'),
        'Pacific/Auckland',
      )
      expect(db.getDailyAggregateValues).toHaveBeenCalledWith(
        'testuser',
        'steps',
        windowStart,
        new Date('2026-01-28T10:59:59.999Z'),
        'Pacific/Auckland',
      )
    })
  })
})

describe('toWidgetProgress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-02T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('returns flat widget format for metric goals', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      { goal_type: 'metric', id: 'goal-1', metric: 'steps', min: 70000, window: '7d' },
    ])
    vi.mocked(db.getDailyAggregateValues).mockImplementation(
      fakeDailyValues({
        '2026-01-27': 10000,
        '2026-01-28': 10000,
        '2026-01-29': 10000,
        '2026-01-30': 10000,
        '2026-01-31': 10000,
        '2026-02-01': 10000,
        '2026-02-02': 10000,
      }),
    )

    const result = await widgetProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Steps')
    expect(result[0].unit).toBe('count')
    expect(result[0].min).toBe(70000)
    expect(result[0].losing_tomorrow).toBeGreaterThanOrEqual(0)
  })

  test('returns flat widget format for trend goals', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        aggregation: 'count' as const,
        display_period: 'monthly' as const,
        goal_type: 'trend' as const,
        half_life_days: 30,
        id: 'goal-trend-1',
        max: 0.7,
        pattern: 'alcohol',
        source_type: 'activity_type' as const,
      },
    ])
    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'count',
      current_value: 0.5,
      display_period: 'monthly',
      display_unit: 'per month',
      half_life_days: 30,
      history: [],
      lookback_days: 90,
      pattern: 'alcohol',
      source_type: 'activity_type',
    })

    const result = await widgetProgress('testuser')

    expect(result).toHaveLength(1)
    expect(result[0].title).toBe('Alcohol')
    expect(result[0].current).toBe(0.5)
    expect(result[0].max).toBe(0.7)
    expect(result[0].unit).toBe('per month')
    expect(result[0].losing_tomorrow).toBe(0)
  })

  test('a trend goal on a measure scores the decaying best and is titled by the exercise and measure', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        display_period: 'monthly' as const,
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        goal_type: 'trend' as const,
        half_life_days: 120,
        id: 'goal-trend-squat',
        measure: 'e1rm' as const,
        min: 100,
        pattern: 'strength_training',
        source_type: 'activity_type' as const,
      },
    ])
    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'max',
      current_value: 104.2,
      display_period: 'monthly',
      display_unit: 'kg',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      half_life_days: 120,
      history: [],
      lookback_days: 90,
      measure: 'e1rm',
      pattern: 'strength_training',
      source_type: 'activity_type',
    })

    const [progress] = await getGoalsProgress('testuser')
    const [widget] = await widgetProgress('testuser')

    expect(trends.getTrend).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        half_life_days: 120,
        measure: 'e1rm',
        pattern: 'strength_training',
        source_type: 'activity_type',
      }),
    )
    expect(progress).toMatchObject({
      current: 104.2,
      display_unit: 'kg',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      measure: 'e1rm',
    })
    expect(widget).toMatchObject({ current: 104.2, title: 'Squat · Best e1RM', unit: 'kg' })
  })

  const zoneProgress: MetricGoalProgress = {
    current: 4500,
    goal_type: 'metric',
    id: 'a0000003-0000-4000-8000-000000000003',
    losing_tomorrow: 540,
    metric: 'hr_zone_2_sec',
    min: 6480,
    unit: 'sec',
    window: '1w',
  }

  test('a metric goal is titled by the metric’s display label', () => {
    expect(toWidgetProgress(zoneProgress).title).toBe('Zone 2')
  })

  test('a metric without a display label keeps its raw name', () => {
    expect(toWidgetProgress({ ...zoneProgress, metric: 'ibuprofen_mg' as MetricType }).title).toBe(
      'ibuprofen_mg',
    )
  })

  test('no streak: no streak fields', () => {
    expect(toWidgetProgress(zoneProgress)).toEqual({
      current: 4500,
      id: zoneProgress.id,
      losing_tomorrow: 540,
      max: undefined,
      min: 6480,
      title: 'Zone 2',
      unit: 'sec',
    })
  })

  test('an open streak carries its days, state and what today needs', () => {
    expect(toWidgetProgress(zoneProgress, { days: 11, needed_today: 1980, state: 'open' })).toMatchObject({
      streak_days: 11,
      streak_needed_today: 1980,
      streak_state: 'open',
    })
  })

  test('a locked streak carries no needed_today', () => {
    const widget = toWidgetProgress(zoneProgress, { days: 11, needed_tomorrow: 0, state: 'locked' })
    expect(widget).toMatchObject({ streak_days: 11, streak_state: 'locked' })
    expect(widget).not.toHaveProperty('streak_needed_today')
  })

  test('measure and trend titles are in words and unchanged by a streak', () => {
    const trend: GoalProgress = {
      current: 0.5,
      display_period: 'monthly',
      display_unit: 'per month',
      goal_type: 'trend',
      id: 'a0000004-0000-4000-8000-000000000004',
      max: 0.7,
      pattern: 'alcohol',
      pattern_name: 'Alcohol',
      source_type: 'activity_type',
    }
    expect(toWidgetProgress(trend, { days: 3, state: 'on_target' })).toMatchObject({
      streak_days: 3,
      streak_state: 'on_target',
      title: 'Alcohol',
    })
    const measure: GoalProgress = {
      activity_type: 'strength_training',
      activity_type_name: 'Strength Training',
      aggregation: 'sum',
      current: 11000,
      goal_type: 'measure',
      id: 'a0000005-0000-4000-8000-000000000005',
      losing_tomorrow: 5000,
      measure: 'volume',
      min: 20000,
      unit: 'kg',
      window: '1w',
    }
    expect(toWidgetProgress(measure, { days: 5, needed_today: 9000, state: 'open' })).toMatchObject({
      streak_days: 5,
      streak_needed_today: 9000,
      title: 'Strength Training · Volume',
    })
  })
})

const measured = (startIso: string, measures: Record<string, number>): measureSeries.MeasuredActivity => ({
  activity: {
    activity_type: 'strength_training',
    id: startIso,
    source: 'gravl',
    start_time: new Date(startIso),
  } as MergedActivity,
  id: startIso,
  measures,
})

describe('measureGoalValues', () => {
  const oldestDayEnd = new Date('2026-01-04T23:59:59.999Z')
  const v = (iso: string, value: number) => ({ time: new Date(iso), value })

  test('sum: the total, losing the oldest day’s total', () => {
    expect(
      measureGoalValues(
        [v('2026-01-04T10:00:00Z', 100), v('2026-01-04T18:00:00Z', 50), v('2026-01-20T10:00:00Z', 30)],
        'sum',
        oldestDayEnd,
      ),
    ).toEqual({ current: 180, losing_tomorrow: 150 })
  })

  test('max: losing how far the best falls when only the oldest day holds it', () => {
    expect(
      measureGoalValues([v('2026-01-04T10:00:00Z', 100), v('2026-01-20T10:00:00Z', 95)], 'max', oldestDayEnd),
    ).toEqual({ current: 100, losing_tomorrow: 5 })
    expect(measureGoalValues([v('2026-01-04T10:00:00Z', 100)], 'max', oldestDayEnd)).toEqual({
      current: 100,
      losing_tomorrow: 100,
    })
  })

  test('max: nothing lost when a later session holds the best too', () => {
    expect(
      measureGoalValues(
        [v('2026-01-04T10:00:00Z', 100), v('2026-01-10T10:00:00Z', 100), v('2026-01-20T10:00:00Z', 90)],
        'max',
        oldestDayEnd,
      ),
    ).toEqual({ current: 100, losing_tomorrow: 0 })
    expect(
      measureGoalValues([v('2026-01-04T10:00:00Z', 80), v('2026-01-20T10:00:00Z', 90)], 'max', oldestDayEnd),
    ).toEqual({ current: 90, losing_tomorrow: 0 })
  })

  test('no values: zero', () => {
    expect(measureGoalValues([], 'max', oldestDayEnd)).toEqual({ current: 0, losing_tomorrow: 0 })
    expect(measureGoalValues([], 'sum', oldestDayEnd)).toEqual({ current: 0, losing_tomorrow: 0 })
  })
})

describe('measure goal progress', () => {
  const benchGoal = {
    activity_type: 'strength_training',
    aggregation: 'max' as const,
    filter_field: 'sets.exercise',
    filter_value: 'Bench Press',
    goal_type: 'measure' as const,
    id: 'goal-measure-1',
    measure: 'e1rm' as const,
    min: 100,
    window: '30d',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-02T12:00:00Z'))
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValue([
      { display_name: 'Strength Training', name: 'strength_training' } as never,
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('the best e1RM in a 30-day window, over the goal’s exercise', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([benchGoal])
    vi.mocked(measureSeries.queryMeasuredActivities).mockResolvedValue([
      measured('2026-01-04T17:00:00Z', { e1rm: 98 }),
      measured('2026-01-20T17:00:00Z', { e1rm: 95 }),
      measured('2026-01-25T17:00:00Z', { set_count: 3 }),
    ])

    const [progress] = await getGoalsProgress('testuser')

    expect(progress).toEqual({
      activity_type: 'strength_training',
      activity_type_name: 'Strength Training',
      aggregation: 'max',
      current: 98,
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      goal_type: 'measure',
      id: 'goal-measure-1',
      losing_tomorrow: 3,
      max: undefined,
      measure: 'e1rm',
      min: 100,
      unit: 'kg',
      window: '30d',
    })
    expect(measureSeries.queryMeasuredActivities).toHaveBeenCalledWith(
      'testuser',
      'strength_training',
      new Date('2026-01-04T00:00:00Z'),
      new Date('2026-02-02T12:00:00Z'),
      { field: 'sets.exercise', value: 'Bench Press' },
    )
  })

  test('a sum goal without a filter totals the window; the widget names the type', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([
      {
        activity_type: 'strength_training',
        aggregation: 'sum',
        goal_type: 'measure',
        id: 'goal-measure-2',
        measure: 'volume',
        min: 20000,
        window: '1w',
      },
    ])
    vi.mocked(measureSeries.queryMeasuredActivities).mockResolvedValue([
      measured('2026-01-27T17:00:00Z', { volume: 5000 }),
      measured('2026-02-01T17:00:00Z', { volume: 6000 }),
    ])

    const [widget] = await widgetProgress('testuser')

    expect(widget).toEqual({
      current: 11000,
      id: 'goal-measure-2',
      losing_tomorrow: 5000,
      max: undefined,
      min: 20000,
      title: 'Strength Training · Volume',
      unit: 'kg',
    })
    expect(vi.mocked(measureSeries.queryMeasuredActivities).mock.calls[0]?.[4]).toBeUndefined()
  })

  test('the widget title names the exercise and the measure', async () => {
    vi.mocked(settings.getEffectiveGoals).mockResolvedValue([benchGoal])
    vi.mocked(measureSeries.queryMeasuredActivities).mockResolvedValue([])

    const [widget] = await widgetProgress('testuser')

    expect(widget).toMatchObject({
      current: 0,
      losing_tomorrow: 0,
      title: 'Bench Press · Best e1RM',
      unit: 'kg',
    })
  })

  describe('on a muscle group', () => {
    const chestGoal = {
      activity_type: 'strength_training',
      aggregation: 'sum' as const,
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      goal_type: 'measure' as const,
      id: 'goal-measure-chest',
      measure: 'set_count' as const,
      min: 10,
      window: '7d',
    }

    test('sums the weighted sets of the window, rounded as the charts round them', async () => {
      vi.mocked(settings.getEffectiveGoals).mockResolvedValue([chestGoal])
      vi.mocked(measureSeries.queryMuscleGroupMeasuredActivities).mockResolvedValue([
        measured('2026-01-27T09:00:00Z', { set_count: 0.1 }),
        measured('2026-01-27T17:00:00Z', { set_count: 0.2 }),
        measured('2026-01-30T17:00:00Z', { set_count: 0.3 }),
        measured('2026-02-01T17:00:00Z', { set_count: 0.3 }),
        measured('2026-02-02T09:00:00Z', { set_count: 0.3 }),
      ])

      const [progress] = await getGoalsProgress('testuser')

      expect(progress).toEqual({
        activity_type: 'strength_training',
        activity_type_name: 'Strength Training',
        aggregation: 'sum',
        current: 1.2,
        filter_field: 'sets.exercise.muscle_group',
        filter_value: 'chest',
        goal_type: 'measure',
        id: 'goal-measure-chest',
        losing_tomorrow: 0.3,
        max: undefined,
        measure: 'set_count',
        min: 10,
        unit: '',
        window: '7d',
      })
      expect(measureSeries.queryMuscleGroupMeasuredActivities).toHaveBeenCalledWith(
        'testuser',
        'strength_training',
        new Date('2026-01-27T00:00:00Z'),
        new Date('2026-02-02T12:00:00Z'),
        { group: 'chest', path: 'sets.exercise' },
      )
      expect(measureSeries.queryMeasuredActivities).not.toHaveBeenCalled()
    })

    test('three sets at a weight of 0.3 make 0.9', async () => {
      vi.mocked(settings.getEffectiveGoals).mockResolvedValue([chestGoal])
      vi.mocked(measureSeries.queryMuscleGroupMeasuredActivities).mockResolvedValue([
        measured('2026-01-30T17:00:00Z', { set_count: 0.3 }),
        measured('2026-01-31T17:00:00Z', { set_count: 0.3 }),
        measured('2026-02-01T17:00:00Z', { set_count: 0.3 }),
      ])

      const [progress] = await getGoalsProgress('testuser')

      expect(progress?.current).toBe(0.9)
    })

    test("the widget title names the muscle group's display name and the measure", async () => {
      vi.mocked(settings.getEffectiveGoals).mockResolvedValue([chestGoal])
      vi.mocked(measureSeries.queryMuscleGroupMeasuredActivities).mockResolvedValue([])

      const [widget] = await widgetProgress('testuser')

      expect(widget).toMatchObject({ current: 0, title: 'Chest · Sets' })
    })
  })
})

describe('getGoalPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-02T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test("a metric: the window's total in the storage unit, whatever goals are saved", async () => {
    vi.mocked(db.getDailyAggregateValues).mockImplementation(
      fakeDailyValues({ '2026-01-20': 9000, '2026-02-01': 1000, '2026-02-02': 4672 }),
    )

    expect(await getGoalPreview('testuser', { goal_type: 'metric', metric: 'steps', window: '7d' })).toEqual({
      current: 5672,
      title: 'Steps',
      unit: 'count',
    })
    expect(settings.getEffectiveGoals).not.toHaveBeenCalled()
  })

  test("a measure: the window's best in the measure's unit", async () => {
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValue([])
    vi.mocked(measureSeries.queryMeasuredActivities).mockResolvedValue([
      measured('2026-01-20T17:00:00Z', { e1rm: 95 }),
      measured('2026-01-25T17:00:00Z', { e1rm: 98 }),
    ])

    expect(
      await getGoalPreview('testuser', {
        activity_type: 'strength_training',
        aggregation: 'max',
        goal_type: 'measure',
        measure: 'e1rm',
        window: '30d',
      }),
    ).toEqual({ current: 98, title: 'strength_training · Best e1RM', unit: 'kg' })
  })

  test('a trend: its value in the display unit', async () => {
    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'count',
      current_value: 3.2,
      display_period: 'monthly',
      display_unit: 'per month',
      half_life_days: 15,
      history: [],
      lookback_days: 90,
      pattern: 'running',
      source_type: 'activity_type',
    })

    expect(
      await getGoalPreview('testuser', {
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 15,
        pattern: 'running',
        source_type: 'activity_type',
      }),
    ).toEqual({ current: 3.2, title: 'Running', unit: 'per month' })
  })

  test('a trend is named as its activity type or its own metric is', async () => {
    vi.mocked(trends.getTrend).mockResolvedValue({
      aggregation: 'count',
      current_value: 3.2,
      display_period: 'monthly',
      display_unit: 'per month',
      half_life_days: 15,
      history: [],
      lookback_days: 90,
      pattern: 'running',
      source_type: 'activity_type',
    })
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValueOnce([
      { display_name: 'Morning runs', name: 'running' } as ActivityTypeDefinition,
    ])
    const trend = { display_period: 'monthly', goal_type: 'trend', half_life_days: 15 } as const

    const type = { ...trend, pattern: 'running', source_type: 'activity_type' } as const
    expect((await getGoalPreview('testuser', type)).title).toBe('Morning runs')

    vi.mocked(customMetrics.getCustomMetrics).mockResolvedValueOnce([
      {
        aggregation: 'sum',
        description: 'Coffee cups',
        name: 'coffee',
        unit: 'count',
      } as CustomMetricDefinition,
    ])
    const metric = { ...trend, pattern: 'coffee', source_type: 'metric' } as const
    expect((await getGoalPreview('testuser', metric)).title).toBe('Coffee cups')
    expect((await getGoalPreview('testuser', metric)).title).toBe('coffee')
  })
})
