import {
  CHART_ALL_TIME_FALLBACK_DAYS,
  CHART_ALL_TIME_LOOKBACK_DAYS,
  getMetricAggregation,
  getMetricUnit,
  isComputedMetric,
  isValidMetric,
  type MetricAggregation,
  type MetricBetter,
  metricDerivedFrom,
  type MetricOrigin,
  metricTitle,
  validMetrics,
} from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useRoute } from 'preact-iso'
import { useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { MiniTrendChart } from '../../components/MiniTrendChart'
import {
  apiErrorMessage,
  deleteCustomMetric,
  fetchMetricTimeSeriesWithSource,
  fetchTrend,
  mergeCustomMetricApi,
  updateCustomMetric,
  type CustomMetricDefinition,
  type FetchTrendParams,
  type MetricDataPointWithSource,
} from '../../state/api'
import { TREND_COLORS } from '../../theme'
import { buildChartUrl } from '../../utils/chart-url'
import { measurementText } from '../../utils/measurement'
import {
  METRIC_BETTER_OPTIONS,
  METRIC_KIND_OPTIONS,
  metricBetterLabel,
  metricBetterOf,
  metricKindLabel,
} from '../../utils/metric-kind'
import {
  customMetricsQuery,
  invalidateMeasurements,
  invalidateMetricDefinitions,
  metricCatalogQuery,
  metricListQuery,
} from '../../utils/metricQueries'
import { usePageTitle } from '../../utils/pageTitle'
import { formatSourceLabel } from '../../utils/sourceLabel'
import { FfmiSourcesSection } from './FfmiSources'
import { metricHowTo } from './howTo'
import { DerivedMeasurementsSection, MeasurementsSection } from './Measurements'
import './style.css'

const LOOKBACK_OPTIONS = [
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
  { label: '180 days', value: 180 },
  { label: '1 year', value: 365 },
  { label: '2 years', value: 730 },
  { label: 'All time', value: CHART_ALL_TIME_LOOKBACK_DAYS },
]

function SourceFilteredChart({ metric, unit, lookback }: { metric: string; unit: string; lookback: number }) {
  const [selectedSource, setSelectedSource] = useState<string | null>(null)

  const end = new Date()
  const start = new Date(end.getTime() - (lookback || CHART_ALL_TIME_FALLBACK_DAYS) * 86400000)

  const { data = [] } = useQuery({
    queryFn: () => fetchMetricTimeSeriesWithSource(metric, start, end),
    queryKey: ['metric-with-source', metric, lookback],
    staleTime: 5 * 60 * 1000,
  })

  const sources = [...new Set(data.map((d) => d.source))].sort()

  // Only show this section if there are multiple sources
  if (sources.length < 2) return null

  const filtered: MetricDataPointWithSource[] = selectedSource
    ? data.filter((d) => d.source === selectedSource)
    : data

  const chartData: { date: string; value: number }[] = filtered.map((d) => ({
    date: d.time.toISOString().split('T')[0],
    value: d.value,
  }))

  return (
    <section class="metric-meta-section">
      <h2>By Source</h2>
      <div class="source-filter-chips">
        <button
          type="button"
          class={`source-chip ${selectedSource === null ? 'active' : ''}`}
          onClick={() => setSelectedSource(null)}
        >
          All ({data.length})
        </button>
        {sources.map((source) => {
          const count = data.filter((d) => d.source === source).length
          return (
            <button
              type="button"
              key={source}
              class={`source-chip ${selectedSource === source ? 'active' : ''}`}
              onClick={() => setSelectedSource(selectedSource === source ? null : source)}
            >
              {formatSourceLabel(source)} ({count})
            </button>
          )
        })}
      </div>
      {chartData.length >= 2 && <MiniTrendChart data={chartData} color={TREND_COLORS.metric} />}
      {chartData.length < 2 && chartData.length > 0 && (
        <p class="metric-meta-empty">
          {measurementText(chartData[0].value, unit)} ({chartData[0].date})
        </p>
      )}
    </section>
  )
}

function CustomMetricEditor({
  metric,
  onUpdated,
}: {
  metric: CustomMetricDefinition
  onUpdated: () => void
}) {
  const [isEditing, setIsEditing] = useState(false)
  const [unit, setUnit] = useState(metric.unit)
  const [description, setDescription] = useState(metric.description ?? '')
  const [minValue, setMinValue] = useState(metric.min_value?.toString() ?? '')
  const [maxValue, setMaxValue] = useState(metric.max_value?.toString() ?? '')
  const [aggregation, setAggregation] = useState<MetricAggregation>(metric.aggregation ?? 'avg')
  const [better, setBetter] = useState<MetricBetter>(metricBetterOf(metric))

  const updateMutation = useMutation({
    mutationFn: () =>
      updateCustomMetric(metric.name, {
        aggregation,
        better,
        description: description || undefined,
        max_value: maxValue ? parseFloat(maxValue) : null,
        min_value: minValue ? parseFloat(minValue) : null,
        unit,
      }),
    onSuccess: () => {
      setIsEditing(false)
      onUpdated()
    },
  })

  if (!isEditing) {
    return (
      <div class="metric-meta-custom-info">
        <div class="metric-meta-custom-fields">
          {metric.description && (
            <div class="metric-meta-field-row">
              <span class="metric-meta-field-label">Description</span>
              <span>{metric.description}</span>
            </div>
          )}
          <div class="metric-meta-field-row">
            <span class="metric-meta-field-label">Unit</span>
            <span>{metric.unit}</span>
          </div>
          <div class="metric-meta-field-row">
            <span class="metric-meta-field-label">Kind</span>
            <span>{metricKindLabel(metric.aggregation)}</span>
          </div>
          <div class="metric-meta-field-row">
            <span class="metric-meta-field-label">Trend</span>
            <span>{metricBetterLabel(metric.better)}</span>
          </div>
          {(metric.min_value !== undefined || metric.max_value !== undefined) && (
            <div class="metric-meta-field-row">
              <span class="metric-meta-field-label">Range</span>
              <span>
                {metric.min_value ?? '—'} – {metric.max_value ?? '—'}
              </span>
            </div>
          )}
        </div>
        <button type="button" class="btn-secondary" onClick={() => setIsEditing(true)}>
          Edit
        </button>
      </div>
    )
  }

  return (
    <div class="metric-meta-custom-edit">
      <div class="metric-meta-edit-grid">
        <label>
          <span class="metric-meta-field-label">Unit</span>
          <input
            type="text"
            value={unit}
            onInput={(e) => setUnit((e.target as HTMLInputElement).value)}
            placeholder="e.g. kg, mg, count"
          />
        </label>
        <label>
          <span class="metric-meta-field-label">Description</span>
          <input
            type="text"
            value={description}
            onInput={(e) => setDescription((e.target as HTMLInputElement).value)}
            placeholder="Description (optional)"
          />
        </label>
        <label>
          <span class="metric-meta-field-label">Min Value</span>
          <input
            type="number"
            step="any"
            value={minValue}
            onInput={(e) => setMinValue((e.target as HTMLInputElement).value)}
            placeholder="Min (optional)"
          />
        </label>
        <label>
          <span class="metric-meta-field-label">Max Value</span>
          <input
            type="number"
            step="any"
            value={maxValue}
            onInput={(e) => setMaxValue((e.target as HTMLInputElement).value)}
            placeholder="Max (optional)"
          />
        </label>
        <label>
          <span class="metric-meta-field-label">Kind</span>
          <select
            value={aggregation}
            onChange={(e) => setAggregation((e.target as HTMLSelectElement).value as MetricAggregation)}
          >
            {METRIC_KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span class="metric-meta-field-label">Trend</span>
          <select
            value={better}
            onChange={(e) => setBetter((e.target as HTMLSelectElement).value as MetricBetter)}
          >
            {METRIC_BETTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div class="metric-meta-edit-actions">
        <button
          type="button"
          class="btn-primary"
          onClick={() => updateMutation.mutate()}
          disabled={updateMutation.isPending || !unit.trim()}
        >
          {updateMutation.isPending ? 'Saving...' : 'Save'}
        </button>
        <button type="button" class="btn-secondary" onClick={() => setIsEditing(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function MergeMetricSection({
  metricName,
  customMetrics,
}: {
  metricName: string
  customMetrics: CustomMetricDefinition[]
}) {
  const queryClient = useQueryClient()
  const { data: catalog } = useQuery(metricCatalogQuery)
  const catalogEntries = catalog?.entries
  const { route } = useLocation()
  const [showMerge, setShowMerge] = useState(false)
  const [target, setTarget] = useState('')
  const [confirmText, setConfirmText] = useState('')

  const mergeMutation = useMutation({
    mutationFn: () => mergeCustomMetricApi(metricName, target),
    onSuccess: (result) => {
      void invalidateMetricDefinitions(queryClient)
      void invalidateMeasurements(queryClient)
      route(`/metric/${encodeURIComponent(target)}`)
      alert(
        `Merged ${result.rows_reassigned ?? 0} data points into "${target}"` +
          (result.rows_skipped ? ` (${result.rows_skipped} skipped as duplicates)` : ''),
      )
    },
  })

  const options = [
    ...validMetrics
      .filter((m) => m !== metricName && !isComputedMetric(m))
      .map((m) => ({ label: metricTitle(m), value: m })),
    ...customMetrics
      .filter((m) => m.name !== metricName)
      .map((m) => ({
        label: `${metricTitle(m.name, catalogEntries, customMetrics)} (custom)`,
        value: m.name,
      })),
  ].sort((a, b) => a.label.localeCompare(b.label))

  if (!showMerge) {
    return (
      <section class="metric-meta-section">
        <h2>Merge</h2>
        <p class="metric-meta-merge-desc">
          Merge all data from this custom metric into another metric, then delete this definition.
        </p>
        <button type="button" class="btn-secondary" onClick={() => setShowMerge(true)}>
          Merge into...
        </button>
      </section>
    )
  }

  const ready = target && confirmText === metricName

  return (
    <section class="metric-meta-section">
      <h2>Merge</h2>
      <div class="metric-meta-merge-form">
        <label>
          <span class="metric-meta-field-label">Target metric</span>
          <select value={target} onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}>
            <option value="">Select target...</option>
            {options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {target && (
          <label>
            <span class="metric-meta-field-label">
              Type <code>{metricName}</code> to confirm
            </span>
            <input
              type="text"
              value={confirmText}
              onInput={(e) => setConfirmText((e.target as HTMLInputElement).value)}
              placeholder={metricName}
            />
          </label>
        )}
        <div class="metric-meta-edit-actions">
          <button
            type="button"
            class="btn-danger"
            disabled={!ready || mergeMutation.isPending}
            onClick={() => mergeMutation.mutate()}
          >
            {mergeMutation.isPending ? 'Merging...' : `Merge into ${target}`}
          </button>
          <button type="button" class="btn-secondary" onClick={() => setShowMerge(false)}>
            Cancel
          </button>
        </div>
        {mergeMutation.error && <p class="error">Merge failed. Please try again.</p>}
      </div>
    </section>
  )
}

function DeleteCustomMetric({ metricName }: { metricName: string }) {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const deleteMutation = useMutation({
    mutationFn: () => deleteCustomMetric(metricName),
    onSuccess: () => {
      route('/metric-types')
      void invalidateMetricDefinitions(queryClient)
    },
  })

  return (
    <div class="metric-meta-delete-definition">
      <ConfirmButton
        label="Delete definition"
        confirmMessage="Delete the definition? The measurements stay."
        confirmLabel="Delete"
        buttonClass="btn-secondary"
        onConfirm={() => deleteMutation.mutate()}
        isPending={deleteMutation.isPending}
        pendingLabel="Deleting..."
      />
      {deleteMutation.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(deleteMutation.error, 'Failed to delete the definition')}
        </p>
      )}
    </div>
  )
}

function MetricTypeInfo({
  metricName,
  customMetric,
  customMetrics,
  origin,
  unit,
}: {
  metricName: string
  customMetric: CustomMetricDefinition | undefined
  customMetrics: CustomMetricDefinition[] | undefined
  origin: MetricOrigin | undefined
  unit: string
}) {
  const queryClient = useQueryClient()

  if (customMetric) {
    return (
      <>
        <section class="metric-meta-section">
          <h2>Definition</h2>
          <CustomMetricEditor
            metric={customMetric}
            onUpdated={() => void invalidateMetricDefinitions(queryClient)}
          />
          <DeleteCustomMetric metricName={metricName} />
        </section>
        {customMetrics && <MergeMetricSection metricName={metricName} customMetrics={customMetrics} />}
      </>
    )
  }

  if (isValidMetric(metricName)) {
    return (
      <section class="metric-meta-section">
        <h2>Info</h2>
        <div class="metric-meta-field-row">
          <span class="metric-meta-field-label">Type</span>
          <span>Built-in metric</span>
        </div>
        <div class="metric-meta-field-row">
          <span class="metric-meta-field-label">Unit</span>
          <span>{unit}</span>
        </div>
      </section>
    )
  }

  if (origin === 'no_definition') {
    return (
      <section class="metric-meta-section">
        <h2>Definition</h2>
        <p class="metric-meta-note">
          This metric has measurements but no definition.{' '}
          <a href={`/metric-types?${new URLSearchParams({ define: metricName }).toString()}`}>
            Define it again
          </a>
        </p>
      </section>
    )
  }

  return null
}

function HowToMeasure({ metricName }: { metricName: string }) {
  const { data: metricCatalog } = useQuery(metricCatalogQuery)
  const howTo = metricHowTo(metricCatalog?.entries ?? [], metricName)
  if (!howTo) return null

  return (
    <section class="metric-meta-section metric-meta-howto">
      <h2>How to measure</h2>
      {howTo.paragraphs.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      {howTo.links.length > 0 && (
        <ul class="metric-meta-links">
          {howTo.links.map((link) => (
            <li key={link.url}>
              <a href={link.url} class="metric-meta-link" target="_blank" rel="noopener noreferrer">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function MetricMeta() {
  const { params } = useRoute()
  const metricName = params.metricName as string
  return <MetricPage key={metricName} metricName={metricName} />
}

const trendAggregationOf = (metric: string, customMetrics: CustomMetricDefinition[] = []): 'sum' | 'mean' =>
  getMetricAggregation(metric, customMetrics) === 'sum' ? 'sum' : 'mean'

const useMetricTrend = (
  metric: string,
  customMetrics: CustomMetricDefinition[] | undefined,
  lookback: number,
) => {
  const params: FetchTrendParams = {
    aggregation: trendAggregationOf(metric, customMetrics),
    display_period: 'daily',
    half_life_days: 15,
    lookback_days: lookback,
    pattern: metric,
    source_type: 'metric',
  }
  return useQuery({
    queryFn: () => fetchTrend(params),
    queryKey: ['trend', params],
    staleTime: 5 * 60 * 1000,
  })
}

function TrendSection({
  metricName,
  unit,
  trendQuery,
  lookback,
  onLookbackChange,
  aggregation,
}: {
  metricName: string
  unit: string
  trendQuery: ReturnType<typeof useMetricTrend>
  lookback: number
  onLookbackChange: (days: number) => void
  aggregation: 'sum' | 'mean'
}) {
  const trend = trendQuery.data
  const chartHref = buildChartUrl({
    aggregation,
    chart_type: 'bar',
    lookback_days: lookback,
    pattern: metricName,
    source_type: 'metric',
  })

  return (
    <section class="metric-meta-section">
      <div class="metric-meta-section-header metric-meta-trend-header">
        <h2>Trend</h2>
        <a href={chartHref} class="btn-secondary">
          Explore in Chart
        </a>
        <select
          value={lookback}
          onChange={(e) => onLookbackChange(Number((e.target as HTMLSelectElement).value))}
        >
          {LOOKBACK_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {trendQuery.isLoading && <p class="loading metric-meta-trend-loading">Loading trend...</p>}
      {trendQuery.error && <p class="error">Failed to load trend data</p>}
      {trend?.history.length === 0 && <p class="metric-meta-empty">No measurements in this period</p>}
      {trend && trend.history.length > 0 && (
        <>
          <div class="metric-meta-trend-value">
            <span class="metric-meta-trend-number">{trend.current_value.toFixed(2)}</span>
            <span class="metric-meta-trend-unit">{trend.display_unit || unit}</span>
          </div>
          <a href={chartHref} style={{ display: 'block' }}>
            <MiniTrendChart data={trend.history} color={TREND_COLORS.metric} />
          </a>
        </>
      )}
    </section>
  )
}

function MetricHeader({
  metricName,
  unit,
  isCustom,
}: {
  metricName: string
  unit: string
  isCustom: boolean
}) {
  const { data: catalog } = useQuery(metricCatalogQuery)
  const { data: customMetrics } = useQuery(customMetricsQuery)
  const title = metricTitle(metricName, catalog?.entries, customMetrics)
  usePageTitle(title)

  return (
    <div class="metric-meta-header">
      <h1>{title}</h1>
      <div class="metric-meta-subtitle">
        <code>{metricName}</code>
        {unit && <span class="metric-meta-unit-badge">{unit}</span>}
        {!isCustom && isValidMetric(metricName) && <span class="metric-meta-type-badge">Built-in</span>}
        {isCustom && <span class="metric-meta-type-badge custom">Custom</span>}
      </div>
    </div>
  )
}

function MetricPage({ metricName }: { metricName: string }) {
  const [lookback, setLookback] = useState(90)

  const customMetricsResult = useQuery(customMetricsQuery)
  const catalogResult = useQuery(metricCatalogQuery)
  const metricListResult = useQuery(metricListQuery)

  const customMetrics = customMetricsResult.data
  const customMetric = customMetrics?.find((m) => m.name === metricName)
  const listEntry = metricListResult.data?.metrics.find((m) => m.name === metricName)
  const unit = getMetricUnit(metricName, customMetrics) ?? listEntry?.unit ?? ''
  const derivedFrom = metricDerivedFrom(metricName)
  const trendQuery = useMetricTrend(metricName, customMetrics, lookback)
  const definitionFromList = !customMetric && !isValidMetric(metricName)
  const aboveSettled = [
    trendQuery,
    customMetricsResult,
    catalogResult,
    ...(definitionFromList ? [metricListResult] : []),
  ].every((query) => !query.isPending)

  return (
    <div class="page page--full metric-meta-page">
      <MetricHeader metricName={metricName} unit={unit} isCustom={customMetric !== undefined} />

      <TrendSection
        metricName={metricName}
        unit={unit}
        trendQuery={trendQuery}
        lookback={lookback}
        onLookbackChange={setLookback}
        aggregation={trendAggregationOf(metricName, customMetrics)}
      />

      <MetricTypeInfo
        metricName={metricName}
        customMetric={customMetric}
        customMetrics={customMetrics}
        origin={listEntry?.origin}
        unit={unit}
      />

      <HowToMeasure metricName={metricName} />

      {derivedFrom ? (
        <DerivedMeasurementsSection
          metric={metricName}
          derivedFrom={derivedFrom}
          aboveSettled={aboveSettled}
        />
      ) : (
        <MeasurementsSection metric={metricName} unit={unit} aboveSettled={aboveSettled} />
      )}

      <FfmiSourcesSection metric={metricName} formatSourceLabel={formatSourceLabel} />

      {/* Source-filtered chart (only shown when multiple sources exist) */}
      <SourceFilteredChart metric={metricName} unit={unit} lookback={lookback} />

      <section class="metric-meta-section">
        <h2>Related</h2>
        <div class="metric-meta-links">
          <a
            href={`/chart?source_type=metric&pattern=${encodeURIComponent(metricName)}`}
            class="metric-meta-link"
          >
            Chart Explorer
          </a>
          <a href="/correlations" class="metric-meta-link">
            Correlations
          </a>
          <a href="/metric-types" class="metric-meta-link">
            Metric types
          </a>
        </div>
      </section>
    </div>
  )
}
