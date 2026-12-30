import type {
  GoalProgress,
  MeasureGoalProgress,
  MetricGoalProgress,
  TrendGoalProgress,
} from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { moreText, streakLine, streakSummaryText } from './goalStreak'

const ID = 'a0000001-0000-4000-8000-000000000001'

const metric = (over: Partial<MetricGoalProgress> = {}): MetricGoalProgress => ({
  current: 7020,
  goal_type: 'metric',
  id: ID,
  losing_tomorrow: 0,
  metric: 'hr_zone_2_sec',
  min: 9000,
  unit: 'sec',
  window: '7d',
  ...over,
})

const measure = (over: Partial<MeasureGoalProgress> = {}): MeasureGoalProgress => ({
  activity_type: 'strength_training',
  activity_type_name: 'Strength training',
  aggregation: 'max',
  current: 90,
  goal_type: 'measure',
  id: ID,
  losing_tomorrow: 0,
  measure: 'e1rm',
  min: 100,
  unit: 'kg',
  window: '30d',
  ...over,
})

const trend: TrendGoalProgress = {
  current: 3,
  display_period: 'monthly',
  display_unit: 'per month',
  goal_type: 'trend',
  id: ID,
  min: 4,
  pattern: 'running',
  pattern_name: 'Running',
  source_type: 'activity_type',
}

describe('moreText', () => {
  test('seconds: minutes rounded up', () => {
    expect(moreText(metric(), 1980)).toBe('33 more minutes')
    expect(moreText(metric(), 1921)).toBe('33 more minutes')
    expect(moreText(metric(), 30)).toBe('1 more minute')
  })

  test('seconds: from an hour, hours and minutes', () => {
    expect(moreText(metric(), 3600)).toBe('1h 0m more')
    expect(moreText(metric(), 3870)).toBe('1h 5m more')
  })

  test('steps: a count rounded up, named', () => {
    expect(moreText(metric({ metric: 'steps', unit: 'count' }), 4141.2)).toBe(
      `${(4142).toLocaleString()} more steps`,
    )
  })

  test('another count metric: no name', () => {
    expect(moreText(metric({ metric: 'floors_climbed', unit: 'count' }), 2.5)).toBe('3 more')
  })

  test('metres: kilometres rounded up to one decimal', () => {
    expect(moreText(metric({ metric: 'distance', unit: 'm' }), 2210)).toBe('2.3 km more')
    expect(moreText(metric({ metric: 'distance', unit: 'm' }), 2300)).toBe('2.3 km more')
  })

  test('other units: rounded up, with the unit', () => {
    expect(moreText(metric({ metric: 'calories_active', unit: 'kcal' }), 99.1)).toBe('100 kcal more')
  })

  test('measure sum goal: formatted measure', () => {
    expect(moreText(measure({ aggregation: 'sum', measure: 'set_count', unit: '' }), 2.2)).toBe('3 more')
  })
})

describe('streakLine', () => {
  test('open with what today needs', () => {
    expect(streakLine(metric(), { days: 11, needed_today: 1980, state: 'open' })).toEqual({
      lead: '33 more minutes today for an 11-day streak',
      tone: 'open',
    })
  })

  test('open, measure max goal: reach the target', () => {
    expect(streakLine(measure(), { days: 31, state: 'open' })).toEqual({
      lead: 'Reach 100 kg today for a 31-day streak',
      tone: 'open',
    })
  })

  test('open, trend goal: back on target', () => {
    expect(streakLine(trend, { days: 12, state: 'open' })).toEqual({
      lead: 'Back on target today for a 12-day streak',
      tone: 'open',
    })
  })

  test.each([
    [8, 'an'],
    [11, 'an'],
    [18, 'an'],
    [80, 'an'],
    [89, 'an'],
    [2, 'a'],
    [12, 'a'],
    [81 + 100, 'a'],
  ])('%i takes %s', (days, word) => {
    expect(streakLine(trend, { days, state: 'open' }).lead).toBe(
      `Back on target today for ${word} ${days}-day streak`,
    )
  })

  test('locked on the first day', () => {
    expect(streakLine(metric({ current: 9000 }), { days: 1, needed_tomorrow: 0, state: 'locked' })).toEqual({
      lead: 'On target today.',
      rest: 'Tomorrow is covered too.',
      tone: 'locked',
    })
  })

  test('locked with what tomorrow needs', () => {
    expect(
      streakLine(metric({ current: 9000 }), { days: 11, needed_tomorrow: 540, state: 'locked' }),
    ).toEqual({ lead: '11-day streak.', rest: 'Tomorrow needs 9 more minutes.', tone: 'locked' })
  })

  test('locked measure max goal: tomorrow needs the target again', () => {
    expect(streakLine(measure({ current: 105 }), { days: 5, needed_tomorrow: 100, state: 'locked' })).toEqual(
      {
        lead: '5-day streak.',
        rest: 'Tomorrow needs 100 kg again.',
        tone: 'locked',
      },
    )
  })

  test('on target, plural and singular', () => {
    const goal: GoalProgress = metric({ current: 400, max: 600, min: 300 })
    expect(streakLine(goal, { days: 82, state: 'on_target' })).toEqual({
      lead: 'On target 82 days in a row',
      tone: 'locked',
    })
    expect(streakLine(goal, { days: 1, state: 'on_target' }).lead).toBe('On target 1 day in a row')
  })

  describe('best', () => {
    test('locked past the best: your longest', () => {
      expect(streakLine(metric(), { days: 16, needed_tomorrow: 0, state: 'locked' }, 15)).toEqual({
        lead: '16-day streak, your longest.',
        rest: 'Tomorrow is covered too.',
        tone: 'locked',
      })
    })

    test('open past the best: your longest yet', () => {
      expect(streakLine(trend, { days: 16, state: 'open' }, 15)).toEqual({
        lead: 'Back on target today for a 16-day streak, your longest yet',
        tone: 'open',
      })
    })

    test('not past the best: the best shown', () => {
      expect(streakLine(metric(), { days: 15, needed_tomorrow: 0, state: 'locked' }, 15).best).toBe(
        'Best: 15 days',
      )
      expect(streakLine(trend, { days: 3, state: 'open' }, 1).best).toBeUndefined()
      expect(streakLine(trend, { days: 1, state: 'open' }, 1).best).toBe('Best: 1 day')
    })

    test('still loading: neither', () => {
      const line = streakLine(metric(), { days: 16, needed_tomorrow: 0, state: 'locked' })
      expect(line.lead).toBe('16-day streak.')
      expect(line.best).toBeUndefined()
    })

    test('on target: the best only when longer', () => {
      expect(streakLine(trend, { days: 82, state: 'on_target' }, 90).best).toBe('Best: 90 days')
      expect(streakLine(trend, { days: 82, state: 'on_target' }, 82).best).toBeUndefined()
      expect(streakLine(trend, { days: 82, state: 'on_target' }, 81).lead).toBe('On target 82 days in a row')
    })
  })
})

describe('streakSummaryText', () => {
  test('current and an earlier best', () => {
    expect(streakSummaryText(10, { days: 15, end_date: '2025-04-05' }, '2026-12-01')).toBe(
      'Current streak 10 days · best 15 days, ended 5 April 2025',
    )
  })

  test('the best is this run', () => {
    expect(streakSummaryText(15, { days: 15, end_date: '2026-11-30' }, '2026-12-01')).toBe(
      'Current streak 15 days · best 15 days, this one',
    )
    expect(streakSummaryText(16, { days: 15, end_date: '2026-11-30' }, '2026-12-01')).toBe(
      'Current streak 16 days · best 16 days, this one',
    )
  })

  test('no current streak', () => {
    expect(streakSummaryText(0, { days: 1, end_date: '2026-01-31' }, '2026-12-01')).toBe(
      'Best 1 day, ended 31 January 2026',
    )
  })

  test('no best yet', () => {
    expect(streakSummaryText(3, undefined, '2026-12-01')).toBe('Current streak 3 days')
  })

  test('nothing to say', () => {
    expect(streakSummaryText(0, undefined, '2026-12-01')).toBeNull()
  })
})
