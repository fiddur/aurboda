import { underlyingDashboardMetrics } from '@aurboda/api-spec'

export const isPseudoMetric = (metric: string): boolean => metric in underlyingDashboardMetrics

export const underlyingMetric = (metric: string): string => underlyingDashboardMetrics[metric] ?? metric

export const dashboardMetricHref = (metric: string): string =>
  `/metric/${encodeURIComponent(underlyingMetric(metric))}`
