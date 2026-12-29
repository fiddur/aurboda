/** Dashboard metrics that are a view of a metric with a page of its own. */
const pseudoMetrics: Record<string, string> = {
  hrv_7day: 'hrv_rmssd',
  hrv_30day: 'hrv_rmssd',
  rhr_7day: 'resting_heart_rate',
  rhr_30day: 'resting_heart_rate',
  zone2_weekly: 'hr_zone_2_sec',
}

export const isPseudoMetric = (metric: string): boolean => metric in pseudoMetrics

export const underlyingMetric = (metric: string): string => pseudoMetrics[metric] ?? metric

export const dashboardMetricHref = (metric: string): string =>
  `/metric/${encodeURIComponent(underlyingMetric(metric))}`
