import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import { ChartMenu } from '../../components/charts/ChartMenu'
import { TrendLineChart } from '../../components/charts/TrendLineChart'
import { CHART_PRIMARY } from '../../theme'
import { newWidgetId } from '../../utils/widget-id'
import { scoreChartMenu } from '../StrengthScore/scoreChartMenu'
import { STRENGTH_SCORE_PERIODS } from '../StrengthScore/strengthScoreView'
import { useMetricSeries } from './queries'

interface Props {
  metric: string
  title: string
  controls?: ComponentChildren
}

function TestChartMenu({ metric, days }: { metric: string; days: number }) {
  const menu = scoreChartMenu(metric, days)
  return (
    <ChartMenu
      exploreHref={menu.exploreHref}
      widget={(title) => menu.widget(title, newWidgetId())}
      goalHref={menu.goalHref}
      extraWidgets={[
        { label: 'Add sparkline card', widget: (title) => menu.sparkline(title, newWidgetId()) },
      ]}
    />
  )
}

export function TestChart({ metric, title, controls }: Props) {
  const [days, setDays] = useState(STRENGTH_SCORE_PERIODS[0].value)
  const query = useMetricSeries(metric, days)
  const points = query.data ?? []
  return (
    <div class="tests-chart">
      <h3>{title}</h3>
      <div class="tests-chart-head">
        {controls}
        <select
          aria-label="Period"
          value={days}
          onChange={(e) => setDays(Number((e.target as HTMLSelectElement).value))}
        >
          {STRENGTH_SCORE_PERIODS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <TestChartMenu metric={metric} days={days} />
      </div>
      {query.isLoading && <p class="tests-muted">Loading...</p>}
      {query.isError && (
        <p class="tests-error" role="alert">
          Couldn’t load the chart
        </p>
      )}
      {query.isSuccess &&
        (points.length < 2 ? (
          <p class="tests-muted">Two runs or more show here as a chart.</p>
        ) : (
          <TrendLineChart data={points} color={CHART_PRIMARY} height={200} />
        ))}
    </div>
  )
}
