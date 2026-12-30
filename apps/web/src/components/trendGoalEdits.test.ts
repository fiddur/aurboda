import type { TrendGoal } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  setTrendActivityType,
  setTrendAggregation,
  setTrendFilter,
  setTrendHalfLife,
  setTrendMeasure,
  setTrendMetric,
  setTrendPeriod,
  setTrendSource,
  trendAggregationOf,
} from './trendGoalEdits'
import { trendGoalExploreHref } from './trendGoalExplore'

const runs: TrendGoal = {
  aggregation: 'count',
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: 30,
  id: 'g1',
  min: 4,
  pattern: 'running',
  source_type: 'activity_type',
}
const { aggregation: _aggregation, ...withoutAggregation } = runs
const bench: TrendGoal = {
  ...withoutAggregation,
  filter_field: 'sets.exercise',
  filter_value: 'Bench Press',
  half_life_days: 240,
  measure: 'e1rm',
  pattern: 'strength_training',
}
const coffee: TrendGoal = { ...withoutAggregation, pattern: 'coffee', source_type: 'tag' }

describe('trendAggregationOf', () => {
  test.each([
    ['activity_type', undefined, 'count'],
    ['activity_type', 'mean', 'sum'],
    ['metric', undefined, 'mean'],
    ['metric', 'sum', 'sum'],
    ['tag', 'sum', 'count'],
    ['productivity_category', undefined, 'sum'],
  ] as const)('%s with %s is a %s', (source_type, aggregation, expected) => {
    expect(trendAggregationOf({ aggregation, source_type })).toBe(expected)
  })
})

describe('the source of a trend goal', () => {
  test('another source clears what is followed and takes its default aggregation', () => {
    expect(setTrendSource(runs, 'metric')).toEqual({
      ...runs,
      aggregation: 'mean',
      pattern: '',
      source_type: 'metric',
    })
    expect(setTrendSource(bench, 'metric')).toEqual({
      ...withoutAggregation,
      aggregation: 'mean',
      half_life_days: 15,
      pattern: '',
      source_type: 'metric',
    })
  })

  test('another activity type drops the measure and its filter, but keeps the rest', () => {
    expect(setTrendActivityType(runs, 'yoga')).toEqual({ ...runs, pattern: 'yoga' })
    expect(setTrendActivityType(bench, 'yoga')).toEqual({
      ...withoutAggregation,
      aggregation: 'count',
      half_life_days: 15,
      pattern: 'yoga',
    })
  })

  test('the same activity type changes nothing', () => {
    expect(setTrendActivityType(bench, 'strength_training')).toBe(bench)
  })

  test('another metric keeps the rest', () => {
    const weight: TrendGoal = { ...runs, aggregation: 'mean', pattern: 'weight', source_type: 'metric' }
    expect(setTrendMetric(weight, 'hrv')).toEqual({ ...weight, pattern: 'hrv' })
  })
})

describe('the measure of a trend goal', () => {
  test('replaces the aggregation and takes a longer half-life', () => {
    expect(setTrendMeasure(runs, 'volume')).toEqual({
      ...withoutAggregation,
      half_life_days: 120,
      measure: 'volume',
    })
  })

  test('another measure keeps the half-life and the exercise', () => {
    expect(setTrendMeasure(bench, 'max_weight')).toEqual({ ...bench, measure: 'max_weight' })
  })

  test('none goes back to a count', () => {
    expect(setTrendMeasure(bench, '')).toEqual({
      ...withoutAggregation,
      aggregation: 'count',
      half_life_days: 15,
      pattern: 'strength_training',
    })
  })

  test('is narrowed to an exercise, or to none', () => {
    const { filter_field: _field, filter_value: _value, ...all } = bench
    expect(setTrendFilter(bench, 'sets.exercise', '')).toEqual(all)
    expect(setTrendFilter(all, 'sets.exercise', 'Bench Press')).toEqual(bench)
  })
})

describe('a goal on a tag', () => {
  const counted: TrendGoal = { ...coffee, aggregation: 'count', source_type: 'activity_type' }

  test('becomes a counted activity type with the first change', () => {
    expect(setTrendActivityType(coffee, 'tea')).toEqual({ ...counted, pattern: 'tea' })
    expect(setTrendPeriod(coffee, 'weekly')).toEqual({ ...counted, display_period: 'weekly' })
    expect(setTrendHalfLife(coffee, 7)).toEqual({ ...counted, half_life_days: 7 })
    expect(setTrendAggregation(coffee, 'sum')).toEqual({ ...counted, aggregation: 'sum' })
  })
})

describe('trendGoalExploreHref', () => {
  const params = (goal: TrendGoal) =>
    Object.fromEntries(new URL(trendGoalExploreHref(goal), 'https://x').searchParams)

  test('opens the trend with its period, aggregation and half-life', () => {
    expect(trendGoalExploreHref(runs)).toMatch(/^\/chart\?/)
    expect(params({ ...runs, aggregation: 'sum' })).toEqual({
      aggregation: 'sum',
      chart_type: 'trend',
      display_period: 'monthly',
      half_life_days: '30',
      pattern: 'running',
      source_type: 'activity_type',
    })
  })

  test('opens the decaying best of a measure on its exercise', () => {
    expect(params(bench)).toEqual({
      chart_type: 'trend',
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      half_life_days: '240',
      measure: 'e1rm',
      pattern: 'strength_training',
      source_type: 'activity_type',
    })
  })

  test('opens a tag as an activity type, and leaves a category to the explorer', () => {
    expect(params(coffee)).toMatchObject({ pattern: 'coffee', source_type: 'activity_type' })
    expect(
      params({ ...withoutAggregation, pattern: 'Work > Dev', source_type: 'productivity_category' }),
    ).toMatchObject({ aggregation: 'sum', pattern: 'Work > Dev', source_type: 'productivity_category' })
  })
})
