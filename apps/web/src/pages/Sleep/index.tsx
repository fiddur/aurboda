import type { MetricType, SleepDebt, SleepDebtDay } from '@aurboda/api-spec'

import { getMetricBetter } from '@aurboda/api-spec'
import { signal } from '@preact/signals'
import { useQuery } from '@tanstack/react-query'
import * as d3 from 'd3'
import { endOfDay, formatISO, startOfDay, subDays } from 'date-fns'
import { useEffect, useRef } from 'preact/hooks'

import { formatMinutesAsHM } from '../../components/charts/sleep-utils'
import { formatDebt, hasNights, SEVERITY_LABELS } from '../../components/widgets/sleepDebt'
import { TrendIndicator } from '../../components/widgets/TrendIndicator'
import {
  fetchActivities,
  fetchPeriodSummary,
  fetchSleepDebt,
  fetchSleepScores,
  type Activity,
} from '../../state/api'
import { SLEEP_DEBT_COLORS, SLEEP_DURATION_COLORS, SLEEP_SCORE_COLOR } from '../../theme'
import { sleepCardValues } from './cardValues'
import { getSleepScoreEmptyState } from './emptyState'
import './style.css'

const daysBack = signal(30)

function SleepScoreChart({
  data,
  hasSleepSessions,
  height = 200,
}: {
  data: [Date, number][]
  hasSleepSessions: boolean
  height?: number
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    if (!svgRef.current || !containerRef.current || data.length < 2) return

    const containerWidth = containerRef.current.clientWidth
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()

    const margin = { bottom: 40, left: 45, right: 20, top: 20 }
    const width = containerWidth
    const innerWidth = width - margin.left - margin.right
    const innerHeight = height - margin.top - margin.bottom

    const x = d3
      .scaleTime()
      .domain(d3.extent(data, (d) => d[0]) as [Date, Date])
      .range([0, innerWidth])

    const yMin = Math.max(0, (d3.min(data, (d) => d[1]) ?? 0) - 10)
    const yMax = 100
    const y = d3.scaleLinear().domain([yMin, yMax]).range([innerHeight, 0])

    const g = svg
      .attr('width', width)
      .attr('height', height)
      .append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`)

    const gradient = svg
      .append('defs')
      .append('linearGradient')
      .attr('id', 'sleep-gradient')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '0%')
      .attr('y2', '100%')

    gradient
      .append('stop')
      .attr('offset', '0%')
      .attr('stop-color', SLEEP_SCORE_COLOR)
      .attr('stop-opacity', 0.3)
    gradient
      .append('stop')
      .attr('offset', '100%')
      .attr('stop-color', SLEEP_SCORE_COLOR)
      .attr('stop-opacity', 0.05)

    const area = d3
      .area<[Date, number]>()
      .x((d) => x(d[0]))
      .y0(innerHeight)
      .y1((d) => y(d[1]))
      .curve(d3.curveMonotoneX)

    g.append('path').datum(data).attr('fill', 'url(#sleep-gradient)').attr('d', area)

    const line = d3
      .line<[Date, number]>()
      .x((d) => x(d[0]))
      .y((d) => y(d[1]))
      .curve(d3.curveMonotoneX)

    g.append('path')
      .datum(data)
      .attr('fill', 'none')
      .attr('stroke', SLEEP_SCORE_COLOR)
      .attr('stroke-width', 2)
      .attr('d', line)

    g.selectAll('.point')
      .data(data)
      .enter()
      .append('circle')
      .attr('class', 'point')
      .attr('cx', (d) => x(d[0]))
      .attr('cy', (d) => y(d[1]))
      .attr('r', 3)
      .attr('fill', SLEEP_SCORE_COLOR)
      .attr('stroke', 'var(--white)')
      .attr('stroke-width', 1)

    const avgScore = d3.mean(data, (d) => d[1])
    if (avgScore !== undefined) {
      g.append('line')
        .attr('x1', 0)
        .attr('y1', y(avgScore))
        .attr('x2', innerWidth)
        .attr('y2', y(avgScore))
        .attr('stroke', 'var(--slate-400)')
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '4,4')

      g.append('text')
        .attr('x', innerWidth - 5)
        .attr('y', y(avgScore) - 5)
        .attr('text-anchor', 'end')
        .attr('fill', 'var(--slate-500)')
        .attr('font-size', '11px')
        .text(`Avg: ${avgScore.toFixed(0)}`)
    }

    g.append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(
        d3
          .axisBottom(x)
          .ticks(6)
          .tickFormat((d) => d3.timeFormat('%b %d')(d as Date)),
      )
      .selectAll('text')
      .attr('fill', 'currentColor')

    g.append('g').call(d3.axisLeft(y).ticks(5)).selectAll('text').attr('fill', 'currentColor')

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', -35)
      .attr('x', -innerHeight / 2)
      .attr('text-anchor', 'middle')
      .attr('fill', 'currentColor')
      .attr('font-size', '12px')
      .text('Sleep Score')
  }, [data, height])

  const emptyState = getSleepScoreEmptyState(data.length, hasSleepSessions)
  if (emptyState) {
    return (
      <div class="chart-placeholder">
        {emptyState.message}
        {emptyState.linkHref && (
          <>
            {' '}
            <a href={emptyState.linkHref}>{emptyState.linkLabel}</a>.
          </>
        )}
      </div>
    )
  }

  return (
    <div ref={containerRef} class="chart-container">
      <svg ref={svgRef} />
    </div>
  )
}

function SleepDurationChart({ sleepSessions, height = 180 }: { sleepSessions: Activity[]; height?: number }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    if (!svgRef.current || !containerRef.current || sleepSessions.length < 2) return

    const durationData = sleepSessions
      .filter((s) => s.end_time)
      .map((s) => ({
        date: s.start_time,
        hours: (s.duration ?? (s.end_time!.getTime() - s.start_time.getTime()) / 60000) / 60,
      }))
      .sort((a, b) => a.date.getTime() - b.date.getTime())

    const containerWidth = containerRef.current.clientWidth
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()

    const margin = { bottom: 40, left: 45, right: 20, top: 20 }
    const width = containerWidth
    const innerWidth = width - margin.left - margin.right
    const innerHeight = height - margin.top - margin.bottom

    const x = d3
      .scaleBand()
      .domain(durationData.map((d) => d.date.toISOString()))
      .range([0, innerWidth])
      .padding(0.2)

    const yMax = Math.max(10, d3.max(durationData, (d) => d.hours) ?? 10)
    const y = d3.scaleLinear().domain([0, yMax]).range([innerHeight, 0])

    const g = svg
      .attr('width', width)
      .attr('height', height)
      .append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`)

    // Target zone (7-9 hours)
    g.append('rect')
      .attr('x', 0)
      .attr('y', y(9))
      .attr('width', innerWidth)
      .attr('height', y(7) - y(9))
      .attr('fill', SLEEP_DURATION_COLORS.optimal)
      .attr('fill-opacity', 0.1)

    g.selectAll('.bar')
      .data(durationData)
      .enter()
      .append('rect')
      .attr('class', 'bar')
      .attr('x', (d) => x(d.date.toISOString())!)
      .attr('y', (d) => y(d.hours))
      .attr('width', x.bandwidth())
      .attr('height', (d) => innerHeight - y(d.hours))
      .attr('fill', (d) =>
        d.hours >= 7 && d.hours <= 9
          ? SLEEP_DURATION_COLORS.optimal
          : d.hours < 6
            ? SLEEP_DURATION_COLORS.short
            : SLEEP_DURATION_COLORS.near,
      )
      .attr('rx', 2)

    const avgDuration = d3.mean(durationData, (d) => d.hours)
    if (avgDuration !== undefined) {
      g.append('line')
        .attr('x1', 0)
        .attr('y1', y(avgDuration))
        .attr('x2', innerWidth)
        .attr('y2', y(avgDuration))
        .attr('stroke', 'var(--slate-500)')
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '4,4')

      g.append('text')
        .attr('x', innerWidth - 5)
        .attr('y', y(avgDuration) - 5)
        .attr('text-anchor', 'end')
        .attr('fill', 'var(--slate-500)')
        .attr('font-size', '11px')
        .text(`Avg: ${avgDuration.toFixed(1)}h`)
    }

    const tickValues = durationData
      .filter((_, i) => i % Math.ceil(durationData.length / 8) === 0)
      .map((d) => d.date.toISOString())

    g.append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(
        d3
          .axisBottom(x)
          .tickValues(tickValues)
          .tickFormat((d) => d3.timeFormat('%b %d')(new Date(d))),
      )
      .selectAll('text')
      .attr('fill', 'currentColor')

    g.append('g').call(d3.axisLeft(y).ticks(5)).selectAll('text').attr('fill', 'currentColor')

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', -35)
      .attr('x', -innerHeight / 2)
      .attr('text-anchor', 'middle')
      .attr('fill', 'currentColor')
      .attr('font-size', '12px')
      .text('Hours')
  }, [sleepSessions, height])

  if (sleepSessions.length < 2) {
    return <div class="chart-placeholder">Not enough sleep data to display chart</div>
  }

  return (
    <div ref={containerRef} class="chart-container">
      <svg ref={svgRef} />
    </div>
  )
}

function SleepDebtChart({
  days,
  needMinutes,
  height = 180,
}: {
  days: SleepDebtDay[]
  needMinutes: number
  height?: number
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    if (!svgRef.current || !containerRef.current || days.length < 2) return

    const containerWidth = containerRef.current.clientWidth
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()

    const margin = { bottom: 40, left: 45, right: 20, top: 20 }
    const width = containerWidth
    const innerWidth = width - margin.left - margin.right
    const innerHeight = height - margin.top - margin.bottom

    const x = d3
      .scaleBand()
      .domain(days.map((d) => d.date))
      .range([0, innerWidth])
      .padding(0.2)

    const hours = (minutes: number) => minutes / 60
    const yMax = Math.max(hours(needMinutes), d3.max(days, (d) => hours(d.debt_minutes)) ?? 0)
    const y = d3.scaleLinear().domain([0, yMax]).nice().range([innerHeight, 0])

    const g = svg
      .attr('width', width)
      .attr('height', height)
      .append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`)

    g.selectAll('.bar')
      .data(days)
      .enter()
      .append('rect')
      .attr('class', 'bar')
      .attr('x', (d) => x(d.date)!)
      .attr('y', (d) => y(hours(d.debt_minutes)))
      .attr('width', x.bandwidth())
      .attr('height', (d) => innerHeight - y(hours(d.debt_minutes)))
      .attr('fill', (d) => SLEEP_DEBT_COLORS[d.severity])
      .attr('fill-opacity', (d) => (d.slept_minutes === null ? 0.4 : 1))
      .attr('rx', 2)
      .append('title')
      .text(
        (d) =>
          `${d.date}: ${formatDebt(d.debt_minutes)} debt, ${d.slept_minutes === null ? 'no night recorded' : `slept ${formatMinutesAsHM(d.slept_minutes)}`}`,
      )

    g.append('line')
      .attr('x1', 0)
      .attr('y1', y(hours(needMinutes)))
      .attr('x2', innerWidth)
      .attr('y2', y(hours(needMinutes)))
      .attr('stroke', 'var(--slate-500)')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '4,4')

    g.append('text')
      .attr('x', innerWidth - 5)
      .attr('y', y(hours(needMinutes)) - 5)
      .attr('text-anchor', 'end')
      .attr('fill', 'var(--slate-500)')
      .attr('font-size', '11px')
      .text('One night')

    const tickValues = days.filter((_, i) => i % Math.ceil(days.length / 8) === 0).map((d) => d.date)

    g.append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(
        d3
          .axisBottom(x)
          .tickValues(tickValues)
          .tickFormat((d) => d3.timeFormat('%b %d')(new Date(`${d}T12:00:00`))),
      )
      .selectAll('text')
      .attr('fill', 'currentColor')

    g.append('g').call(d3.axisLeft(y).ticks(5)).selectAll('text').attr('fill', 'currentColor')

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('y', -35)
      .attr('x', -innerHeight / 2)
      .attr('text-anchor', 'middle')
      .attr('fill', 'currentColor')
      .attr('font-size', '12px')
      .text('Debt (hours)')
  }, [days, needMinutes, height])

  if (days.length < 2) {
    return <div class="chart-placeholder">Not enough sleep data to display chart</div>
  }

  return (
    <div ref={containerRef} class="chart-container">
      <svg ref={svgRef} />
    </div>
  )
}

function SleepDebtSection({ debt }: { debt: SleepDebt | undefined }) {
  if (!debt) return null
  if (!hasNights(debt)) {
    return (
      <section class="chart-section">
        <h2>Sleep Debt</h2>
        <div class="chart-placeholder">No nights recorded in this period.</div>
      </section>
    )
  }
  return (
    <section class="chart-section">
      <h2>Sleep Debt</h2>
      <div class="stats-grid">
        <StatCard
          label="Current debt"
          value={formatDebt(debt.debt_minutes)}
          description="After the last night"
        />
        <div class="stat-card">
          <div class="stat-label">Severity</div>
          <div class="stat-value">
            <span class="sleep-debt-severity" style={{ background: SLEEP_DEBT_COLORS[debt.severity] }}>
              {SEVERITY_LABELS[debt.severity]}
            </span>
          </div>
          <div class="stat-description">Debt against one night's need</div>
        </div>
        <StatCard
          label="Sleep need"
          value={formatMinutesAsHM(debt.sleep_need_minutes)}
          description="Per night"
        />
      </div>
      <p class="sleep-debt-explainer">
        Each night the debt grows by what you slept less than your need and shrinks by what you slept more,
        and 15 % of it fades every day. Naps over 20 minutes count at half. A night without data only fades
        the debt. Change your sleep need in <a href="/settings">Settings</a>.
      </p>
      <SleepDebtChart days={debt.days} needMinutes={debt.sleep_need_minutes} />
    </section>
  )
}

function StatCard({
  label,
  value,
  unit,
  trend,
  metric,
  description,
}: {
  label: string
  value: number | string | null
  unit?: string
  trend?: number | null
  metric?: MetricType
  description?: string
}) {
  return (
    <div class="stat-card">
      <div class="stat-label">{label}</div>
      <div class="stat-value">
        {value !== null ? (
          <>
            {typeof value === 'number' ? value.toFixed(1) : value}
            {unit && <span class="stat-unit">{unit}</span>}
          </>
        ) : (
          <span class="no-data">No data</span>
        )}
      </div>
      {trend !== null && trend !== undefined && (
        <div class="stat-trend">
          <TrendIndicator value={trend} better={metric && getMetricBetter(metric)} />
        </div>
      )}
      {description && <div class="stat-description">{description}</div>}
    </div>
  )
}

// eslint-disable-next-line complexity -- TODO: refactor
export function Sleep() {
  const end = endOfDay(new Date())
  const start = startOfDay(subDays(new Date(), daysBack.value))

  const sleepScoresQuery = useQuery({
    meta: { kept_as: ['sleepScores', daysBack.value] },
    queryFn: () => fetchSleepScores(start, end),
    queryKey: ['sleepScores', formatISO(start, { representation: 'date' }), daysBack.value],
    staleTime: 5 * 60 * 1000,
  })

  const periodSummaryQuery = useQuery({
    meta: { kept_as: ['sleepPeriodSummary', daysBack.value] },
    queryFn: () =>
      fetchPeriodSummary(start, end, [
        'sleep_score',
        'sleep_efficiency',
        'sleep_latency',
        'sleep_restfulness',
        'sleep_timing',
        'sleep_deep_score',
        'sleep_rem_score',
        'sleep_total_score',
      ]),
    queryKey: ['sleepPeriodSummary', formatISO(start, { representation: 'date' }), daysBack.value],
    staleTime: 5 * 60 * 1000,
  })

  const activitiesQuery = useQuery({
    meta: { kept_as: ['sleepActivities', daysBack.value] },
    queryFn: () => fetchActivities(start, end, ['sleep']),
    queryKey: ['sleepActivities', formatISO(start, { representation: 'date' }), daysBack.value],
    staleTime: 5 * 60 * 1000,
  })

  const sleepDebtQuery = useQuery({
    meta: { kept_as: ['sleepDebt', daysBack.value] },
    queryFn: () =>
      fetchSleepDebt({
        end: formatISO(end, { representation: 'date' }),
        start: formatISO(start, { representation: 'date' }),
      }),
    queryKey: ['sleepDebt', formatISO(start, { representation: 'date' }), daysBack.value],
    staleTime: 5 * 60 * 1000,
  })

  const sleepScores = sleepScoresQuery.data ?? []
  const sleepSessions = activitiesQuery.data ?? []
  const metrics = sleepCardValues(periodSummaryQuery.data?.metrics ?? [])

  const isLoading = sleepScoresQuery.isLoading || periodSummaryQuery.isLoading || activitiesQuery.isLoading

  // Calculate average sleep duration (using total_sleep from API when available)
  const sessionsWithDuration = sleepSessions.filter((s) => s.end_time)
  const avgSleepDuration =
    sessionsWithDuration.length > 0
      ? sessionsWithDuration.reduce(
          (sum, s) => sum + (s.duration ?? (s.end_time!.getTime() - s.start_time.getTime()) / 60000) / 60,
          0,
        ) / sessionsWithDuration.length
      : null

  const handleDaysChange = (e: Event) => {
    const value = parseInt((e.target as HTMLSelectElement).value, 10)
    daysBack.value = value
  }

  return (
    <div class="page page--full sleep-page">
      <div class="sleep-header">
        <h1>Sleep Quality</h1>
        <select value={daysBack.value} onChange={handleDaysChange} class="days-select">
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
          <option value={60}>Last 60 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>

      {isLoading && <div class="loading">Loading sleep data...</div>}

      <section class="stats-section">
        <h2>Overview</h2>
        <div class="stats-grid">
          <StatCard
            label="Sleep Score"
            value={metrics.sleep_score?.avg ?? null}
            trend={metrics.sleep_score?.trend}
            metric="sleep_score"
            description="Overall sleep quality"
          />
          <StatCard label="Duration" value={avgSleepDuration} unit="h" description="Average per night" />
          <StatCard
            label="Efficiency"
            value={metrics.sleep_efficiency?.avg ?? null}
            unit="%"
            trend={metrics.sleep_efficiency?.trend}
            metric="sleep_efficiency"
            description="Time asleep vs. in bed"
          />
          <StatCard
            label="Latency"
            value={metrics.sleep_latency?.avg ?? null}
            trend={metrics.sleep_latency?.trend}
            metric="sleep_latency"
            description="Falling asleep quickly (score)"
          />
        </div>
      </section>

      <SleepDebtSection debt={sleepDebtQuery.data} />

      <section class="chart-section">
        <h2>Sleep Score Trend</h2>
        <SleepScoreChart data={sleepScores} hasSleepSessions={sleepSessions.length > 0} />
      </section>

      <section class="chart-section">
        <h2>Sleep Duration</h2>
        <div class="duration-legend">
          <span class="legend-item">
            <span class="legend-color green" /> 7-9 hours (optimal)
          </span>
          <span class="legend-item">
            <span class="legend-color yellow" /> 6-7 or 9+ hours
          </span>
          <span class="legend-item">
            <span class="legend-color red" /> &lt;6 hours
          </span>
        </div>
        <SleepDurationChart sleepSessions={sleepSessions} />
      </section>

      <section class="stats-section">
        <h2>Sleep Components</h2>
        <div class="stats-grid">
          <StatCard
            label="Total Score"
            value={metrics.sleep_total_score?.avg ?? null}
            trend={metrics.sleep_total_score?.trend}
            metric="sleep_total_score"
            description="Sleep duration component"
          />
          <StatCard
            label="Deep Sleep"
            value={metrics.sleep_deep_score?.avg ?? null}
            trend={metrics.sleep_deep_score?.trend}
            metric="sleep_deep_score"
            description="Restorative sleep quality"
          />
          <StatCard
            label="REM Sleep"
            value={metrics.sleep_rem_score?.avg ?? null}
            trend={metrics.sleep_rem_score?.trend}
            metric="sleep_rem_score"
            description="Dream sleep quality"
          />
          <StatCard
            label="Restfulness"
            value={metrics.sleep_restfulness?.avg ?? null}
            trend={metrics.sleep_restfulness?.trend}
            metric="sleep_restfulness"
            description="Movement during sleep"
          />
          <StatCard
            label="Timing"
            value={metrics.sleep_timing?.avg ?? null}
            trend={metrics.sleep_timing?.trend}
            metric="sleep_timing"
            description="Consistency of bedtime"
          />
        </div>
      </section>

      <section class="info-section">
        <p>
          Based on <strong>{sleepSessions.length}</strong> nights of tracked sleep data.
        </p>
      </section>
    </div>
  )
}
