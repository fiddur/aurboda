import {
  builtInMetricGroupOf,
  type CustomMetricDefinition,
  isComputedMetric,
  isValidMetric,
  type Measurement,
  metricDerivedFrom,
  type MetricList,
  type MetricListEntry,
  metricTitle,
  metricUnits,
  namedMetricListGroups,
  type StoredMetricCatalog,
  validMetrics,
} from '@aurboda/api-spec'

import type { MetricEnds } from '../db/index.ts'

import { energySourcesFor, getMetricEnds, getSourceFilter, getStoredMetricNames } from '../db/index.ts'
import { getCustomMetrics } from './custom-metrics.ts'
import { getCatalogMetric, loadMetricCatalog } from './metric-catalog.ts'

export const measurementId = (metric: string, time: Date, source: string): string =>
  `${time.toISOString()}|${metric}|${source}`

export const toMeasurement = (
  metric: string,
  { source, time, value }: { source: string; time: Date; value: number },
): Measurement => ({ id: measurementId(metric, time, source), source, time: time.toISOString(), value })

const definitionOf = (
  name: string,
  custom: CustomMetricDefinition | undefined,
  catalog: StoredMetricCatalog,
  ends: MetricEnds | undefined,
): Pick<MetricListEntry, 'description' | 'group' | 'origin' | 'unit'> => {
  if (isValidMetric(name)) {
    return { group: builtInMetricGroupOf[name], origin: 'built_in', unit: metricUnits[name] }
  }
  if (custom) {
    return {
      ...(custom.description ? { description: custom.description } : {}),
      group: getCatalogMetric(catalog, name)?.group ?? 'own',
      origin: 'custom',
      unit: custom.unit,
    }
  }
  return { group: 'no_definition', origin: 'no_definition', unit: ends?.unit ?? '' }
}

/** Every built-in metric, every custom one, and every name in `ends` that is neither. */
export const buildMetricList = (
  customMetrics: CustomMetricDefinition[],
  ends: ReadonlyMap<string, MetricEnds>,
  catalog: StoredMetricCatalog,
): MetricList => {
  const custom = new Map(customMetrics.map((metric) => [metric.name, metric]))
  const names = [...new Set([...validMetrics, ...custom.keys(), ...ends.keys()])]
  const metrics = names.map((name): MetricListEntry => {
    const derivedFrom = metricDerivedFrom(name)
    const metricEnds = derivedFrom ? undefined : ends.get(name)
    return {
      ...definitionOf(name, custom.get(name), catalog, metricEnds),
      calculated: isComputedMetric(name),
      ...(derivedFrom ? { derived_from: derivedFrom } : {}),
      display_name: metricTitle(name, catalog.entries, customMetrics),
      ...(metricEnds
        ? { first_time: metricEnds.first_time.toISOString(), latest: toMeasurement(name, metricEnds) }
        : {}),
      name,
    }
  })
  const groups = namedMetricListGroups(catalog.groups).filter(({ key }) =>
    metrics.some((metric) => metric.group === key),
  )
  const order = new Map(groups.map(({ key }, index) => [key, index]))
  return {
    groups,
    metrics: metrics.toSorted(
      (a, b) =>
        order.get(a.group)! - order.get(b.group)! ||
        a.display_name.localeCompare(b.display_name) ||
        a.name.localeCompare(b.name),
    ),
  }
}

export const listMetrics = async (
  user: string,
  catalog: StoredMetricCatalog = loadMetricCatalog(),
): Promise<MetricList> => {
  const [customMetrics, stored] = await Promise.all([getCustomMetrics(user), getStoredMetricNames(user)])
  const energySources = await energySourcesFor(user, stored)
  const ends = await getMetricEnds(
    user,
    stored
      .filter((metric) => !metricDerivedFrom(metric))
      .map((metric) => ({ metric, sources: getSourceFilter(metric, energySources) })),
  )
  return buildMetricList(customMetrics, ends, catalog)
}
