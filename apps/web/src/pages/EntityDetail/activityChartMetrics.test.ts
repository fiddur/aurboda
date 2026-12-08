import { ffmiMetrics, fitnessScoreMetrics, strengthScoreMetrics, weatherMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { isChartedActivityMetric } from './activityChartMetrics'

describe('isChartedActivityMetric', () => {
  test('charts samples measured during the activity', () => {
    expect(isChartedActivityMetric('heart_rate')).toBe(true)
    expect(isChartedActivityMetric('grade')).toBe(true)
  })

  test('leaves out cumulative metrics', () => {
    expect(isChartedActivityMetric('distance')).toBe(false)
    expect(isChartedActivityMetric('steps')).toBe(false)
  })

  test.each(weatherMetrics)('leaves out the hourly weather metric %s', (metric) => {
    expect(isChartedActivityMetric(metric)).toBe(false)
  })

  test.each(['heart_rate_recovery', 'longest_steady_effort'])(
    'leaves out the workout effort %s',
    (metric) => {
      expect(isChartedActivityMetric(metric)).toBe(false)
    },
  )

  test.each([...strengthScoreMetrics, ...ffmiMetrics, ...fitnessScoreMetrics])(
    'leaves out the daily computed metric %s',
    (metric) => {
      expect(isChartedActivityMetric(metric)).toBe(false)
    },
  )
})
