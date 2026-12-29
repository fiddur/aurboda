import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { kotlinString } from './kotlin-source.ts'
import { metricLabelKotlin, metricsKotlin } from './metrics-kotlin.ts'
import { getMetricDisplayName, sumMetrics } from './schemas/common.ts'
import { builtinDashboardMetrics, underlyingDashboardMetrics } from './schemas/dashboard.ts'

describe('metricsKotlin', () => {
  const source = metricsKotlin()

  it('lists every built-in dashboard metric in order, with its display name', () => {
    const lines = source.split('\n').filter((line) => line.trim().startsWith('MetricLabel(metric ='))
    assert.deepEqual(
      lines.map((line) => line.trim()),
      builtinDashboardMetrics.map((metric) => `${metricLabelKotlin(metric, getMetricDisplayName(metric))},`),
    )
  })

  it('renders a metric with its label as Kotlin', () => {
    assert.ok(source.includes('    MetricLabel(metric = "steps", label = "Steps"),\n'))
    assert.ok(source.includes('val sumMetrics: Set<String> = setOf(\n    "steps",\n'))
  })

  it('lists every summed metric', () => {
    const block = source.slice(
      source.indexOf('val sumMetrics'),
      source.indexOf('val underlyingDashboardMetrics'),
    )
    const lines = block.split('\n').filter((line) => /^\s+"/.test(line))
    assert.deepEqual(
      lines.map((line) => line.trim()),
      sumMetrics.map((metric) => `"${metric}",`),
    )
  })

  it('maps every dashboard view of a metric to that metric', () => {
    assert.ok(
      source.includes(
        'val underlyingDashboardMetrics: Map<String, String> = mapOf(\n    "hrv_7day" to "hrv_rmssd",\n',
      ),
    )
    for (const [metric, underlying] of Object.entries(underlyingDashboardMetrics)) {
      assert.ok(source.includes(`    "${metric}" to "${underlying}",\n`))
    }
  })
})

describe('kotlinString', () => {
  it('escapes quotes, dollars and backslashes', () => {
    assert.equal(kotlinString('a "b" $c \\d'), '"a \\"b\\" \\$c \\\\d"')
  })
})
