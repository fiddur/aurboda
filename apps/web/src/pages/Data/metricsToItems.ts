import {
  type CustomMetricDefinition,
  getMetricUnit,
  type MetricCatalogEntry,
  metricTitle,
  type QueryMetricsBucketedResponse,
} from '@aurboda/api-spec'

import type { DataItem } from './dataItem'

import { DATA_ITEM_COLORS } from '../../theme'
import { formatMeasurementValue, measurementText, metricMeasurementsHref } from '../../utils/measurement'
import { formatTime } from './formatTime'

type MetricStats = NonNullable<QueryMetricsBucketedResponse['buckets']>[number]['metrics'][string]

const valueText = (stats: MetricStats, unit: string): string => {
  if (stats.sum !== undefined) return measurementText(stats.sum, unit)
  if (stats.count === 1 || stats.min === stats.max) return measurementText(stats.avg, unit)
  return `${formatMeasurementValue(stats.min)}–${measurementText(stats.max, unit)}`
}

const measurementsText = (stats: MetricStats): string | undefined => {
  if (stats.count > 1) return `${stats.count} measurements`
  return stats.sum === undefined ? undefined : '1 measurement'
}

interface MetricItemOptions {
  catalogEntries?: readonly Pick<MetricCatalogEntry, 'display_name' | 'name'>[]
  customMetrics?: CustomMetricDefinition[]
  multiDay: boolean
  timeFiltered: boolean
}

/** One item per metric and day. */
export const metricsToItems = (
  response: QueryMetricsBucketedResponse | undefined,
  { catalogEntries, customMetrics, multiDay, timeFiltered }: MetricItemOptions,
): DataItem[] =>
  (response?.buckets ?? []).flatMap((bucket) =>
    Object.entries(bucket.metrics).map(([metric, stats]): DataItem => {
      const first = new Date(stats.first_time)
      const last = new Date(stats.last_time)
      const several = stats.count > 1
      const times = [first, ...(several ? [last] : [])].map((time) => formatTime(time, multiDay)).join(' – ')
      return {
        color: DATA_ITEM_COLORS.metric,
        detail: [times, valueText(stats, getMetricUnit(metric, customMetrics) ?? ''), measurementsText(stats)]
          .filter(Boolean)
          .join(' · '),
        end: several ? last : undefined,
        href: metricMeasurementsHref(metric, last, { toTheMinute: timeFiltered }),
        label: metricTitle(metric, catalogEntries, customMetrics),
        start: first,
        type: 'metric',
      }
    }),
  )
