import { kotlinString, listOf, mapOf, setOf } from './kotlin-source.ts'
import { getMetricDisplayName, sumMetrics } from './schemas/common.ts'
import { builtinDashboardMetrics, underlyingDashboardMetrics } from './schemas/dashboard.ts'

export const metricLabelKotlin = (metric: string, label: string): string =>
  `MetricLabel(metric = ${kotlinString(metric)}, label = ${kotlinString(label)})`

export const metricsKotlin = (): string =>
  `// Generated from packages/api-spec/src/schemas by pnpm generate. Do not edit.
package net.aurboda.api.metrics

data class MetricLabel(val metric: String, val label: String)

val builtinDashboardMetrics: List<MetricLabel> = ${listOf(
    builtinDashboardMetrics.map((metric) => metricLabelKotlin(metric, getMetricDisplayName(metric))),
  )}

val sumMetrics: Set<String> = ${setOf(sumMetrics.map(kotlinString))}

val underlyingDashboardMetrics: Map<String, String> = ${mapOf(
    Object.entries(underlyingDashboardMetrics).map(
      ([metric, underlying]) => `${kotlinString(metric)} to ${kotlinString(underlying)}`,
    ),
  )}
`
