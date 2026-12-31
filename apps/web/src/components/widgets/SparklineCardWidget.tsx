/**
 * Split into a presentational `SparklineCardView` and a fetching container.
 */

import type { MetricBetter, SparklineCardConfig, SparklineCardData } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'
import { endOfDay, formatISO, startOfDay, subDays } from 'date-fns'
import { useMemo } from 'preact/hooks'

import {
  fetchHrv,
  fetchHrvSleep,
  fetchMetricTimeSeries,
  fetchPeriodSummary,
  fetchReadinessScores,
  fetchRestingHeartRate,
  fetchSleepScores,
  fetchSteps,
  periodStatsValue,
  type PeriodMetricStats,
} from '../../state/api'
import { SPARKLINE_DEFAULT_COLOR } from '../../theme'
import { SparklineChart } from '../SparklineChart'
import { HEAVY_QUERY_OPTIONS } from './heavyQuery'
import { dashboardMetricHref } from './metricHref'
import { widgetMetricBetter } from './trend'
import { TrendIndicator } from './TrendIndicator'
import { useMetricBetter } from './useMetricBetter'

const metricTitles: Record<string, string> = {
  hrv_rmssd: 'HRV',
  hrv_sleep: 'HRV (Sleep)',
  readiness_score: 'Readiness Score',
  resting_heart_rate: 'Resting HR',
  sleep_score: 'Sleep Score',
  steps: 'Steps',
}

const metricFetchers: Record<string, (start: Date, end: Date) => Promise<[Date, number][]>> = {
  hrv_rmssd: fetchHrv,
  hrv_sleep: fetchHrvSleep,
  readiness_score: fetchReadinessScores,
  resting_heart_rate: fetchRestingHeartRate,
  sleep_score: fetchSleepScores,
  steps: fetchSteps,
}

const metricToApiMetric: Record<string, string> = {
  hrv_rmssd: 'hrv_rmssd',
  hrv_sleep: 'hrv_sleep',
  readiness_score: 'readiness_score',
  resting_heart_rate: 'resting_heart_rate',
  sleep_score: 'sleep_score',
  steps: 'steps',
}

interface SparklineCardViewProps {
  config: SparklineCardConfig
  data: SparklineCardData | null
  loading?: boolean
  /** Defaults to the built-in metric's direction, which is all a public board knows. */
  better?: MetricBetter
  /** Makes the whole card a link; the metric's page is the owner's alone. */
  href?: string
}

// eslint-disable-next-line complexity -- TODO: refactor
export function SparklineCardView({ config, data, loading = false, better, href }: SparklineCardViewProps) {
  const { metric, title: configTitle, color = SPARKLINE_DEFAULT_COLOR } = config
  const title = configTitle ?? metricTitles[metric] ?? metric

  const value = data?.value ?? null
  const trend = data?.trend_percent ?? null
  const subtitle =
    typeof data?.previous_value === 'number'
      ? `Previous: ${data.previous_value.toFixed(1)}`
      : data?.count
        ? `${data.count} days`
        : undefined
  const series = data?.series
  const sparklineData = useMemo<[Date, number][]>(
    () => (series ?? []).map((p) => [new Date(p.time), p.value]),
    [series],
  )

  const Card = href ? 'a' : 'div'

  return (
    <Card class="metric-card" {...(href ? { href } : {})}>
      <div class="metric-header">
        <span class="metric-title">{title}</span>
        {trend !== null && <TrendIndicator value={trend} better={better ?? widgetMetricBetter(metric)} />}
      </div>
      <div class="metric-value">
        {loading ? (
          <span class="loading-placeholder">...</span>
        ) : value !== null ? (
          <span class="value">{value.toFixed(1)}</span>
        ) : (
          <span class="no-data">No data</span>
        )}
      </div>
      {subtitle && <div class="metric-subtitle">{subtitle}</div>}
      <div class="metric-sparkline">
        {loading ? (
          <div class="sparkline-placeholder">Loading...</div>
        ) : (
          <SparklineChart data={sparklineData} color={color} />
        )}
      </div>
    </Card>
  )
}

interface SparklineCardWidgetProps {
  config: SparklineCardConfig
  linked?: boolean
}

export function SparklineCardWidget({ config, linked = false }: SparklineCardWidgetProps) {
  const { metric, lookback_days = 30 } = config
  const better = useMetricBetter(metric)

  const end = endOfDay(new Date())
  const start = startOfDay(subDays(new Date(), lookback_days))

  const fetcher = metricFetchers[metric] ?? ((s: Date, e: Date) => fetchMetricTimeSeries(metric, s, e))
  const timeSeriesQuery = useQuery({
    meta: { kept_as: ['sparkline', metric, lookback_days] },
    queryFn: () => fetcher(start, end),
    queryKey: ['sparkline', metric, formatISO(start, { representation: 'date' })],
    staleTime: 5 * 60 * 1000,
  })

  const apiMetric = metricToApiMetric[metric] ?? metric
  const periodSummaryQuery = useQuery({
    meta: { kept_as: ['periodSummary', metric, lookback_days] },
    queryFn: () => fetchPeriodSummary(start, end, [apiMetric]),
    queryKey: ['periodSummary', metric, formatISO(start, { representation: 'date' })],
    ...HEAVY_QUERY_OPTIONS,
    staleTime: 5 * 60 * 1000,
  })

  let stats: PeriodMetricStats | undefined
  if (periodSummaryQuery.data) {
    stats = (periodSummaryQuery.data.metrics ?? []).find((m) => m.metric === apiMetric)
  }

  const timeSeries = timeSeriesQuery.data
  const series = useMemo(
    () => (timeSeries ?? []).map(([time, value]) => ({ time: time.toISOString(), value })),
    [timeSeries],
  )

  const data: SparklineCardData = {
    count: stats?.count ?? null,
    series,
    trend_percent: stats?.change_from_previous_period_percent ?? null,
    value: stats ? periodStatsValue(stats, 'avg') : null,
  }

  const loading = timeSeriesQuery.isLoading || periodSummaryQuery.isLoading

  return (
    <SparklineCardView
      config={config}
      data={data}
      loading={loading}
      better={better}
      href={linked ? dashboardMetricHref(metric) : undefined}
    />
  )
}
