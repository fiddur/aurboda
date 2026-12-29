import type { QueryClient } from '@tanstack/react-query'

import { fetchCustomMetrics, fetchMetricCatalog, fetchMetricList } from '../state/api'

export const metricListQuery = {
  queryFn: fetchMetricList,
  queryKey: ['metric-list'],
}

export const metricCatalogQuery = {
  queryFn: fetchMetricCatalog,
  queryKey: ['metricCatalog'],
  staleTime: 30 * 60 * 1000,
}

export const customMetricsQuery = {
  queryFn: fetchCustomMetrics,
  queryKey: ['custom-metrics'],
  staleTime: 30 * 60 * 1000,
}

const invalidateAll = async (queryClient: QueryClient, keys: string[]): Promise<void> => {
  await Promise.all(keys.map((key) => queryClient.invalidateQueries({ queryKey: [key] })))
}

/** The queries a changed or deleted measurement shows in, those of the dashboard's cards, charts and goals included. */
export const invalidateMeasurements = (queryClient: QueryClient): Promise<void> =>
  invalidateAll(queryClient, [
    'measurements',
    'metric-list',
    'metric-point',
    'metric-with-source',
    'data-metrics',
    'dashboardData',
    'baseline',
    'chart-data',
    'combined-chart-layer',
    'day-overview-metrics',
    'detail-metric-chart-data',
    'goalBest',
    'goalHistory',
    'goalsProgress',
    'goalStreaks',
    'periodSummary',
    'scorecard',
    'sparkline',
    'timeline-bucketed-metrics',
    'timeline-daily-metrics',
    'trend',
  ])

/** Every query a custom metric that was added, changed or deleted shows in. */
export const invalidateMetricDefinitions = (queryClient: QueryClient): Promise<void> =>
  invalidateAll(queryClient, ['custom-metrics', 'customMetrics', 'metricCatalog', 'metric-list'])
