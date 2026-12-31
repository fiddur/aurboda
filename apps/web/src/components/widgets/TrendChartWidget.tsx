/**
 * Split into a presentational `TrendChartView` and a fetching container. The
 * view links to the full chart page only when an `href` is supplied (the home
 * dashboard); the public renderer omits it.
 */

import {
  journalChartFiltersOf,
  measureGoalTitle,
  type TrendChartConfig,
  type TrendChartData,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { fetchTrend } from '../../state/api'
import { CHART_PRIMARY, SERIES_COLORS } from '../../theme'
import { widgetLookbackDays } from '../../utils/chart-range'
import { buildChartUrl, type ChartOrigin } from '../../utils/chart-url'
import { BreakdownLegend } from '../charts/breakdown'
import { trendPlot, trendPlotSeries } from '../charts/trendGaps'
import { TrendLineChart } from '../charts/TrendLineChart'
import { trendFetchParams } from './chartFetchParams'
import { journalChartTitle } from './chartTitle'
import { HEAVY_QUERY_OPTIONS } from './heavyQuery'

const NO_POINTS: TrendChartData['history'] = []

const trendChartTitle = (config: TrendChartConfig): string => {
  const { filter_value, measure, pattern, title } = config
  if (title) return title
  const journal = journalChartTitle(config)
  if (journal) return `${journal} trend`
  return measure ? measureGoalTitle(measure, filter_value, pattern) : `${pattern} trend`
}

interface TrendChartViewProps {
  config: TrendChartConfig
  data: TrendChartData | null
  /** Optional link to the full chart page (home dashboard only). */
  href?: string
}

export function TrendChartView({ config, data, href }: TrendChartViewProps) {
  const { display_period = 'monthly' } = config
  const displayTitle = trendChartTitle(config)

  const breakdownSeries = data?.breakdown_series
  const breakdownHistories = data?.breakdown_histories
  const showBreakdown = Boolean(breakdownSeries?.length && breakdownHistories)
  const multiSeries = useMemo(
    () =>
      breakdownSeries && breakdownSeries.length > 0 && breakdownHistories
        ? trendPlotSeries(
            breakdownSeries.map((name, i) => ({
              color: SERIES_COLORS[i % SERIES_COLORS.length],
              data: breakdownHistories[name] ?? [],
              name,
            })),
          )
        : null,
    [breakdownSeries, breakdownHistories],
  )
  const single = useMemo(() => trendPlot(data?.history ?? NO_POINTS), [data?.history])

  const body = (
    <>
      <div class="chart-widget-header">
        <h4>{displayTitle}</h4>
        {data && !showBreakdown && (
          <span class="chart-widget-value">
            {config.measure
              ? data.current_value.toFixed(1)
              : `${data.current_value.toFixed(1)} / ${display_period}`}
          </span>
        )}
      </div>
      {breakdownSeries && multiSeries ? (
        <>
          <BreakdownLegend series={breakdownSeries} />
          <TrendLineChart
            data={NO_POINTS}
            color={CHART_PRIMARY}
            height={150}
            compact
            multiSeries={multiSeries.series}
            xDomain={multiSeries.xDomain}
          />
        </>
      ) : (
        <TrendLineChart
          data={single.data}
          xDomain={single.xDomain}
          color={CHART_PRIMARY}
          height={150}
          compact
        />
      )}
    </>
  )

  return href ? (
    <a href={href} class="chart-widget chart-widget-link">
      {body}
    </a>
  ) : (
    <div class="chart-widget">{body}</div>
  )
}

interface TrendChartWidgetProps {
  config: TrendChartConfig
  /** When rendered inside a board, links back to /chart carrying this widget's origin. */
  origin?: ChartOrigin
}

export function TrendChartWidget({ config, origin }: TrendChartWidgetProps) {
  const {
    source_type,
    pattern,
    measure,
    filter_field,
    filter_value,
    lookback_days = 90,
    breakdown_fields,
    missing_days,
    since,
  } = config
  const params = trendFetchParams(config, widgetLookbackDays(lookback_days, since, new Date()))
  const { aggregation, display_period, half_life_days } = params
  const journalFilters = journalChartFiltersOf(params)

  const keyFor = (lookback: unknown) => [
    'trend',
    source_type,
    pattern,
    half_life_days,
    lookback,
    display_period,
    aggregation,
    breakdown_fields,
    missing_days,
    measure,
    filter_field,
    filter_value,
    journalFilters,
  ]
  const trendQuery = useQuery({
    // The days since a date are one more every day.
    meta: since ? { kept_as: keyFor(since) } : undefined,
    queryFn: () => fetchTrend({ ...params, ...(breakdown_fields?.length ? { breakdown_fields } : {}) }),
    queryKey: keyFor(params.lookback_days),
    ...HEAVY_QUERY_OPTIONS,
    staleTime: 5 * 60 * 1000,
  })

  const trendData = trendQuery.data
  const data = useMemo<TrendChartData | null>(
    () =>
      trendData
        ? {
            current_value: trendData.current_value,
            history: trendData.history,
            ...(trendData.breakdown_series?.length
              ? {
                  breakdown_histories: trendData.breakdown_histories,
                  breakdown_series: trendData.breakdown_series,
                }
              : {}),
          }
        : null,
    [trendData],
  )

  const displayTitle = trendChartTitle(config)
  const chartUrl = buildChartUrl({
    ...(measure ? { filter_field, filter_value, measure } : { aggregation, display_period }),
    breakdown_fields,
    chart_type: 'trend',
    half_life_days,
    lookback_days,
    missing_days,
    pattern,
    since,
    source_type,
    activity_type_id: config.tag_definition_id,
    ...journalFilters,
    origin,
  })

  if (trendQuery.isLoading) {
    return (
      <div class="chart-widget">
        <h4>{displayTitle}</h4>
        <div class="chart-loading">Loading trend data...</div>
      </div>
    )
  }

  if (trendQuery.isError || !data) {
    return (
      <div class="chart-widget">
        <h4>{displayTitle}</h4>
        <div class="chart-error">Unable to load trend data</div>
      </div>
    )
  }

  return <TrendChartView config={config} data={data} href={chartUrl} />
}
