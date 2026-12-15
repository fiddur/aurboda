import { describe, expect, test } from 'vitest'

import { SCORE_CHART_PERIODS, scoreChartPeriod } from './scoreChart'

const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h)

describe('scoreChartPeriod', () => {
  const now = local(2026, 11, 17, 15)

  test('the first period is the default year', () => {
    expect(SCORE_CHART_PERIODS[0]).toEqual({ label: '1 year', value: 365 })
  })

  test('runs from the start of the first day to the end of today', () => {
    const period = scoreChartPeriod(365, now)
    expect(period.start).toBe(local(2025, 11, 17, 0).toISOString())
    expect(new Date(period.end).getTime()).toBe(local(2026, 11, 18, 0).getTime() - 1)
  })

  test('is stable within a day', () => {
    expect(scoreChartPeriod(90, local(2026, 11, 17, 1))).toEqual(scoreChartPeriod(90, now))
  })

  test('steps a day for 90 days, a week for a year, two weeks for three years', () => {
    expect(scoreChartPeriod(90, now).step_days).toBe(1)
    expect(scoreChartPeriod(365, now).step_days).toBe(7)
    expect(scoreChartPeriod(1095, now).step_days).toBe(14)
  })
})
