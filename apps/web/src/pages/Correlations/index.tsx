import {
  DEFAULT_IMPACT_DURATION_BUCKETS,
  DEFAULT_IMPACT_TIME_BUCKETS,
  DEFAULT_IMPACT_WINDOW_MINUTES,
  formatImpactWindow,
  IMPACT_FIELD_DIMENSION_PREFIX,
  IMPACT_WINDOW_OPTIONS,
  type ImpactFilter,
  MIN_IMPACT_GROUP_SESSIONS,
} from '@aurboda/api-spec'
import { batch, signal, useSignalEffect } from '@preact/signals'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { ImpactFigure } from '../../components/charts/ImpactFigure'
import { IMPACT_METRICS, type ImpactMetric } from '../../components/charts/impactMetrics'
import {
  type ActivityImpactType,
  type ActivityTypeDefinition,
  type BaselineData,
  fetchActivityImpact,
  fetchActivityTypeDefinitions,
  fetchBaseline,
  fetchHrvActivitiesCorrelation,
  fetchImpactMetrics,
} from '../../state/api'
import { browserTz } from '../../state/api/client'
import { toDisplayName } from '../../utils/displayName'
import { BreakdownTable } from './BreakdownTable'
import { ContextTable } from './ContextTable'
import { comparisonsNote } from './effects'
import { applyExploreState, exploreState, ExploreTab } from './Explore'
import { ImpactBreakdown } from './ImpactBreakdown'
import { ImpactSlicer } from './ImpactSlicer'
import { comparisonAsGroup, mealsWithLabel } from './mealSource'
import {
  describeMetrics,
  describeProductivityR,
  extraMetricColumn,
  METRIC_LABELS,
  toggleExtra,
  toggleMetric,
} from './metrics'
import {
  describeImpactMeta,
  describeOccurrences,
  describeSubtypeCount,
  subtypesTitle,
  withImpactPeriod,
} from './occurrences'
import { breakdownMetricOptions, withoutDimension } from './slicing'
import {
  type AnalyzeState,
  type AnalyzeTab,
  PERIOD_DAY_OPTIONS,
  readAnalyzeState,
  type SelectedItem,
  writeAnalyzeState,
} from './urlState'
import { createUrlWatch } from './urlWatch'
import { isLongWindow } from './window'
import './style.css'

const periodDays = signal(30)

const impactDays = signal<number | null>(null)

const windowMinutes = signal(DEFAULT_IMPACT_WINDOW_MINUTES)

const shownMetrics = signal<ImpactMetric[]>([...IMPACT_METRICS])

const shownExtras = signal<string[]>([])

const activeTab = signal<AnalyzeTab>('context')

const selectedActivity = signal<SelectedItem | null>(null)

const breakdownDimension = signal('')

const fieldGroups = signal<string[]>([])

const durationLimits = signal<number[]>([...DEFAULT_IMPACT_DURATION_BUCKETS])

const hourLimits = signal<number[]>([...DEFAULT_IMPACT_TIME_BUCKETS])

const impactFilters = signal<ImpactFilter[]>([])

const breakdownMetric = signal('')

const sameTimeControl = signal(false)

const applyAnalyzeState = (state: AnalyzeState) => {
  batch(() => {
    activeTab.value = state.tab
    periodDays.value = state.days
    impactDays.value = state.impactDays
    windowMinutes.value = state.window
    shownMetrics.value = state.metrics
    shownExtras.value = state.extras
    selectedActivity.value = state.item
    breakdownDimension.value = state.breakdown
    fieldGroups.value = state.fieldGroups
    durationLimits.value = state.lengths
    hourLimits.value = state.hours
    impactFilters.value = state.filters
    breakdownMetric.value = state.breakdownMetric
    sameTimeControl.value = state.control
    applyExploreState(state.explore)
  })
}

const currentAnalyzeState = (): AnalyzeState => ({
  breakdown: breakdownDimension.value,
  breakdownMetric: breakdownMetric.value,
  control: sameTimeControl.value,
  days: periodDays.value,
  explore: exploreState(),
  extras: shownExtras.value,
  fieldGroups: fieldGroups.value,
  filters: impactFilters.value,
  hours: hourLimits.value,
  impactDays: impactDays.value,
  item: selectedActivity.value,
  lengths: durationLimits.value,
  metrics: shownMetrics.value,
  tab: activeTab.value,
  window: windowMinutes.value,
})

const activityTypeDisplayName = (definitions: ActivityTypeDefinition[] | undefined, name: string): string =>
  definitions?.find((d) => d.name === name)?.display_name ?? toDisplayName(name)

const formatValue = (value: number | null | undefined, decimals: number): string =>
  value != null ? value.toFixed(decimals) : '--'

interface ExtraOption {
  metric: string
  label: string
  unit: string | null
}

/** The offered extras, then any URL-given extra the list lacks, so a shared link's metric can be seen and unticked. */
const extraOptions = (available: ExtraOption[], shown: readonly string[]): ExtraOption[] => [
  ...available,
  ...shown
    .filter((metric) => !available.some((o) => o.metric === metric))
    .map((metric) => ({ label: toDisplayName(metric), metric, unit: null })),
]

const withUnit = (value: string, unit: string | null): string =>
  unit && unit !== 'score' ? `${value} ${unit}` : value

const isActivitySelected = (selected: SelectedItem | null, name: string, type: ActivityImpactType): boolean =>
  selected?.name === name && selected?.type === type

/** Another row's sessions have other groups: its filters and field breakdown would not apply. */
const selectActivity = (item: SelectedItem | null) => {
  batch(() => {
    selectedActivity.value = item
    impactFilters.value = []
    fieldGroups.value = []
    if (breakdownDimension.value.startsWith(IMPACT_FIELD_DIMENSION_PREFIX)) breakdownDimension.value = ''
  })
}

/** The words group one field's values; another breakdown starts without them. */
const setBreakdown = (dimension: string) => {
  batch(() => {
    breakdownDimension.value = dimension
    fieldGroups.value = []
  })
}

const setDurationLimits = (limits: number[]) => {
  batch(() => {
    durationLimits.value = limits
    impactFilters.value = withoutDimension(impactFilters.value, 'duration')
  })
}

const setHourLimits = (limits: number[]) => {
  batch(() => {
    hourLimits.value = limits
    impactFilters.value = withoutDimension(impactFilters.value, 'time_of_day')
  })
}

const IMPACT_ACTIVITY_KEY_INDEX = 1
const IMPACT_TYPE_KEY_INDEX = 2

// eslint-disable-next-line complexity -- large render switching between the context and explore tabs
export function Correlations() {
  // Read the URL before anything renders, so a bookmarked or shared view wins over whatever the
  // module-level signals held from an earlier visit, and the first URL write cannot clobber it.
  useState(() => applyAnalyzeState(readAnalyzeState()))

  // A navigation to this page while it is mounted (the sidebar link, back/forward) keeps the
  // component, so re-read the URL then; our own replaceState writes do not change the router's url.
  const { url } = useLocation()
  const lastUrl = useRef(url)
  const [urlWatch] = useState(() => createUrlWatch(window.location.href))
  const rereadUrl = () => {
    applyAnalyzeState(readAnalyzeState())
    urlWatch.saw(window.location.href)
  }
  useEffect(() => {
    if (url === lastUrl.current) return
    lastUrl.current = url
    rereadUrl()
  }, [url])

  // A link to the URL the router already holds (the sidebar's plain /correlations while on it) keeps
  // the router's url, so after any click a URL the page neither wrote nor read is re-read too.
  useEffect(() => {
    const path = window.location.pathname
    const onClick = () =>
      setTimeout(() => {
        const { href, pathname } = window.location
        if (pathname === path && urlWatch.changedElsewhere(href)) rereadUrl()
      })
    addEventListener('click', onClick)
    return () => removeEventListener('click', onClick)
  }, [])

  useSignalEffect(() => {
    writeAnalyzeState(currentAnalyzeState())
    urlWatch.saw(window.location.href)
  })

  const baselineQuery = useQuery({
    queryFn: () => fetchBaseline(),
    queryKey: ['baseline'],
    staleTime: 5 * 60 * 1000,
  })

  const correlationsQuery = useQuery({
    queryFn: () => fetchHrvActivitiesCorrelation(periodDays.value, windowMinutes.value, shownExtras.value),
    queryKey: ['hrvActivitiesCorrelation', periodDays.value, windowMinutes.value, shownExtras.value],
    staleTime: 5 * 60 * 1000,
  })

  const impactMetricsQuery = useQuery({
    queryFn: () => fetchImpactMetrics(periodDays.value),
    queryKey: ['impactMetrics', periodDays.value],
    staleTime: 5 * 60 * 1000,
  })

  const definitionsQuery = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })

  const impactPeriodDays = impactDays.value ?? periodDays.value

  const activityImpactQuery = useQuery({
    enabled: selectedActivity.value !== null,
    queryFn: () =>
      selectedActivity.value
        ? fetchActivityImpact(
            selectedActivity.value.name,
            selectedActivity.value.type,
            impactPeriodDays,
            windowMinutes.value,
            'exact',
            shownExtras.value,
            {
              breakdown: breakdownDimension.value,
              control: sameTimeControl.value,
              fieldGroups: fieldGroups.value,
              filters: impactFilters.value,
              hours: hourLimits.value,
              includeDimensions: true,
              lengths: durationLimits.value,
              tz: browserTz,
            },
          )
        : Promise.reject(),
    // Keep the last result on screen while the same row refetches, so the slicing controls stay put.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[IMPACT_ACTIVITY_KEY_INDEX] === selectedActivity.value?.name &&
      previousQuery?.queryKey[IMPACT_TYPE_KEY_INDEX] === selectedActivity.value?.type
        ? previous
        : undefined,
    queryKey: [
      'activityImpact',
      selectedActivity.value?.name,
      selectedActivity.value?.type,
      impactPeriodDays,
      windowMinutes.value,
      shownExtras.value,
      breakdownDimension.value,
      fieldGroups.value,
      durationLimits.value,
      hourLimits.value,
      impactFilters.value,
      sameTimeControl.value,
    ],
    staleTime: 5 * 60 * 1000,
  })

  const baseline: BaselineData | null = baselineQuery.data ?? null
  const correlations = correlationsQuery.data
  const contextNote = correlations ? comparisonsNote(correlations.comparisons) : null
  const activityImpact = activityImpactQuery.data
  const definitions = definitionsQuery.data
  const metrics = shownMetrics.value
  const shows = (metric: ImpactMetric) => metrics.includes(metric)
  const available = impactMetricsQuery.data ?? []
  const options = extraOptions(available, shownExtras.value)
  const extras = shownExtras.value.flatMap((metric) => options.filter((o) => o.metric === metric))
  const extraLabels = extras.map((e) => e.label)
  const extraColumns = extras.map((e) => extraMetricColumn(e.metric, e.label))
  const shownCount = metrics.length + extras.length

  const isLoading = baselineQuery.isLoading || correlationsQuery.isLoading

  const handlePeriodChange = (e: Event) => {
    periodDays.value = parseInt((e.target as HTMLSelectElement).value, 10)
  }

  const handleSelectActivity = (name: string, type: ActivityImpactType) =>
    selectActivity(isActivitySelected(selectedActivity.value, name, type) ? null : { name, type })
  const filtered = impactFilters.value.length > 0
  const isMealSource = activityImpact?.activity_type === 'meal_sensitivity'
  const comparisonGroup = activityImpact ? comparisonAsGroup(activityImpact) : null

  return (
    <div class="page page--full correlations-page">
      <div class="correlations-header">
        <h1>Analyze</h1>
        {activeTab.value === 'context' && (
          <div class="hrv-controls">
            <div class="metric-toggles" role="group" aria-label="Metrics shown">
              {IMPACT_METRICS.map((metric) => (
                <label key={metric} class="metric-toggle">
                  <input
                    type="checkbox"
                    checked={shows(metric)}
                    disabled={shows(metric) && shownCount === 1}
                    onChange={() =>
                      (shownMetrics.value = toggleMetric(
                        shownMetrics.value,
                        metric,
                        shownExtras.value.length,
                      ))
                    }
                  />
                  {METRIC_LABELS[metric]}
                </label>
              ))}
              {options.map(({ label, metric }) => {
                const checked = shownExtras.value.includes(metric)
                return (
                  <label key={metric} class="metric-toggle">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={checked && shownCount === 1}
                      onChange={() =>
                        (shownExtras.value = toggleExtra(
                          shownExtras.value,
                          metric,
                          shownMetrics.value.length,
                          available.map((o) => o.metric),
                        ))
                      }
                    />
                    {label}
                  </label>
                )
              })}
            </div>
            <select value={periodDays.value} onChange={handlePeriodChange} class="period-select">
              {PERIOD_DAY_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  Last {days} days
                </option>
              ))}
            </select>
            <select
              value={windowMinutes.value}
              onChange={(e) => (windowMinutes.value = parseInt((e.target as HTMLSelectElement).value, 10))}
              class="period-select"
              title="How long before and after each occurrence to compare"
            >
              {IMPACT_WINDOW_OPTIONS.map((minutes) => (
                <option key={minutes} value={minutes}>
                  ±{formatImpactWindow(minutes)}
                </option>
              ))}
            </select>
            <label
              class="metric-toggle"
              title="Compare each session of the selected row with the same hours on up to 7 days before and after without it"
            >
              <input
                type="checkbox"
                checked={sameTimeControl.value}
                onChange={() => (sameTimeControl.value = !sameTimeControl.value)}
              />
              Compare with days without it
            </label>
          </div>
        )}
      </div>

      <div class="analyze-tabs">
        <button
          class={activeTab.value === 'context' ? 'active' : ''}
          onClick={() => (activeTab.value = 'context')}
        >
          Context
        </button>
        <button
          class={activeTab.value === 'explore' ? 'active' : ''}
          onClick={() => (activeTab.value = 'explore')}
        >
          Explore
        </button>
      </div>

      {activeTab.value === 'explore' && <ExploreTab />}

      {activeTab.value === 'context' && (
        <>
          <p class="intro-text">
            Analyze how activities, places and screen time relate to your{' '}
            {describeMetrics(metrics, 'long', extraLabels)}. Click a row to see the detailed
            before/during/after timeline.
          </p>

          {isLongWindow(windowMinutes.value) && (
            <p class="window-note">
              A window of {formatImpactWindow(windowMinutes.value)} also picks up your daily rhythm: a few
              hours after an evening session is mostly sleep. So Change is not the activity's effect alone.
              {selectedActivity.value &&
                ' Use Filter sessions → Sleep in the window to leave those sessions out. Or tick Compare with days without it.'}
            </p>
          )}

          {isLoading && <div class="loading">Analyzing correlations...</div>}

          {baseline && (
            <section class="baseline-section">
              <h2>Your Baseline</h2>
              <div class="baseline-grid">
                {shows('hrv') && (
                  <div class="baseline-card">
                    <span class="baseline-label">HRV (30-day avg)</span>
                    <span class="baseline-value hrv">{formatValue(baseline.hrv.avg30day, 1)} ms</span>
                  </div>
                )}
                {shows('hr') && (
                  <div class="baseline-card">
                    <span class="baseline-label">Resting HR (30-day avg)</span>
                    <span class="baseline-value hr">{formatValue(baseline.resting_hr.avg30day, 0)} bpm</span>
                  </div>
                )}
                {shows('stress') && (
                  <div class="baseline-card">
                    <span class="baseline-label">Stress (30-day avg)</span>
                    <span class="baseline-value stress">{formatValue(baseline.stress.avg30day, 0)}</span>
                  </div>
                )}
                {correlations &&
                  extras.map(({ label, metric, unit }) => (
                    <div key={metric} class="baseline-card">
                      <span class="baseline-label">
                        {label} ({correlations.period.days}-day avg)
                      </span>
                      <span class="baseline-value">
                        {withUnit(formatValue(correlations.metric_baselines?.[metric], 1), unit)}
                      </span>
                    </div>
                  ))}
              </div>
            </section>
          )}

          {activityImpact && (
            <section class={`impact-section${activityImpactQuery.isPlaceholderData ? ' loading' : ''}`}>
              <h2>
                Impact of{' '}
                {activityImpact.activity_type === 'activity_type' ? (
                  <a href={`/activity-type/${encodeURIComponent(activityImpact.activity)}`}>
                    {activityTypeDisplayName(definitions, activityImpact.activity)}
                  </a>
                ) : isMealSource ? (
                  `meals with ${activityImpact.activity}`
                ) : (
                  activityImpact.activity
                )}{' '}
                on {describeMetrics(metrics, 'short', extraLabels)}
                <span class="impact-meta">
                  {withImpactPeriod(
                    describeImpactMeta(
                      activityImpact.occurrences,
                      isMealSource ? undefined : activityImpact.avg_duration_min,
                    ),
                    impactDays.value,
                  )}
                  {filtered &&
                    activityImpact.total_occurrences !== undefined &&
                    ` · filtered from ${activityImpact.total_occurrences}`}
                </span>
              </h2>
              <ImpactSlicer
                dimensions={activityImpact.dimensions}
                breakdown={breakdownDimension.value}
                fieldGroups={fieldGroups.value}
                filters={impactFilters.value}
                occurrences={activityImpact.occurrences}
                totalOccurrences={activityImpact.total_occurrences ?? activityImpact.occurrences}
                lengths={durationLimits.value}
                hours={hourLimits.value}
                onBreakdownChange={setBreakdown}
                onFieldGroupsChange={(groups) => (fieldGroups.value = groups)}
                onFiltersChange={(filters) => (impactFilters.value = filters)}
                onLengthsChange={setDurationLimits}
                onHoursChange={setHourLimits}
                impactDays={impactDays.value}
                tableDays={periodDays.value}
                onImpactDaysChange={(days) => (impactDays.value = days)}
              />
              <ImpactFigure data={activityImpact} baseline={baseline} metrics={metrics} extras={extras} />
              {comparisonGroup && (
                <div class="impact-breakdown">
                  <div class="breakdown-heading">
                    <h3>Compared with meals without {activityImpact.activity}</h3>
                  </div>
                  <BreakdownTable
                    overall={activityImpact}
                    groups={[comparisonGroup]}
                    metrics={breakdownMetricOptions(metrics, extras)}
                    overallLabel={mealsWithLabel(activityImpact.activity)}
                    durations={false}
                    differences={false}
                  />
                  <p class="breakdown-note">
                    Only days marked as a complete meal log count for the comparison: on another day, a meal
                    without {activityImpact.activity} does not show it was left out. Hover a change for its n
                    and p.
                  </p>
                </div>
              )}
              <ImpactBreakdown
                data={activityImpact}
                metrics={metrics}
                extras={extras}
                fieldGroups={fieldGroups.value}
                breakdownMetric={breakdownMetric.value}
                onBreakdownMetricChange={(metric) => (breakdownMetric.value = metric)}
              />
            </section>
          )}

          {correlations && (
            <>
              {correlations.correlations.activities.length > 0 && (
                <ContextTable
                  title="Activities"
                  nameHeader="Activity"
                  windowMinutes={correlations.window_minutes}
                  metrics={metrics}
                  extraColumns={extraColumns}
                  rows={correlations.correlations.activities.map((a) => {
                    const subtypes = a.includes_subtypes ?? []
                    return {
                      extra:
                        describeOccurrences(a.occurrences, a.avg_duration_min) +
                        describeSubtypeCount(subtypes.length),
                      key: a.activity_type,
                      name: activityTypeDisplayName(definitions, a.activity_type),
                      onSelect: () => handleSelectActivity(a.activity_type, 'activity_type'),
                      selected: isActivitySelected(selectedActivity.value, a.activity_type, 'activity_type'),
                      stats: a,
                      title: subtypesTitle(
                        subtypes.map((name) => activityTypeDisplayName(definitions, name)),
                      ),
                    }
                  })}
                />
              )}

              {correlations.correlations.locations.length > 0 && (
                <ContextTable
                  title="Locations"
                  nameHeader="Location"
                  windowMinutes={correlations.window_minutes}
                  metrics={metrics}
                  extraColumns={extraColumns}
                  rows={correlations.correlations.locations.map((l) => ({
                    extra: `${l.visit_count} visits`,
                    key: l.location_name,
                    name: l.location_name,
                    onSelect: () => handleSelectActivity(l.location_name, 'location'),
                    selected: isActivitySelected(selectedActivity.value, l.location_name, 'location'),
                    stats: l,
                  }))}
                />
              )}

              {correlations.correlations.meals.length > 0 && (
                <ContextTable
                  title="Meals"
                  nameHeader="Sensitivity"
                  windowMinutes={correlations.window_minutes}
                  metrics={metrics}
                  extraColumns={extraColumns}
                  rows={correlations.correlations.meals.map((m) => ({
                    extra: describeOccurrences(m.occurrences, undefined),
                    key: m.flag_id,
                    name: mealsWithLabel(m.flag_name),
                    onSelect: () => handleSelectActivity(m.flag_id, 'meal_sensitivity'),
                    selected: isActivitySelected(selectedActivity.value, m.flag_id, 'meal_sensitivity'),
                    stats: m,
                  }))}
                />
              )}

              {correlations.correlations.productivity.length > 0 && (
                <ContextTable
                  title="Productivity Categories"
                  nameHeader="Category"
                  windowMinutes={correlations.window_minutes}
                  metrics={metrics}
                  extraColumns={extraColumns}
                  rows={correlations.correlations.productivity.map((p) => ({
                    extra: describeProductivityR(
                      p.correlation_coefficients,
                      metrics,
                      extras.map((e) => ({
                        label: e.label,
                        r: p.metrics?.[e.metric]?.correlation_coefficient,
                      })),
                    ),
                    key: p.category,
                    name: p.category,
                    onSelect: () => handleSelectActivity(p.category, 'productivity_category'),
                    selected: isActivitySelected(selectedActivity.value, p.category, 'productivity_category'),
                    stats: p,
                  }))}
                />
              )}

              {contextNote && <p class="comparisons-note">{contextNote}</p>}
            </>
          )}

          <section class="info-section">
            <h3>Understanding the data</h3>
            <ul>
              <li>
                <strong>HRV (Heart Rate Variability):</strong> Higher HRV generally indicates better recovery
                and lower stress.
              </li>
              <li>
                <strong>During:</strong> the average while it was going on, one value per occurrence.
              </li>
              <li>
                <strong>vs avg:</strong> during minus your average over the whole period. Higher HRV is
                typically good; lower heart rate and stress are typically good.
              </li>
              <li>
                <strong>Change:</strong> the{' '}
                {formatImpactWindow(correlations?.window_minutes ?? windowMinutes.value)} after minus the{' '}
                {formatImpactWindow(correlations?.window_minutes ?? windowMinutes.value)} before, for
                occurrences with data on both sides. It is coloured only when it is statistically clear; hover
                it for the before and after values.
              </li>
              <li>
                Back-to-back or duplicate entries count as one occurrence, and values are resampled to
                5-minute averages so densely recorded stretches do not dominate.
              </li>
              <li>An activity type's row also counts its subtypes; hover it to see which.</li>
              <li>
                Other metrics appear as checkboxes when you record them around the clock (at least every 15
                minutes for half of the day on most days), so there is data before and after a session.
                Metrics recorded only during workouts or sleep (often respiration rate) and daily values
                (resting HR, sleep scores, most manual logs) do not qualify.
              </li>
              <li>
                <strong>Break down by</strong> splits the selected row's sessions by length, time of day, a
                data field of the activity type, subtype, year, or whether sleep falls in the window before or
                after. A data field's values with fewer than {MIN_IMPACT_GROUP_SESSIONS} sessions are counted
                together under Other, and <strong>Group by words</strong> groups its values by the words you
                give instead. <strong>Period</strong> can look further back for the selected row than the
                table does. <strong>Filter sessions</strong> keeps only the groups you pick. Before/after
                windows are still cut at every neighbouring session, including ones a filter leaves out.
              </li>
              <li>
                <strong>Compare with days without it</strong> lays the same clock hours on up to 7 days before
                and after each session over the chart as a dashed line, leaving out days with a session of the
                activity in those hours. The difference is how much more the metric changed with the activity
                than on those days, so the daily rhythm is taken out; the breakdown table shows it as{' '}
                <strong>vs days without</strong>.
              </li>
              <li>
                <strong>Meals:</strong> each meal carrying a sensitivity flag is one occurrence at its time.
                Selecting one also shows the meals without the flag, on days you marked the meal log complete,
                as a comparison.
              </li>
              <li>
                <strong>Correlation coefficient (r):</strong> for each productivity category, how the
                productivity score correlates with each shown metric (-1 to 1). A metric without enough data
                during that screen time has no r.
              </li>
            </ul>
          </section>
        </>
      )}
    </div>
  )
}
