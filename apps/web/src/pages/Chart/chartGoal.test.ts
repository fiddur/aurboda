import { cumulativeMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { goalFromHref } from '../../components/goalPrefill'
import { chartGoalHref, type ChartGoalState } from './chartGoal'

const state = (over: Partial<ChartGoalState>): ChartGoalState => ({
  aggregation: 'mean',
  bucket_size: '1d',
  chart_type: 'bar',
  display_period: 'monthly',
  filter_field: '',
  filter_value: '',
  half_life_days: 30,
  measure: '',
  pattern: 'weight',
  source_type: 'metric',
  ...over,
})

const goalOf = (over: Partial<ChartGoalState>) => {
  const href = chartGoalHref(state(over))
  return href ? goalFromHref(href, 'g') : undefined
}

describe('chartGoalHref for metric bars', () => {
  test.each([
    ['1m', '1d'],
    ['5m', '1d'],
    ['15m', '1d'],
    ['1h', '1d'],
    ['1d', '1d'],
    ['1w', '7d'],
    ['1M', '1M'],
  ] as const)('sums in %s buckets give a metric goal over %s', (bucket_size, window) => {
    expect(goalOf({ aggregation: 'sum', bucket_size, pattern: 'steps' })).toEqual({
      goal_type: 'metric',
      id: 'g',
      metric: 'steps',
      window,
    })
  })

  test.each(['mean', 'count', 'max', 'sum'] as const)(
    'heart rate zone bars are totals with the aggregation %s too',
    (aggregation) => {
      expect(goalOf({ aggregation, bucket_size: '1w', pattern: 'hr_zone_2_sec' })).toMatchObject({
        goal_type: 'metric',
        metric: 'hr_zone_2_sec',
        window: '7d',
      })
    },
  )

  test('the old name of zone 2', () => {
    expect(goalOf({ pattern: 'zone2_weekly' })).toMatchObject({ metric: 'hr_zone_2_sec' })
  })

  test.each(cumulativeMetrics)('%s averaged in daily buckets gives a metric goal over a day', (pattern) => {
    expect(goalOf({ pattern })).toMatchObject({ goal_type: 'metric', metric: pattern, window: '1d' })
    expect(goalOf({ bucket_size: '1h', pattern })).toMatchObject({ goal_type: 'metric', window: '1d' })
  })

  test('a cumulative metric averaged over longer buckets, or counted, gives a trend goal', () => {
    expect(goalOf({ bucket_size: '1w', pattern: 'steps' })).toMatchObject({
      aggregation: 'mean',
      display_period: 'weekly',
      goal_type: 'trend',
    })
    expect(goalOf({ aggregation: 'count', pattern: 'steps' })).toMatchObject({
      aggregation: 'count',
      display_period: 'daily',
      goal_type: 'trend',
    })
  })

  test('averages give a trend goal with the default half-life, by the bucket', () => {
    expect(goalOf({ bucket_size: '1M' })).toEqual({
      aggregation: 'mean',
      display_period: 'monthly',
      goal_type: 'trend',
      half_life_days: 15,
      id: 'g',
      pattern: 'weight',
      source_type: 'metric',
    })
    expect(goalOf({ bucket_size: '1h' })).toMatchObject({ display_period: 'daily' })
  })

  test('a custom metric gives a trend goal, summed or not', () => {
    expect(goalOf({ aggregation: 'sum', pattern: 'pushups' })).toMatchObject({
      aggregation: 'sum',
      goal_type: 'trend',
      pattern: 'pushups',
    })
  })
})

describe('chartGoalHref for the other charts', () => {
  const squats = {
    filter_field: 'sets.exercise',
    filter_value: 'Squat',
    measure: 'e1rm',
    pattern: 'strength_training',
    source_type: 'activity_type',
  } as const

  test('a trend gives a goal on that trend', () => {
    expect(
      goalOf({
        aggregation: 'count',
        chart_type: 'trend',
        display_period: 'weekly',
        pattern: 'coffee',
        source_type: 'activity_type',
      }),
    ).toMatchObject({
      aggregation: 'count',
      display_period: 'weekly',
      goal_type: 'trend',
      half_life_days: 30,
      pattern: 'coffee',
    })
    expect(goalOf({ ...squats, chart_type: 'trend' })).toMatchObject({
      filter_value: 'Squat',
      goal_type: 'trend',
      measure: 'e1rm',
    })
  })

  test('the bars of a measure give a goal on the measure', () => {
    expect(goalOf(squats)).toMatchObject({
      activity_type: 'strength_training',
      filter_value: 'Squat',
      goal_type: 'measure',
      measure: 'e1rm',
    })
  })

  test('a muscle group has a goal on its bars but not on its trend', () => {
    const chest = {
      ...squats,
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      measure: 'set_count',
    } as const
    expect(goalOf(chest)).toMatchObject({ filter_value: 'chest', goal_type: 'measure' })
    expect(chartGoalHref(state({ ...chest, chart_type: 'trend' }))).toBeUndefined()
  })

  test('none for an activity type without a measure, a journal chart, a scatter plot or no source', () => {
    expect(chartGoalHref(state({ pattern: 'coffee', source_type: 'activity_type' }))).toBeUndefined()
    expect(chartGoalHref(state({ pattern: 'x', source_type: 'journal' }))).toBeUndefined()
    expect(chartGoalHref(state({ chart_type: 'scatter' }))).toBeUndefined()
    expect(chartGoalHref(state({ pattern: '' }))).toBeUndefined()
  })
})
