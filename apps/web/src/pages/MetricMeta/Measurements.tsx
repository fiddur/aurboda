import {
  isComputedMetric,
  type Measurement,
  measurementOwnerOf,
  MEASUREMENTS_DEFAULT_LIMIT,
  type MeasurementsPage,
  metricTitle,
} from '@aurboda/api-spec'
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { apiErrorMessage, deleteMetricPoint, fetchMeasurements } from '../../state/api'
import { formatMeasurementTime, measurementHref, measurementText } from '../../utils/measurement'
import { invalidateMeasurements } from '../../utils/metricQueries'
import { formatSourceLabel } from '../../utils/sourceLabel'
import {
  type MeasurementFilters,
  measurementFiltersOf,
  noMeasurementsText,
  untilOf,
  withMeasurementFilters,
} from './measurementFilters'

const SECTION_ID = 'measurements'

/** Scrolls to the section once, when the page was opened at it and what is above it has its height. */
const useScrollToSection = (settled: boolean) => {
  const { query } = useLocation()
  const pending = useRef(Boolean(query.date) || window.location.hash === `#${SECTION_ID}`)
  useEffect(() => {
    if (!settled || !pending.current) return
    pending.current = false
    document.getElementById(SECTION_ID)?.scrollIntoView({ block: 'start' })
  }, [settled])
}

function MeasurementRow({
  measurement,
  metric,
  unit,
}: {
  measurement: Measurement
  metric: string
  unit: string
}) {
  const queryClient = useQueryClient()
  const deleteMutation = useMutation({
    mutationFn: () => deleteMetricPoint(metric, measurement.time, measurement.source),
    onSuccess: () => invalidateMeasurements(queryClient),
  })
  const canDelete = !isComputedMetric(metric) && !measurementOwnerOf(measurement.source)

  return (
    <li class="metric-meta-recent-item">
      <a href={measurementHref(measurement.id)} class="metric-meta-recent-link">
        <span class="metric-meta-recent-time">{formatMeasurementTime(new Date(measurement.time))}</span>
        <span class="metric-meta-measurement-source">{formatSourceLabel(measurement.source)}</span>
        <span class="metric-meta-recent-value">{measurementText(measurement.value, unit)}</span>
      </a>
      {canDelete && (
        <ConfirmButton
          label="Delete"
          confirmMessage="Delete this measurement?"
          onConfirm={() => deleteMutation.mutate()}
          isPending={deleteMutation.isPending}
          pendingLabel="Deleting..."
          buttonClass="metric-meta-delete-btn"
        />
      )}
      {deleteMutation.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(deleteMutation.error, 'Failed to delete the measurement')}
        </p>
      )}
    </li>
  )
}

function MeasurementList({
  measurements,
  metric,
  unit,
  isStale,
  emptyText,
}: {
  measurements: Measurement[]
  metric: string
  unit: string
  isStale: boolean
  emptyText: string
}) {
  if (measurements.length === 0) return <p class="metric-meta-empty">{emptyText}</p>
  return (
    <ul class="metric-meta-recent-list" aria-busy={isStale}>
      {measurements.map((measurement) => (
        <MeasurementRow key={measurement.id} measurement={measurement} metric={metric} unit={unit} />
      ))}
    </ul>
  )
}

function MeasurementControls({
  filters,
  sources,
  onChange,
}: {
  filters: MeasurementFilters
  sources: string[]
  onChange: (filters: MeasurementFilters) => void
}) {
  const offered = filters.source && !sources.includes(filters.source) ? [...sources, filters.source] : sources
  return (
    <div class="metric-meta-measurement-controls">
      <label>
        <span>Up to</span>
        <input
          type="date"
          value={filters.date ?? ''}
          onChange={(e) => onChange({ ...filters, date: e.currentTarget.value || undefined })}
        />
      </label>
      {filters.date && (
        <input
          type="time"
          aria-label="Up to this time of the day"
          value={filters.time ?? ''}
          onChange={(e) => onChange({ ...filters, time: e.currentTarget.value || undefined })}
        />
      )}
      {offered.length > 1 && (
        <select
          aria-label="Source"
          value={filters.source ?? ''}
          onChange={(e) => onChange({ ...filters, source: e.currentTarget.value || undefined })}
        >
          <option value="">All sources</option>
          {offered.map((source) => (
            <option key={source} value={source}>
              {formatSourceLabel(source)}
            </option>
          ))}
        </select>
      )}
      {(filters.date || filters.source) && (
        <button type="button" class="btn-secondary" onClick={() => onChange({})}>
          Latest
        </button>
      )}
    </div>
  )
}

/** Every measurement of the metric, newest first, from the time and source in the address. */
export function MeasurementsSection({
  metric,
  unit,
  aboveSettled,
}: {
  metric: string
  unit: string
  aboveSettled: boolean
}) {
  const { query, route, url } = useLocation()
  const filters = measurementFiltersOf(query)
  const until = untilOf(filters)

  const measurementsQuery = useInfiniteQuery({
    getNextPageParam: (last: MeasurementsPage) => last.next_cursor ?? undefined,
    initialPageParam: undefined as string | undefined,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) =>
      fetchMeasurements(metric, {
        cursor: pageParam,
        limit: MEASUREMENTS_DEFAULT_LIMIT,
        source: filters.source,
        until,
      }),
    queryKey: ['measurements', metric, until ?? null, filters.source ?? null],
  })
  useScrollToSection(aboveSettled && !measurementsQuery.isPending)

  const pages = measurementsQuery.data?.pages ?? []
  const measurements = pages.flatMap((page) => page.measurements)

  return (
    <section class="metric-meta-section" id={SECTION_ID}>
      <h2>Measurements</h2>
      <MeasurementControls
        filters={filters}
        sources={pages[0]?.sources ?? []}
        onChange={(next) => route(withMeasurementFilters(url, next), true)}
      />
      {measurementsQuery.isPending && <p class="loading">Loading...</p>}
      {measurementsQuery.isError && (
        <p class="error" role="alert">
          {apiErrorMessage(measurementsQuery.error, 'Failed to load the measurements')}
        </p>
      )}
      {pages[0] && (
        <MeasurementList
          measurements={measurements}
          metric={metric}
          unit={unit || pages[0].unit}
          isStale={measurementsQuery.isPlaceholderData}
          emptyText={noMeasurementsText(filters, formatSourceLabel)}
        />
      )}
      {measurementsQuery.hasNextPage && (
        <button
          type="button"
          class="btn-secondary metric-meta-older"
          disabled={measurementsQuery.isFetchingNextPage}
          onClick={() => void measurementsQuery.fetchNextPage()}
        >
          {measurementsQuery.isFetchingNextPage ? 'Loading...' : 'Show older'}
        </button>
      )}
    </section>
  )
}

const HRV_CONTEXTS: Record<string, string> = {
  hrv_activity: 'during activities',
  hrv_awake: 'while awake',
  hrv_sleep: 'during sleep',
}

/** What stands in for the list of a metric that is worked out from another one's measurements. */
export function DerivedMeasurementsSection({
  metric,
  derivedFrom,
  aboveSettled,
}: {
  metric: string
  derivedFrom: string
  aboveSettled: boolean
}) {
  const { query } = useLocation()
  useScrollToSection(aboveSettled)
  const { date, time } = measurementFiltersOf(query)
  const href = `${withMeasurementFilters(`/metric/${encodeURIComponent(derivedFrom)}`, { date, time })}#${SECTION_ID}`
  const context = HRV_CONTEXTS[metric]

  return (
    <section class="metric-meta-section" id={SECTION_ID}>
      <h2>Measurements</h2>
      <p class="metric-meta-note">
        {context
          ? `These are the readings of ${metricTitle(derivedFrom)} ${context}. `
          : 'Worked out from your heart rate, so it has no measurements of its own. '}
        <a href={href}>See its measurements</a>
      </p>
    </section>
  )
}
