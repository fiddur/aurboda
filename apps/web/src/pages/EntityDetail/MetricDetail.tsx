import { getMetricUnit, metricTitle } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import type { MetricDraft, MetricEntity } from './metricEntity'

import { formatMeasurementTime, measurementText } from '../../utils/measurement'
import { customMetricsQuery, metricCatalogQuery, metricListQuery } from '../../utils/metricQueries'
import { usePageTitle } from '../../utils/pageTitle'
import { formatSourceLabel } from '../../utils/sourceLabel'

interface MetricDetailProps {
  entity: MetricEntity
  /** Undefined while it loads, null when there is none. */
  point: { source: string; value: number } | null | undefined
  failed?: boolean
  /** The values being edited; null to only show the measurement. */
  draft?: MetricDraft | null
  onDraftChange?: (draft: MetricDraft) => void
}

const useMetricUnit = (metric: string): string => {
  const { data: customMetrics } = useQuery(customMetricsQuery)
  const defined = getMetricUnit(metric, customMetrics)
  const { data: list } = useQuery({
    ...metricListQuery,
    enabled: customMetrics !== undefined && defined === undefined,
  })
  return defined ?? list?.metrics.find((entry) => entry.name === metric)?.unit ?? ''
}

const DraftFields = ({
  draft,
  unit,
  onChange,
}: {
  draft: MetricDraft
  unit: string
  onChange: (draft: MetricDraft) => void
}) => (
  <>
    <div class="field-row">
      <span class="field-label">Time</span>
      <span class="field-value">
        <input
          type="datetime-local"
          aria-label="Time"
          class="edit-datetime-input"
          value={draft.time}
          onInput={(e) => onChange({ ...draft, time: e.currentTarget.value })}
        />
      </span>
    </div>
    <div class="field-row">
      <span class="field-label">Value</span>
      <span class="field-value">
        <input
          type="number"
          step="any"
          aria-label="Value"
          class="edit-value-input"
          value={draft.value}
          onInput={(e) => onChange({ ...draft, value: e.currentTarget.value })}
        />
        {unit && <span class="edit-value-unit">{unit}</span>}
      </span>
    </div>
  </>
)

export const MetricDetail = ({ entity, point, failed = false, draft, onDraftChange }: MetricDetailProps) => {
  const { metric } = entity
  const { data: catalog } = useQuery(metricCatalogQuery)
  const { data: customMetrics } = useQuery(customMetricsQuery)
  const title = metricTitle(metric, catalog?.entries, customMetrics)
  usePageTitle(title)
  const unit = useMetricUnit(metric)
  const source = entity.source ?? point?.source
  const missing = failed ? '–' : point === null ? 'Not found' : 'Loading...'

  return (
    <div class="entity-info">
      <div class="entity-meta">
        <span class="entity-type-badge">metric</span>
        <span class="entity-source">Source: {source ? formatSourceLabel(source) : '…'}</span>
      </div>

      <h2>
        <a href={`/metric/${encodeURIComponent(metric)}`} class="entity-meta-link">
          {title}
        </a>
      </h2>

      <div class="entity-fields">
        {draft && onDraftChange ? (
          <DraftFields draft={draft} unit={unit} onChange={onDraftChange} />
        ) : (
          <>
            <div class="field-row">
              <span class="field-label">Time</span>
              <span class="field-value">{formatMeasurementTime(new Date(entity.time))}</span>
            </div>
            <div class="field-row">
              <span class="field-label">Value</span>
              <span class="field-value">{point ? measurementText(point.value, unit) : missing}</span>
            </div>
          </>
        )}
        <div class="field-row">
          <span class="field-label">Metric</span>
          <span class="field-value">{metric}</span>
        </div>
      </div>
    </div>
  )
}
