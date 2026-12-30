import { formatPercentChange } from '@aurboda/api-spec'
import * as d3 from 'd3'
import { useEffect, useRef } from 'preact/hooks'

import { renderTimeAxis, renderYearBreaks, type TimeAxisLayout, timeAxisLayout } from './time-axis'
import './TrendLineChart.css'
import { useMeasuredWidth } from './useMeasuredWidth'

export interface LineSeriesData {
  name: string
  color: string
  data: { date: string; value: number }[]
}

export interface TrendLineChartProps {
  /** Data points to render — must have at least 2 entries. */
  data: { date: string; value: number }[]
  color: string
  /** Chart height in pixels (default 200). */
  height?: number
  /** Fixed width in pixels. When omitted the chart reads the container width. */
  width?: number
  /** Compact mode — hides tooltip crosshair and grid lines (for widgets). */
  compact?: boolean
  /** Multiple named series — renders overlaid lines. Overrides data/color when present. */
  multiSeries?: LineSeriesData[]
  /** With `multiSeries`: lines only, without the filled area under each, which many series turn to mud. */
  linesOnly?: boolean
  /**
   * Fixed x-axis domain [start, end]. When set, the axis spans this range
   * regardless of the data extent (e.g. a challenge's full timespan even when
   * buckets only cover the start). Falls back to the data extent when omitted.
   */
  xDomain?: [Date, Date]
  /** With `multiSeries`: the values are changes in percent, signed, with a line at 0 that the areas start from. */
  percentChange?: boolean
}

const formatValue = (value: number): string => value.toFixed(1)

interface ParsedPoint {
  date: Date
  value: number
}

const buildTooltipFormat = (extent: [Date, Date]) =>
  extent[1].getFullYear() - extent[0].getFullYear() >= 1
    ? d3.timeFormat("%b %d, '%y")
    : d3.timeFormat('%b %d')

function renderAxes(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  x: d3.ScaleTime<number, number>,
  y: d3.ScaleLinear<number, number>,
  innerHeight: number,
  axis: TimeAxisLayout,
  percentChange = false,
) {
  renderTimeAxis(g, x, innerHeight, axis)
  const yAxis = d3.axisLeft(y).ticks(5)
  if (percentChange) yAxis.tickFormat((v) => formatPercentChange(Number(v)))
  g.append('g').call(yAxis).selectAll('text').attr('font-size', '11px')
}

function renderGrid(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  y: d3.ScaleLinear<number, number>,
  innerWidth: number,
) {
  g.append('g')
    .attr('class', 'grid')
    .call(
      d3
        .axisLeft(y)
        .tickSize(-innerWidth)
        .tickFormat(() => ''),
    )
    .selectAll('line')
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.15)
    .attr('stroke-dasharray', '3,3')
}

function renderZeroLine(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  y: d3.ScaleLinear<number, number>,
  innerWidth: number,
) {
  g.append('line')
    .attr('class', 'zero-line')
    .attr('x2', innerWidth)
    .attr('y1', y(0))
    .attr('y2', y(0))
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.5)
}

function renderAreaAndLine(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  parsedData: ParsedPoint[],
  x: d3.ScaleTime<number, number>,
  y: d3.ScaleLinear<number, number>,
  areaBase: number,
  color: string,
  withArea = true,
) {
  if (withArea) {
    const area = d3
      .area<ParsedPoint>()
      .x((d) => x(d.date))
      .y0(areaBase)
      .y1((d) => y(d.value))
      .curve(d3.curveMonotoneX)

    g.append('path').datum(parsedData).attr('fill', color).attr('fill-opacity', 0.2).attr('d', area)
  }

  const line = d3
    .line<ParsedPoint>()
    .x((d) => x(d.date))
    .y((d) => y(d.value))
    .curve(d3.curveMonotoneX)

  g.append('path')
    .datum(parsedData)
    .attr('fill', 'none')
    .attr('stroke', color)
    .attr('stroke-width', 2)
    .attr('d', line)
}

function renderDots(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  parsedData: ParsedPoint[],
  x: d3.ScaleTime<number, number>,
  y: d3.ScaleLinear<number, number>,
  color: string,
) {
  g.selectAll('.dot')
    .data(parsedData.filter((_, i) => i % 7 === 0 || i === parsedData.length - 1))
    .join('circle')
    .attr('class', 'dot')
    .attr('cx', (d) => x(d.date))
    .attr('cy', (d) => y(d.value))
    .attr('r', 3)
    .attr('fill', color)
}

function renderMultiSeries(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  series: LineSeriesData[],
  innerWidth: number,
  innerHeight: number,
  compact: boolean,
  dateDomain: [Date, Date],
  axis: TimeAxisLayout,
  linesOnly: boolean,
  percentChange: boolean,
): {
  x: d3.ScaleTime<number, number>
  y: d3.ScaleLinear<number, number>
  parsedSeries: { name: string; color: string; data: ParsedPoint[] }[]
  tooltipFormat: (date: Date) => string
  format: (value: number) => string
} | null {
  const allPoints = series.flatMap((s) => s.data.map((d) => ({ date: new Date(d.date), value: d.value })))
  if (allPoints.length < 2) return null

  const x = d3.scaleTime().domain(dateDomain).range([0, innerWidth])

  const yExtent = d3.extent(allPoints, (d) => d.value) as [number, number]
  const yRange = yExtent[1] - yExtent[0]
  const yPadding = yRange * 0.1 || 1
  const yMin = yExtent[0] >= 0 ? Math.max(0, yExtent[0] - yPadding) : yExtent[0] - yPadding
  const y = d3
    .scaleLinear()
    .domain([yMin, yExtent[1] + yPadding])
    .nice()
    .range([innerHeight, 0])

  if (!compact) renderGrid(g, y, innerWidth)
  if (percentChange) renderZeroLine(g, y, innerWidth)
  renderYearBreaks(g, x, innerHeight, axis)

  const parsedSeries = series.map((s) => ({
    color: s.color,
    data: s.data.map((d) => ({ date: new Date(d.date), value: d.value })),
    name: s.name,
  }))

  for (const s of parsedSeries) {
    if (s.data.length < 2) continue
    renderAreaAndLine(g, s.data, x, y, percentChange ? y(0) : innerHeight, s.color, !linesOnly)
  }

  renderAxes(g, x, y, innerHeight, axis, percentChange)

  return {
    format: percentChange ? formatPercentChange : formatValue,
    parsedSeries,
    tooltipFormat: buildTooltipFormat(dateDomain),
    x,
    y,
  }
}

function attachTooltip(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  parsedData: ParsedPoint[],
  x: d3.ScaleTime<number, number>,
  y: d3.ScaleLinear<number, number>,
  innerWidth: number,
  innerHeight: number,
  color: string,
  container: HTMLDivElement,
  tooltip: HTMLDivElement,
  margin: { top: number; left: number },
  tooltipFormat: (date: Date) => string,
) {
  const crosshair = g
    .append('line')
    .attr('y1', 0)
    .attr('y2', innerHeight)
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.4)
    .attr('stroke-dasharray', '4 3')
    .attr('pointer-events', 'none')
    .style('display', 'none')

  const highlightDot = g
    .append('circle')
    .attr('r', 4)
    .attr('fill', color)
    .attr('stroke', 'var(--white)')
    .attr('stroke-width', 2)
    .attr('pointer-events', 'none')
    .style('display', 'none')

  const bisector = d3.bisector<ParsedPoint, Date>((d) => d.date).left

  g.append('rect')
    .attr('width', innerWidth)
    .attr('height', innerHeight)
    .attr('fill', 'transparent')
    .attr('pointer-events', 'all')
    .on('mousemove', (event: MouseEvent) => {
      const [mx] = d3.pointer(event)
      const dateAtMouse = x.invert(mx)
      const idx = bisector(parsedData, dateAtMouse, 1)
      const d0 = parsedData[idx - 1]
      const d1 = parsedData[idx]
      if (!d0) return
      const nearest =
        d1 && dateAtMouse.getTime() - d0.date.getTime() > d1.date.getTime() - dateAtMouse.getTime() ? d1 : d0
      const cx = x(nearest.date)
      const cy = y(nearest.value)

      crosshair.attr('x1', cx).attr('x2', cx).style('display', null)
      highlightDot.attr('cx', cx).attr('cy', cy).style('display', null)

      const dateLabel = tooltipFormat(nearest.date)
      tooltip.textContent = `${dateLabel}: ${formatValue(nearest.value)}`
      tooltip.style.display = 'block'

      const containerRect = container.getBoundingClientRect()
      const tooltipX = mx + margin.left
      const tooltipWidth = tooltip.offsetWidth
      const left =
        tooltipX + tooltipWidth + 12 > containerRect.width ? tooltipX - tooltipWidth - 12 : tooltipX + 12
      tooltip.style.left = `${left}px`
      tooltip.style.top = `${margin.top + 8}px`
    })
    .on('mouseleave', () => {
      crosshair.style('display', 'none')
      highlightDot.style('display', 'none')
      tooltip.style.display = 'none'
    })
}

function attachMultiSeriesTooltip(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  parsedSeries: { name: string; color: string; data: ParsedPoint[] }[],
  x: d3.ScaleTime<number, number>,
  y: d3.ScaleLinear<number, number>,
  innerWidth: number,
  innerHeight: number,
  container: HTMLDivElement,
  tooltip: HTMLDivElement,
  margin: { top: number; left: number },
  tooltipFormat: (date: Date) => string,
  format: (value: number) => string,
) {
  const crosshair = g
    .append('line')
    .attr('y1', 0)
    .attr('y2', innerHeight)
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.4)
    .attr('stroke-dasharray', '4 3')
    .attr('pointer-events', 'none')
    .style('display', 'none')

  const dots = parsedSeries.map((s) =>
    g
      .append('circle')
      .attr('r', 4)
      .attr('fill', s.color)
      .attr('stroke', 'var(--white)')
      .attr('stroke-width', 2)
      .attr('pointer-events', 'none')
      .style('display', 'none'),
  )

  const bisector = d3.bisector<ParsedPoint, Date>((d) => d.date).left

  g.append('rect')
    .attr('width', innerWidth)
    .attr('height', innerHeight)
    .attr('fill', 'transparent')
    .attr('pointer-events', 'all')
    .on('mousemove', (event: MouseEvent) => {
      const [mx] = d3.pointer(event)
      const dateAtMouse = x.invert(mx)

      crosshair.attr('x1', mx).attr('x2', mx).style('display', null)

      const lines: string[] = []
      let dateLabel = ''

      for (let i = 0; i < parsedSeries.length; i++) {
        const s = parsedSeries[i]
        if (s.data.length === 0) continue
        const idx = bisector(s.data, dateAtMouse, 1)
        const d0 = s.data[idx - 1]
        const d1 = s.data[idx]
        if (!d0) continue
        const nearest =
          d1 && dateAtMouse.getTime() - d0.date.getTime() > d1.date.getTime() - dateAtMouse.getTime()
            ? d1
            : d0

        if (!dateLabel) dateLabel = tooltipFormat(nearest.date)

        const cx = x(nearest.date)
        const cy = y(nearest.value)
        dots[i].attr('cx', cx).attr('cy', cy).style('display', null)

        lines.push(`${s.name}: ${format(nearest.value)}`)
      }

      // Build with text nodes, not innerHTML: series names can be untrusted,
      // federated data (e.g. a remote challenge member's display_name), so this
      // must not become an HTML-injection sink.
      tooltip.replaceChildren()
      const heading = document.createElement('strong')
      heading.textContent = dateLabel
      tooltip.append(heading)
      for (const line of lines) {
        tooltip.append(document.createElement('br'), document.createTextNode(line))
      }
      tooltip.style.display = 'block'

      const containerRect = container.getBoundingClientRect()
      const tooltipX = mx + margin.left
      const tooltipWidth = tooltip.offsetWidth
      const left =
        tooltipX + tooltipWidth + 12 > containerRect.width ? tooltipX - tooltipWidth - 12 : tooltipX + 12
      tooltip.style.left = `${left}px`
      tooltip.style.top = `${margin.top + 8}px`
    })
    .on('mouseleave', () => {
      crosshair.style('display', 'none')
      for (const dot of dots) dot.style('display', 'none')
      tooltip.style.display = 'none'
    })
}

function renderSingleSeries(
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined>,
  data: { date: string; value: number }[],
  color: string,
  innerWidth: number,
  innerHeight: number,
  margin: { top: number; bottom: number; left: number; right: number },
  compact: boolean,
  container: HTMLDivElement,
  tooltip: HTMLDivElement | null,
  dateDomain: [Date, Date],
  axis: TimeAxisLayout,
) {
  const parsedData: ParsedPoint[] = data.map((d) => ({ date: new Date(d.date), value: d.value }))
  if (parsedData.length < 2) return

  const x = d3.scaleTime().domain(dateDomain).range([0, innerWidth])

  const yExtent = d3.extent(parsedData, (d) => d.value) as [number, number]
  const yRange = yExtent[1] - yExtent[0]
  const yPadding = yRange * 0.1 || 1
  const yMin = yExtent[0] >= 0 ? Math.max(0, yExtent[0] - yPadding) : yExtent[0] - yPadding
  const y = d3
    .scaleLinear()
    .domain([yMin, yExtent[1] + yPadding])
    .nice()
    .range([innerHeight, 0])

  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`)

  if (!compact) renderGrid(g, y, innerWidth)
  renderYearBreaks(g, x, innerHeight, axis)
  renderAreaAndLine(g, parsedData, x, y, innerHeight, color)
  if (!compact) renderDots(g, parsedData, x, y, color)
  renderAxes(g, x, y, innerHeight, axis)

  if (!compact && tooltip) {
    attachTooltip(
      g,
      parsedData,
      x,
      y,
      innerWidth,
      innerHeight,
      color,
      container,
      tooltip,
      margin,
      buildTooltipFormat(dateDomain),
    )
  }
}

export function TrendLineChart({
  data,
  color,
  height = 200,
  width,
  compact = false,
  multiSeries,
  linesOnly = false,
  xDomain,
  percentChange = false,
}: TrendLineChartProps) {
  const { element: container, ref: containerRef, width: measuredWidth } = useMeasuredWidth<HTMLDivElement>()
  const svgRef = useRef<SVGSVGElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)

  const effectiveData = multiSeries ? (multiSeries[0]?.data ?? []) : data

  // Keyed on epoch values: callers commonly build `xDomain` inline, and a fresh
  // tuple per render must not force a full redraw.
  const xDomainStartMs = xDomain?.[0].getTime()
  const xDomainEndMs = xDomain?.[1].getTime()

  useEffect(() => {
    if (!svgRef.current || !container) return

    const domain: [Date, Date] | undefined =
      xDomainStartMs !== undefined && xDomainEndMs !== undefined
        ? [new Date(xDomainStartMs), new Date(xDomainEndMs)]
        : undefined
    const chartWidth = width ?? measuredWidth
    const chartHeight = height

    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()
    svg.attr('width', chartWidth).attr('height', chartHeight)

    const series = multiSeries && multiSeries.length > 0 ? multiSeries : null
    const points = series ? series.flatMap((s) => s.data) : data
    if (points.length < 2) return
    const dateDomain = domain ?? (d3.extent(points, (d) => new Date(d.date)) as [Date, Date])

    const sideMargin = { left: 50, right: 20, top: 20 }
    const innerWidth = chartWidth - sideMargin.left - sideMargin.right
    const axis = timeAxisLayout(dateDomain, innerWidth)
    const margin = { ...sideMargin, bottom: axis.bottomMargin }
    const innerHeight = chartHeight - margin.top - margin.bottom

    if (series) {
      const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`)
      const result = renderMultiSeries(
        g,
        series,
        innerWidth,
        innerHeight,
        compact,
        dateDomain,
        axis,
        linesOnly,
        percentChange,
      )

      if (!compact && tooltipRef.current && result) {
        attachMultiSeriesTooltip(
          g,
          result.parsedSeries,
          result.x,
          result.y,
          innerWidth,
          innerHeight,
          container,
          tooltipRef.current,
          margin,
          result.tooltipFormat,
          result.format,
        )
      }
    } else {
      renderSingleSeries(
        svg,
        data,
        color,
        innerWidth,
        innerHeight,
        margin,
        compact,
        container,
        tooltipRef.current,
        dateDomain,
        axis,
      )
    }
  }, [
    data,
    color,
    height,
    width,
    measuredWidth,
    container,
    compact,
    multiSeries,
    linesOnly,
    percentChange,
    xDomainStartMs,
    xDomainEndMs,
  ])

  if (effectiveData.length < 2) {
    return <div class="trend-line-chart-placeholder">Insufficient data for chart</div>
  }

  return (
    <div ref={containerRef} class="trend-line-chart-container">
      <svg ref={svgRef} />
      {!compact && <div class="trend-line-chart-tooltip" ref={tooltipRef} />}
    </div>
  )
}
