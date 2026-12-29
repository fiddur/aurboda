/**
 * PublicWidgetRenderer - Renders a dashboard widget read-only from server-
 * resolved data (the `widget_data` map returned by the public shared-dashboard
 * endpoint). Unlike WidgetRenderer, it never fetches: it passes the resolved
 * payload straight into each presentational `*View` component.
 */

import type { CustomMetricDefinition, DashboardWidget, WidgetData } from '@aurboda/api-spec'

import { ActivitySummaryView } from './ActivitySummaryWidget'
import { ActivityTypeCardView } from './ActivityTypeCardWidget'
import { BarChartView } from './BarChartWidget'
import { CombinedChartView } from './CombinedChartWidget'
import { CorrelationView } from './CorrelationWidget'
import { ResolvedDayOverview } from './DayOverviewWidget'
import { FitnessScorecardView } from './FitnessScorecardWidget'
import { GoalProgressView } from './GoalProgressWidget'
import { HrZonesView } from './HrZonesWidget'
import { LastSleepView } from './LastSleepWidget'
import { MetricCardView } from './MetricCardWidget'
import { dashboardMetricHref } from './metricHref'
import { PlacesCardView } from './PlacesCardWidget'
import { QuickLinkView } from './QuickLinkWidget'
import { RecentActivitiesView } from './RecentActivitiesWidget'
import { RecordCardView } from './RecordCardWidget'
import { SleepDebtView } from './SleepDebtWidget'
import { SparklineCardView } from './SparklineCardWidget'
import { TopListCardView } from './TopListCardWidget'
import { widgetMetricBetter } from './trend'
import { TrendChartView } from './TrendChartWidget'

interface PublicWidgetRendererProps {
  widget: DashboardWidget
  /** Resolved data for this widget id (from the public endpoint). */
  data?: WidgetData
  /** On a period dashboard: the shown period, for headers and the not-applicable note. */
  periodLabel?: string
  /** The owner's custom metric definitions, for the trend direction of a custom metric; a visitor has none. */
  customMetrics?: CustomMetricDefinition[]
  /** Shown on the cards only the owner sees ("Only you see this card"); the owner's own view passes it. */
  ownerNote?: string
  /** The owner's own view: owner-only links and prompts are shown. */
  owner?: boolean
  /** The board is being arranged: a metric's card is not a link then. */
  isEditing?: boolean
}

const NotForAPeriod = () => <div class="widget-note">Not available for a period</div>

// eslint-disable-next-line complexity -- one arm per widget type
export function PublicWidgetRenderer({
  widget,
  data,
  periodLabel,
  customMetrics,
  ownerNote,
  owner = false,
  isEditing = false,
}: PublicWidgetRendererProps) {
  const metricHref = (metric: string) => (owner && !isEditing ? dashboardMetricHref(metric) : undefined)

  switch (widget.type) {
    case 'metric_card':
      return (
        <MetricCardView
          config={widget.config}
          data={data?.type === 'metric_card' ? data.data : null}
          better={widgetMetricBetter(widget.config.metric, customMetrics, widget.config.trend_inverse)}
          href={metricHref(widget.config.metric)}
        />
      )
    case 'sparkline_card':
      return (
        <SparklineCardView
          config={widget.config}
          data={data?.type === 'sparkline_card' ? data.data : null}
          better={widgetMetricBetter(widget.config.metric, customMetrics)}
          href={metricHref(widget.config.metric)}
        />
      )
    case 'trend_chart':
      return <TrendChartView config={widget.config} data={data?.type === 'trend_chart' ? data.data : null} />
    case 'bar_chart':
      return <BarChartView config={widget.config} data={data?.type === 'bar_chart' ? data.data : null} />
    case 'correlation':
      return <CorrelationView config={widget.config} data={data?.type === 'correlation' ? data.data : null} />
    case 'activity_summary':
      return (
        <ActivitySummaryView
          config={widget.config}
          data={data?.type === 'activity_summary' ? data.data : null}
          periodLabel={periodLabel}
        />
      )
    case 'quick_link':
      return <QuickLinkView config={widget.config} />
    case 'hr_zones':
      return (
        <HrZonesView
          config={widget.config}
          data={data?.type === 'hr_zones' ? data.data : null}
          periodLabel={periodLabel}
        />
      )
    case 'goal_progress':
      if (periodLabel && !data?.data) return <NotForAPeriod />
      return (
        <GoalProgressView config={widget.config} data={data?.type === 'goal_progress' ? data.data : null} />
      )
    case 'last_sleep':
      if (periodLabel && !data?.data) return <NotForAPeriod />
      return <LastSleepView config={widget.config} data={data?.type === 'last_sleep' ? data.data : null} />
    case 'sleep_debt':
      if (periodLabel && !data?.data) return <NotForAPeriod />
      return <SleepDebtView config={widget.config} data={data?.type === 'sleep_debt' ? data.data : null} />
    case 'combined_chart':
      return (
        <CombinedChartView config={widget.config} data={data?.type === 'combined_chart' ? data.data : null} />
      )
    case 'record_card':
      return <RecordCardView config={widget.config} data={data?.type === 'record_card' ? data.data : null} />
    case 'activity_type_card':
      return (
        <ActivityTypeCardView
          config={widget.config}
          data={data?.type === 'activity_type_card' ? data.data : null}
        />
      )
    case 'top_list_card':
      return (
        <TopListCardView config={widget.config} data={data?.type === 'top_list_card' ? data.data : null} />
      )
    case 'places_card':
      return <PlacesCardView config={widget.config} data={data?.type === 'places_card' ? data.data : null} />
    case 'day_overview':
      return data?.type === 'day_overview' && data.data ? (
        <ResolvedDayOverview config={widget.config} data={data.data} />
      ) : null
    case 'recent_activities':
      return (
        <RecentActivitiesView
          config={widget.config}
          data={data?.type === 'recent_activities' ? data.data : null}
          period={Boolean(periodLabel)}
          note={widget.config.visible_to_visitors === true ? undefined : ownerNote}
        />
      )
    case 'activity_timer':
    case 'challenge_card':
      return null
    case 'fitness_scorecard':
      return (
        <FitnessScorecardView
          config={widget.config}
          data={data?.type === 'fitness_scorecard' ? data.data : null}
          owner={owner}
          note={widget.config.visible_to_visitors === true ? undefined : ownerNote}
        />
      )
    default:
      return <div class="widget-unknown">Unknown widget type</div>
  }
}
