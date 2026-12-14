import type { ImpactBucket } from '@aurboda/api-spec'

import { impactBucketLabel } from '@aurboda/api-spec'
import * as d3 from 'd3'
import { useEffect, useRef } from 'preact/hooks'

import type { BaselineData } from '../../state/api'

import { IMPACT_METRIC_COLORS } from '../../theme'
import {
  extraMetricColor,
  type ImpactAxisSide,
  impactAxisSides,
  IMPACT_METRICS,
  type ImpactExtra,
  type ImpactMetric,
} from './impactMetrics'
import './ImpactFigure.css'

export type ChartGroup = d3.Selection<SVGGElement, unknown, null, undefined>

export const paddedDomain = (values: (number | null)[]): [number, number] => {
  const present = values.filter((d): d is number => d !== null)
  if (present.length === 0) return [0, 100]
  const [lo, hi] = d3.extent(present) as [number, number]
  const padding = (hi - lo) * 0.3 || 10
  return [lo - padding, hi + padding]
}

const OUTER_AXIS_WIDTH = 45

const AXES: Record<ImpactMetric, { color: string; label: string }> = {
  hr: { color: IMPACT_METRIC_COLORS.hr, label: 'HR (bpm)' },
  hrv: { color: IMPACT_METRIC_COLORS.hrv, label: 'HRV (ms)' },
  stress: { color: IMPACT_METRIC_COLORS.stress, label: 'Stress' },
}

const drawAxis = (
  g: ChartGroup,
  y: d3.ScaleLinear<number, number>,
  metric: ImpactMetric,
  side: ImpactAxisSide,
  innerWidth: number,
) => {
  const { color, label } = AXES[metric]
  const at = side === 'left' ? 0 : side === 'right' ? innerWidth : innerWidth + OUTER_AXIS_WIDTH
  g.append('g')
    .attr('transform', `translate(${at},0)`)
    .call(side === 'left' ? d3.axisLeft(y).ticks(4) : d3.axisRight(y).ticks(4))
    .selectAll('text')
    .attr('fill', color)

  g.append('text')
    .attr('x', side === 'left' ? 10 : side === 'right' ? innerWidth - 10 : at + OUTER_AXIS_WIDTH - 5)
    .attr('y', -10)
    .attr('text-anchor', side === 'left' ? 'start' : 'end')
    .attr('fill', color)
    .attr('font-size', '12px')
    .text(label)
}

export const drawSeries = (
  g: ChartGroup,
  values: (number | null)[],
  x: d3.ScalePoint<number>,
  y: d3.ScaleLinear<number, number>,
  color: string,
  strokeWidth = 2,
  dash?: string,
) => {
  const line = d3
    .line<number | null>()
    .defined((d) => d !== null)
    .x((_, i) => x(i)!)
    .y((d) => y(d!))
    .curve(d3.curveMonotoneX)

  const path = g
    .append('path')
    .datum(values)
    .attr('fill', 'none')
    .attr('stroke', color)
    .attr('stroke-width', strokeWidth)
    .attr('d', line)
  if (dash) {
    path.attr('stroke-dasharray', dash)
    return
  }

  values.forEach((d, i) => {
    if (d !== null) {
      g.append('circle')
        .attr('cx', x(i)!)
        .attr('cy', y(d))
        .attr('r', 5)
        .attr('fill', color)
        .attr('stroke', 'var(--white)')
        .attr('stroke-width', 2)
    }
  })
}

const NO_EXTRAS: readonly ImpactExtra[] = []
const CONTROL_DASH = '6,4'

/**
 * HRV, heart rate, stress and any extras per bucket around the sessions, each on its own scale; the HRV
 * baseline when given, and each metric's control line, dashed, when `control` is.
 */
export function ImpactTimelineChart({
  timeline,
  baseline,
  metrics = IMPACT_METRICS,
  extras = NO_EXTRAS,
  control,
}: {
  timeline: ImpactBucket[]
  baseline?: BaselineData | null
  metrics?: readonly ImpactMetric[]
  extras?: readonly ImpactExtra[]
  control?: ImpactBucket[]
}) {
  // The effect depends on extras through this key: callers rebuild the array on every render.
  const extrasKey = extras.map((e) => e.metric).join(',')
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    if (!svgRef.current || !containerRef.current) return

    const containerWidth = containerRef.current.clientWidth
    const height = 200
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()

    const labels = timeline.map(impactBucketLabel)
    const duringIndex = timeline.findIndex((b) => b.phase === 'during')

    const series: Record<ImpactMetric, (number | null)[]> = {
      hr: timeline.map((b) => b.hr.mean),
      hrv: timeline.map((b) => b.hrv.mean),
      stress: timeline.map((b) => b.stress.mean),
    }
    const controlSeries = (mean: (b: ImpactBucket) => number | null): (number | null)[] =>
      control?.map(mean) ?? []
    const controls: Record<ImpactMetric, (number | null)[]> = {
      hr: controlSeries((b) => b.hr.mean),
      hrv: controlSeries((b) => b.hrv.mean),
      stress: controlSeries((b) => b.stress.mean),
    }
    const drawn = IMPACT_METRICS.filter((m) => metrics.includes(m) && series[m].some((d) => d !== null))
    const sides = impactAxisSides(drawn)

    const margin = {
      bottom: 40,
      left: 50,
      right: sides.stress === 'outer-right' ? 50 + OUTER_AXIS_WIDTH : 50,
      top: 30,
    }
    const width = containerWidth
    const innerWidth = width - margin.left - margin.right
    const innerHeight = height - margin.top - margin.bottom

    const g = svg
      .attr('width', width)
      .attr('height', height)
      .append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`)

    const x = d3
      .scalePoint<number>()
      .domain(timeline.map((_, i) => i))
      .range([0, innerWidth])

    const scale = (metric: ImpactMetric) =>
      d3
        .scaleLinear()
        .domain(paddedDomain([...series[metric], ...controls[metric]]))
        .range([innerHeight, 0])
    const scales: Record<ImpactMetric, d3.ScaleLinear<number, number>> = {
      hr: scale('hr'),
      hrv: scale('hrv'),
      stress: scale('stress'),
    }

    const hrvBaseline = baseline?.hrv.avg30day
    if (drawn.includes('hrv') && hrvBaseline != null) {
      g.append('line')
        .attr('x1', 0)
        .attr('y1', scales.hrv(hrvBaseline))
        .attr('x2', innerWidth)
        .attr('y2', scales.hrv(hrvBaseline))
        .attr('stroke', AXES.hrv.color)
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '4,4')
        .attr('opacity', 0.5)
    }

    for (const metric of drawn) {
      drawSeries(g, series[metric], x, scales[metric], AXES[metric].color)
      if (control) drawSeries(g, controls[metric], x, scales[metric], AXES[metric].color, 2, CONTROL_DASH)
    }
    extras.forEach(({ metric }, i) => {
      const extraMean = (b: ImpactBucket) => b.metrics?.[metric]?.mean ?? null
      const values = timeline.map(extraMean)
      if (!values.some((d) => d !== null)) return
      const controlValues = controlSeries(extraMean)
      const y = d3
        .scaleLinear()
        .domain(paddedDomain([...values, ...controlValues]))
        .range([innerHeight, 0])
      drawSeries(g, values, x, y, extraMetricColor(i))
      if (control) drawSeries(g, controlValues, x, y, extraMetricColor(i), 2, CONTROL_DASH)
    })

    if (duringIndex >= 0) {
      const zoneWidth = Math.min(60, x.step())
      g.append('rect')
        .attr('x', x(duringIndex)! - zoneWidth / 2)
        .attr('y', 0)
        .attr('width', zoneWidth)
        .attr('height', innerHeight)
        .attr('fill', 'var(--blue-500)')
        .attr('fill-opacity', 0.1)
    }

    g.append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(d3.axisBottom(x).tickFormat((_, i) => labels[i]))
      .selectAll('text')
      .attr('fill', 'currentColor')

    for (const metric of drawn) {
      const side = sides[metric]
      if (side) drawAxis(g, scales[metric], metric, side, innerWidth)
    }
  }, [timeline, baseline, metrics, extrasKey, control])

  return (
    <div ref={containerRef} class="impact-chart-container">
      <svg ref={svgRef} />
    </div>
  )
}
