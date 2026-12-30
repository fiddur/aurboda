/**
 * Split into a presentational `MetricCardView` (renders from a resolved data
 * payload) and a `MetricCardWidget` container that fetches and maps to that
 * payload. The public shared-dashboard renderer reuses `MetricCardView`.
 */

import {
  metricCardLookbackDays,
  type MetricBetter,
  type MetricCardConfig,
  type MetricCardData,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { endOfDay, startOfDay, subDays } from 'date-fns'

import {
  fetchBaseline,
  fetchPeriodSummary,
  periodStatsValue,
  type BaselineData,
  type PeriodMetricStats,
} from '../../state/api'
import { HEAVY_QUERY_OPTIONS } from './heavyQuery'
import { dashboardMetricHref, underlyingMetric } from './metricHref'
import { widgetMetricBetter } from './trend'
import { TrendIndicator } from './TrendIndicator'
import { useMetricBetter } from './useMetricBetter'

// Baseline metrics that come from the baseline API
const baselineMetrics = ['hrv_7day', 'hrv_30day', 'rhr_7day', 'rhr_30day'] as const
type BaselineMetric = (typeof baselineMetrics)[number]

const isBaselineMetric = (metric: string): metric is BaselineMetric =>
  baselineMetrics.includes(metric as BaselineMetric)

const baselineToData = (baseline: BaselineData | null, metric: BaselineMetric): MetricCardData => {
  const empty = { count: null, max: null }
  if (!baseline) return { ...empty, trend_percent: null, value: null }
  switch (metric) {
    case 'hrv_7day':
      return { ...empty, trend_percent: baseline.hrv.trend_percent, value: baseline.hrv.avg7day }
    case 'hrv_30day':
      return { ...empty, trend_percent: null, value: baseline.hrv.avg30day }
    case 'rhr_7day':
      return {
        ...empty,
        trend_percent: baseline.resting_hr.trend_percent,
        value: baseline.resting_hr.avg7day,
      }
    case 'rhr_30day':
      return { ...empty, trend_percent: null, value: baseline.resting_hr.avg30day }
  }
}

const periodToData = (stats: PeriodMetricStats | undefined): MetricCardData => ({
  count: stats?.count ?? null,
  max: stats ? periodStatsValue(stats, 'max') : null,
  trend_percent: stats?.change_from_previous_period_percent ?? null,
  value: stats ? periodStatsValue(stats, 'avg') : null,
})

const computeDisplay = (
  metric: string,
  data: MetricCardData | null,
): { display: string | null; dynamicSubtitle?: string } => {
  const value = data?.value ?? null
  const max = data?.max ?? null
  const count = data?.count ?? null
  switch (metric) {
    case 'steps':
      return {
        display: value !== null ? Math.round(value).toLocaleString() : null,
        dynamicSubtitle: max !== null ? `Max: ${Math.round(max).toLocaleString()}` : undefined,
      }
    case 'zone2_weekly':
      return { display: value !== null ? Math.round(value / 60).toString() : null }
    default:
      return {
        display: value !== null ? value.toFixed(1) : null,
        dynamicSubtitle: count ? `${count} days` : undefined,
      }
  }
}

/** `Previous: <value>` in the headline's format, on a period dashboard. */
const previousSubtitle = (metric: string, data: MetricCardData | null, unit: string | undefined) => {
  if (typeof data?.previous_value !== 'number') return undefined
  const { display } = computeDisplay(metric, { ...data, value: data.previous_value })
  return display === null ? undefined : `Previous: ${display}${unit ? ` ${unit}` : ''}`
}

interface MetricCardViewProps {
  config: MetricCardConfig
  data: MetricCardData | null
  loading?: boolean
  /** Defaults to the built-in metric's direction, which is all a public board knows. */
  better?: MetricBetter
  /** Makes the whole card a link; the metric's page is the owner's alone. */
  href?: string
}

export function MetricCardView({ config, data, loading = false, better, href }: MetricCardViewProps) {
  const { metric, title, unit, subtitle: configSubtitle, trend_inverse } = config
  const trend = data?.trend_percent ?? null
  const { display, dynamicSubtitle } = computeDisplay(metric, data)
  const subtitle = configSubtitle ?? previousSubtitle(metric, data, unit) ?? dynamicSubtitle

  const Card = href ? 'a' : 'div'

  return (
    <Card class="metric-card" {...(href ? { href } : {})}>
      <div class="metric-header">
        <span class="metric-title">{title}</span>
        {trend !== null && (
          <TrendIndicator value={trend} better={better ?? widgetMetricBetter(metric, [], trend_inverse)} />
        )}
      </div>
      <div class="metric-value">
        {loading ? (
          <span class="loading-placeholder">...</span>
        ) : display !== null ? (
          <>
            <span class="value">{display}</span>
            {unit && <span class="unit">{unit}</span>}
          </>
        ) : (
          <span class="no-data">No data</span>
        )}
      </div>
      {subtitle && <div class="metric-subtitle">{subtitle}</div>}
    </Card>
  )
}

interface MetricCardWidgetProps {
  config: MetricCardConfig
  linked?: boolean
}

export function MetricCardWidget({ config, linked = false }: MetricCardWidgetProps) {
  const { metric, trend_inverse } = config
  const isBaseline = isBaselineMetric(metric)
  const better = useMetricBetter(metric, trend_inverse)

  const baselineQuery = useQuery({
    enabled: isBaseline,
    queryFn: () => fetchBaseline(),
    queryKey: ['baseline'],
    ...HEAVY_QUERY_OPTIONS,
    staleTime: 5 * 60 * 1000,
  })

  const end = endOfDay(new Date())
  const start = startOfDay(subDays(new Date(), metricCardLookbackDays(metric) - 1))
  const apiMetric = underlyingMetric(metric)

  const periodSummaryQuery = useQuery({
    enabled: !isBaseline,
    queryFn: () => fetchPeriodSummary(start, end, [apiMetric]),
    queryKey: ['periodSummary', metric],
    ...HEAVY_QUERY_OPTIONS,
    staleTime: 5 * 60 * 1000,
  })

  let data: MetricCardData | null = null
  if (isBaseline) {
    data = baselineToData(baselineQuery.data ?? null, metric)
  } else if (periodSummaryQuery.data) {
    const stats = (periodSummaryQuery.data.metrics ?? []).find((m) => m.metric === apiMetric)
    data = periodToData(stats)
  }

  const loading = isBaseline ? baselineQuery.isLoading : periodSummaryQuery.isLoading

  return (
    <MetricCardView
      config={config}
      data={data}
      loading={loading}
      better={better}
      href={linked ? dashboardMetricHref(metric) : undefined}
    />
  )
}
