import { describe, expect, it } from 'vitest'

import { dashboardMetricHref } from './metricHref'

describe('dashboardMetricHref', () => {
  it.each([
    ['hrv_7day', '/metric/hrv_rmssd'],
    ['hrv_30day', '/metric/hrv_rmssd'],
    ['rhr_7day', '/metric/resting_heart_rate'],
    ['rhr_30day', '/metric/resting_heart_rate'],
    ['zone2_weekly', '/metric/hr_zone_2_sec'],
    ['steps', '/metric/steps'],
    ['hrv_sleep', '/metric/hrv_sleep'],
    ['coffee/tea %', '/metric/coffee%2Ftea%20%25'],
  ])('leads %s to %s', (metric, href) => {
    expect(dashboardMetricHref(metric)).toBe(href)
  })
})
