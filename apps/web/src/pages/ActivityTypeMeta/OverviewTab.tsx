import { CHART_ALL_TIME_LOOKBACK_DAYS } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { Fragment } from 'preact'
import { useState } from 'preact/hooks'

import { MiniTrendChart } from '../../components/MiniTrendChart'
import { categoricalFields, categoricalItemFields, itemPath } from '../../components/sessions/sessionView'
import { type ActivityTypeDefinition, fetchTrend, type FetchTrendParams } from '../../state/api'
import { CHART_PRIMARY, TREND_COLORS } from '../../theme'
import { ItemGroupsSection } from './ItemGroupsSection'
import { MuscleGroupSection } from './MuscleGroupSection'
import { MuscleRecoverySection } from './MuscleRecoverySection'
import { SessionsSection } from './SessionsSection'
import { StartTimersSection } from './StartTimersSection'
import { StrengthScoreSection } from './StrengthScoreSection'
import { UnmappedItemValuesSection } from './UnmappedItemValuesSection'

const LOOKBACK_OPTIONS = [
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
  { label: '180 days', value: 180 },
  { label: '1 year', value: 365 },
  { label: '2 years', value: 730 },
  { label: 'All time', value: CHART_ALL_TIME_LOOKBACK_DAYS },
]

function ActivityTypeTrendSection({
  name,
  isDuration,
  lookback,
}: {
  name: string
  isDuration: boolean
  lookback: number
}) {
  const trendParams: FetchTrendParams = {
    aggregation: isDuration ? 'sum' : 'count',
    display_period: 'weekly',
    half_life_days: 15,
    lookback_days: lookback,
    pattern: name,
    source_type: 'activity_type',
  }

  const trendQuery = useQuery({
    queryFn: () => fetchTrend(trendParams),
    queryKey: ['trend', trendParams],
    staleTime: 5 * 60 * 1000,
  })

  if (trendQuery.isLoading) return <p class="loading">Loading trend...</p>
  if (trendQuery.error) return <p class="error">Failed to load trend data</p>
  if (!trendQuery.data) return null

  const chartUrl = `/chart?source_type=activity_type&pattern=${encodeURIComponent(name)}&lookback_days=${lookback}&aggregation=${isDuration ? 'sum' : 'count'}`

  return (
    <>
      <div class="activity-type-meta-trend-value">
        <span class="activity-type-meta-trend-number">{trendQuery.data.current_value.toFixed(1)}</span>
        <span class="activity-type-meta-trend-unit">{trendQuery.data.display_unit}</span>
      </div>
      <a href={chartUrl} style={{ display: 'block' }}>
        <MiniTrendChart
          data={trendQuery.data.history}
          color={isDuration ? TREND_COLORS.durationActivity : CHART_PRIMARY}
        />
      </a>
    </>
  )
}

/** What has been done with the type: its trend, its timers to start and its sessions. */
export function OverviewTab({
  name,
  typeDef,
  isDuration,
}: {
  name: string
  typeDef: ActivityTypeDefinition | undefined
  isDuration: boolean
}) {
  const [lookback, setLookback] = useState(90)

  return (
    <>
      {name === 'strength_training' && (
        <a href="/strength/workouts" class="btn-primary activity-type-meta-log-session">
          Log a session
        </a>
      )}

      <section class="activity-type-meta-section">
        <div class="activity-type-meta-section-header">
          <h2>Trend</h2>
          <select
            value={lookback}
            onChange={(e) => setLookback(Number((e.target as HTMLSelectElement).value))}
          >
            {LOOKBACK_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <ActivityTypeTrendSection name={name} isDuration={isDuration} lookback={lookback} />
      </section>

      {typeDef && <StartTimersSection name={name} typeDef={typeDef} />}

      <SessionsSection name={name} fields={categoricalFields(typeDef?.data_schema)} />

      {categoricalItemFields(typeDef?.data_schema).map(({ list, item }) => (
        <Fragment key={itemPath(list, item)}>
          <ItemGroupsSection name={name} path={itemPath(list, item)} list={list} item={item} />
          {item.catalog === 'exercises' && (
            <>
              <StrengthScoreSection name={name} path={itemPath(list, item)} />
              <MuscleRecoverySection name={name} path={itemPath(list, item)} />
              <MuscleGroupSection name={name} path={itemPath(list, item)} />
              <UnmappedItemValuesSection name={name} path={itemPath(list, item)} />
            </>
          )}
        </Fragment>
      ))}

      <section class="activity-type-meta-section">
        <h2>Related</h2>
        <div class="activity-type-meta-links">
          <a
            href={`/chart?source_type=activity_type&pattern=${encodeURIComponent(name)}`}
            class="activity-type-meta-link"
          >
            Chart Explorer
          </a>
          <a href="/correlations" class="activity-type-meta-link">
            Correlations
          </a>
          <a href="/timeline" class="activity-type-meta-link">
            Timeline
          </a>
        </div>
      </section>
    </>
  )
}
