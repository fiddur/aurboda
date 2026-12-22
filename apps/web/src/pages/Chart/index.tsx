import type { ComponentChild } from 'preact'

/**
 * Reads/writes config via query params so charts are shareable/bookmarkable:
 *   /chart?source_type=activity_type&pattern=coffee&lookback_days=90&display_period=monthly&half_life_days=15
 *   /chart?source_type=metric&pattern=weight&lookback_days=180&aggregation=sum&missing_days=zero
 *   /chart?source_type=activity_type&pattern=coffee&chart_type=bar&bucket_size=1d&lookback_days=30
 *   /chart?source_type=metric&pattern=weight&chart_type=bar&bucket_size=1w&since=2026-03-01
 *   /chart?source_type=activity_type&pattern=strength_training&chart_type=bar&bucket_size=1w&measure=e1rm&aggregation=max&filter_field=sets.exercise&filter_value=Squat
 *   /chart?source_type=activity_type&pattern=strength_training&chart_type=trend&half_life_days=120&measure=e1rm&filter_field=sets.exercise&filter_value=Squat
 *   /chart?source_type=activity_type&pattern=yoga&chart_type=scatter&y=z3_minutes&group_by=session_name&collapse=1
 *   /chart?source_type=journal&chart_type=bar&bucket_size=1w&journal_tags=travel&breakdown_fields=@people
 */
import {
  activityMeasureLabels,
  activityMeasures,
  CHART_ALL_TIME_FALLBACK_DAYS,
  CHART_ALL_TIME_LOOKBACK_DAYS,
  type ChartDataAggregation,
  type DashboardConfig,
  type DashboardWidget,
  type JournalChartFilters,
  muscleGroupFilter,
  type TrendMissingDays,
} from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'

import type { ChartOrigin } from '../../utils/chart-url'

import { ActivityTypePicker } from '../../components/ActivityTypePicker'
import { BreakdownMaskPicker, JournalFiltersNote } from '../../components/AddToDashboardModal'
import { BarChart, type BarClickInfo } from '../../components/charts/BarChart'
import { BreakdownLegend } from '../../components/charts/breakdown'
import { ChartMenu } from '../../components/charts/ChartMenu'
import {
  buildLegend,
  buildSessionPoints,
  collapsePoints,
  legendKeyOf,
  missingCaption,
  NONE_KEY,
  type ScatterPoint,
  scatterYOptions,
  sessionGroupKeys,
} from '../../components/charts/session-scatter'
import { SessionScatterChart } from '../../components/charts/SessionScatterChart'
import { trendPlot, trendPlotSeries } from '../../components/charts/trendGaps'
import { TrendLineChart } from '../../components/charts/TrendLineChart'
import { useChartFirstDay } from '../../components/charts/useChartFirstDay'
import { goalsHref } from '../../components/goalPrefill'
import { MetricPicker } from '../../components/MetricPicker'
import { SessionGroupPicker } from '../../components/sessions/SessionGroupPicker'
import {
  categoricalFields,
  fieldLabel,
  listFields,
  sessionGroupings,
} from '../../components/sessions/sessionView'
import { journalChartTitle } from '../../components/widgets/chartTitle'
import {
  type ActivityTypeDefinition,
  fetchActivityFieldValues,
  fetchActivitySessions,
  fetchActivityTypeDefinitions,
  fetchChartData,
  type FetchChartDataParams,
  fetchDashboard,
  fetchPeople,
  fetchScreentimeCategories,
  fetchTrend,
  type FetchTrendParams,
  listSharedDashboards,
  PEOPLE_KEY,
  saveDashboard,
  type TrendDisplayPeriod,
  updateSharedDashboard,
} from '../../state/api'
import { auth } from '../../state/auth'
import { CHART_PRIMARY, SERIES_COLORS } from '../../theme'
import {
  chartRange,
  isAllTime,
  localDateKey,
  parseLookbackDays,
  sinceForLookback,
  validateSince,
} from '../../utils/chart-range'
import { measureFilter } from '../../utils/measures'
import { newWidgetId } from '../../utils/widget-id'
import { allTimeBucket } from './allTime'
import { buildBarDataHref } from './barDataHref'
import { breakdownOptions } from './breakdownOptions'
import {
  aggregationOptions,
  filterPatch,
  halfLifeOptions,
  MEASURE_HALF_LIFE_DEFAULT,
  type MeasureChoice,
  measureParams,
  measurePatch,
  muscleFilterOf,
  muscleFilterPatch,
  muscleFilterPath,
  parseAggregation,
  parseChartMode,
  parseMeasureQuery,
  sourceDefaultAggregation,
  toggleBreakdownField,
  trendFilterPatch,
  withMuscleFilterRules,
} from './chartMeasures'
import { type JournalPicker, JournalFilterControls, JournalFilterPickers } from './JournalControls'
import {
  EMPTY_JOURNAL_STATE,
  journalBarHref,
  journalBreakdownOptions,
  journalFilters,
  type JournalState,
  parseJournalQuery,
} from './journalSource'
import { mapLegacyCategorySource } from './legacySource'
import { MuscleGroupSelect } from './MuscleGroupSelect'
import { parseScatterQuery, scatterAllowed, scatterParams, type ScatterState } from './scatterState'
import {
  boardReturnPath,
  chartWidgetTitle,
  initialMaskedFields,
  parseChartOrigin,
  replaceWidgetInConfig,
} from './updateWidget'
import './style.css'

type SourceType = 'metric' | 'activity_type' | 'journal'
type ChartType = 'trend' | 'bar' | 'scatter'
type BucketSize = '1m' | '5m' | '15m' | '1h' | '1d' | '1w' | '1M'

const LOOKBACK_OPTIONS = [
  { label: '1 day', value: 1 },
  { label: '3 days', value: 3 },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
  { label: '180 days', value: 180 },
  { label: '1 year', value: 365 },
  { label: '2 years', value: 730 },
  { label: 'All time', value: CHART_ALL_TIME_LOOKBACK_DAYS },
]

const SINCE_OPTION = 'since'

const BUCKET_SIZE_OPTIONS: { label: string; value: BucketSize }[] = [
  { label: '1 min', value: '1m' },
  { label: '5 min', value: '5m' },
  { label: '15 min', value: '15m' },
  { label: 'Hourly', value: '1h' },
  { label: 'Daily', value: '1d' },
  { label: 'Weekly', value: '1w' },
  { label: 'Monthly', value: '1M' },
]

type MissingDaysChoice = '' | TrendMissingDays

interface ChartState extends ScatterState, JournalState {
  aggregation: ChartDataAggregation
  breakdown_fields: string[]
  bucket_size: BucketSize
  chart_type: ChartType
  display_period: TrendDisplayPeriod
  filter_field: string
  filter_value: string
  half_life_days: number
  lookback_days: number
  measure: MeasureChoice
  missing_days: MissingDaysChoice
  pattern: string
  since: string
  source_type: SourceType
  activity_type_id: string
}

const LEGACY_CATEGORY_SOURCE = 'productivity_category'

type TrendAggregation = Exclude<ChartDataAggregation, 'max'>

/** An EMA trend has no max: only a measure has one, and its trend is the decaying best. */
const trendAggregation = (aggregation: ChartDataAggregation): TrendAggregation | undefined =>
  aggregation === 'max' ? undefined : aggregation

/** A measure charted as its decaying best: no display period or aggregation applies. */
const isMeasureTrend = (state: ChartState): boolean => state.chart_type === 'trend' && Boolean(state.measure)

const parseSinceQuery = (value: string | undefined): string => {
  const result = validateSince(value ?? '', new Date())
  return 'since' in result ? result.since : ''
}

const parseSourceType = (raw: string | undefined): SourceType =>
  raw === 'metric' || raw === 'journal' ? raw : 'activity_type'

function parseQuery(query: Record<string, string>): ChartState {
  const source_type = parseSourceType(query.source_type)
  const journal = source_type === 'journal'
  const scatter = scatterAllowed(query)
  const parsedMeasure = parseMeasureQuery(scatter ? {} : query, source_type)
  const { measure } = parsedMeasure
  const mode = parseChartMode(query, measure)
  const measureState = withMuscleFilterRules(
    {
      ...parsedMeasure,
      breakdown_fields: query.breakdown_fields ? query.breakdown_fields.split(',').filter(Boolean) : [],
    },
    mode.chart_type,
  )
  return {
    aggregation: parseAggregation(query.aggregation, source_type, measure),
    bucket_size: (query.bucket_size ?? '1d') as BucketSize,
    ...mode,
    chart_type: scatter ? 'scatter' : mode.chart_type,
    ...parseScatterQuery(query),
    display_period: (query.display_period ?? 'monthly') as TrendDisplayPeriod,
    ...measureState,
    lookback_days: parseLookbackDays(query.lookback_days),
    missing_days: query.missing_days === 'zero' || query.missing_days === 'skip' ? query.missing_days : '',
    ...(journal ? parseJournalQuery(query) : EMPTY_JOURNAL_STATE),
    pattern: query.source_type === LEGACY_CATEGORY_SOURCE || journal ? '' : (query.pattern ?? ''),
    since: parseSinceQuery(query.since),
    source_type,
    activity_type_id: query.activity_type_id ?? '',
  }
}

/** The journal source's filters, as URL, query and card config fields; none for another source. */
const journalParamsOf = (state: ChartState): JournalChartFilters =>
  state.source_type === 'journal' ? journalFilters(state) : {}

/** A trend's pattern: the journal takes none. */
const trendPatternOf = (state: ChartState): { pattern?: string } =>
  state.source_type === 'journal' ? {} : { pattern: state.pattern }

const setOriginParams = (params: URLSearchParams, origin: ChartOrigin | null) => {
  if (!origin) return
  params.set('board_id', origin.board_id)
  params.set('section_id', origin.section_id)
  params.set('widget_id', origin.widget_id)
}

/** Sync current state to URL query params, preserving any board-chart origin. */
function syncUrl(state: ChartState, origin: ChartOrigin | null) {
  const params = new URLSearchParams()
  params.set('source_type', state.source_type)
  if (state.pattern) params.set('pattern', state.pattern)
  if (state.activity_type_id) params.set('activity_type_id', state.activity_type_id)
  if (state.since) params.set('since', state.since)
  else params.set('lookback_days', String(state.lookback_days))
  params.set('chart_type', state.chart_type)
  if (state.chart_type === 'scatter') {
    for (const [key, value] of Object.entries(scatterParams(state))) params.set(key, value)
    setOriginParams(params, origin)
    history.replaceState(null, '', `${window.location.pathname}?${params}`)
    return
  }
  const measureTrend = isMeasureTrend(state)
  if (state.chart_type === 'trend') {
    if (!measureTrend) params.set('display_period', state.display_period)
    params.set('half_life_days', String(state.half_life_days))
    if (state.source_type === 'metric' && state.missing_days) params.set('missing_days', state.missing_days)
  } else {
    params.set('bucket_size', state.bucket_size)
  }
  if (!measureTrend && (state.aggregation !== 'count' || state.source_type === 'metric')) {
    params.set('aggregation', state.aggregation)
  }
  if (state.breakdown_fields.length > 0) {
    params.set('breakdown_fields', state.breakdown_fields.join(','))
  }
  for (const [key, value] of Object.entries({ ...measureParams(state), ...journalParamsOf(state) })) {
    params.set(key, value)
  }
  setOriginParams(params, origin)
  history.replaceState(null, '', `${window.location.pathname}?${params}`)
}

/** For a type with list items: chart a measure of them, optionally for one item value (exercise). */
function MeasureControls({
  state,
  typeDef,
  onUpdate,
}: {
  state: ChartState
  typeDef: ActivityTypeDefinition
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const filter = measureFilter(typeDef)
  const filterPath = filter?.path ?? ''
  const muscle = muscleFilterOf(state)
  const exerciseValue = muscle ? '' : state.filter_value
  const musclePath = muscleFilterPath(typeDef.data_schema, state.measure)
  const { data: fieldValues } = useQuery({
    enabled: Boolean(state.measure && filterPath),
    queryFn: () => fetchActivityFieldValues(state.pattern, filterPath),
    queryKey: ['activity-field-values', state.pattern, filterPath],
    staleTime: 5 * 60 * 1000,
  })

  return (
    <>
      <label>
        Measure
        <select
          value={state.measure}
          onChange={(e) =>
            onUpdate(
              measurePatch(
                state.breakdown_fields,
                (e.target as HTMLSelectElement).value as MeasureChoice,
                state.filter_field,
              ),
            )
          }
        >
          <option value="">Duration / count</option>
          {activityMeasures.map((m) => (
            <option key={m} value={m}>
              {activityMeasureLabels[m]}
            </option>
          ))}
        </select>
      </label>
      {state.measure && filter && (
        <label>
          {filter.label}
          <select
            value={exerciseValue}
            onChange={(e) => onUpdate(filterPatch(filter.path, (e.target as HTMLSelectElement).value))}
          >
            <option value="">All</option>
            {exerciseValue && !fieldValues?.values.some((v) => v.value === exerciseValue) && (
              <option value={exerciseValue}>{exerciseValue}</option>
            )}
            {fieldValues?.values.map((v) => (
              <option key={v.value} value={v.value}>
                {v.value}
              </option>
            ))}
          </select>
        </label>
      )}
      {musclePath && state.chart_type !== 'trend' && (
        <MuscleGroupSelect
          value={muscle?.group ?? ''}
          onChange={(group) => onUpdate(muscleFilterPatch(state.breakdown_fields, musclePath, group))}
        />
      )}
    </>
  )
}

/** Whether the account has anyone to break a chart down by. */
const useHasPeople = (): boolean => {
  const { data: count = 0 } = useQuery({
    queryFn: () => fetchPeople({ archived: true }),
    queryKey: [...PEOPLE_KEY, { archived: true }],
    select: (data) => data.people?.length ?? 0,
    staleTime: 5 * 60 * 1000,
  })
  return count > 0
}

const useActivityTypeDef = (state: ChartState): ActivityTypeDefinition | undefined => {
  const { data: activityTypes = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })
  return state.source_type === 'activity_type' && state.pattern
    ? activityTypes.find((d) => d.name === state.pattern)
    : undefined
}

/** Source picker shared between both chart modes. */
function SourcePicker({
  state,
  journalPicker,
  onJournalPicker,
  onUpdate,
}: {
  state: ChartState
  journalPicker: JournalPicker
  onJournalPicker: (picker: JournalPicker) => void
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const typeDef = useActivityTypeDef(state)
  const scatter = state.chart_type === 'scatter'
  const hasPeople = useHasPeople()
  const journal = state.source_type === 'journal'
  const breakdownFields = journal
    ? journalBreakdownOptions(state.breakdown_fields, hasPeople)
    : typeDef && !scatter
      ? breakdownOptions(typeDef, state, hasPeople)
      : []

  return (
    <div class="chart-controls-row">
      <label>
        Source Type
        <select
          value={state.source_type}
          onChange={(e) => {
            const source_type = (e.target as HTMLSelectElement).value as SourceType
            onJournalPicker(undefined)
            onUpdate({
              activity_type_id: '',
              aggregation: sourceDefaultAggregation(source_type),
              breakdown_fields: [],
              ...filterPatch(undefined, ''),
              ...EMPTY_JOURNAL_STATE,
              measure: '',
              missing_days: '',
              pattern: '',
              source_type,
              ...(source_type !== 'activity_type' && scatter ? { chart_type: 'trend' as const } : {}),
            })
          }}
        >
          <option value="activity_type">Activity Type</option>
          <option value="metric">Metric</option>
          <option value="journal">Journal</option>
        </select>
      </label>

      {journal ? (
        <JournalFilterControls
          state={state}
          picker={journalPicker}
          onPicker={onJournalPicker}
          onUpdate={onUpdate}
        />
      ) : (
        <label class="source-picker">
          {state.source_type === 'activity_type' ? (
            <>
              Activity Type
              <ActivityTypePicker
                value={state.pattern}
                onChange={(pattern) =>
                  onUpdate({
                    breakdown_fields: [],
                    pattern,
                    ...(state.measure ? measurePatch([], '') : {}),
                    ...(pattern === state.pattern ? {} : { collapse: false, group_by: '' }),
                  })
                }
                placeholder="Search activity types..."
              />
            </>
          ) : (
            <>
              Metric
              <MetricPicker
                value={state.pattern}
                onChange={(pattern) => onUpdate({ pattern })}
                placeholder="Search metrics..."
              />
            </>
          )}
        </label>
      )}

      {typeDef && !scatter && listFields(typeDef.data_schema).length > 0 && (
        <MeasureControls state={state} typeDef={typeDef} onUpdate={onUpdate} />
      )}

      {breakdownFields.length > 0 && (
        <div class="breakdown-fields">
          <span class="breakdown-label">Breakdown by:</span>
          {breakdownFields.map((field) => (
            <label key={field.name} class="breakdown-checkbox">
              <input
                type="checkbox"
                checked={state.breakdown_fields.includes(field.name)}
                onChange={() =>
                  onUpdate({ breakdown_fields: toggleBreakdownField(state.breakdown_fields, field.name) })
                }
              />
              {field.label}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * A fixed lookback, all time from the source's first day, or "Since…" with a date that is applied only once it
 * leaves a range up to today.
 */
function RangeControl({
  firstDay,
  state,
  onUpdate,
}: {
  firstDay: string | undefined
  state: ChartState
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const [draft, setDraft] = useState(state.since)
  const [error, setError] = useState('')
  const sinceMode = Boolean(state.since)

  const applyDraft = (value: string) => {
    setDraft(value)
    const result = validateSince(value, new Date())
    if ('error' in result) {
      setError(result.error)
      return
    }
    setError('')
    onUpdate({ since: result.since })
  }

  return (
    <>
      <label>
        Lookback
        <select
          value={sinceMode ? SINCE_OPTION : state.lookback_days}
          onChange={(e) => {
            const { value } = e.target as HTMLSelectElement
            setError('')
            if (value === SINCE_OPTION) {
              const since =
                firstDay ?? sinceForLookback(state.lookback_days || CHART_ALL_TIME_FALLBACK_DAYS, new Date())
              setDraft(since)
              onUpdate({ since })
            } else if (Number(value) === CHART_ALL_TIME_LOOKBACK_DAYS) {
              onUpdate({
                bucket_size: allTimeBucket(state.bucket_size),
                lookback_days: Number(value),
                since: '',
              })
            } else {
              onUpdate({ lookback_days: Number(value), since: '' })
            }
          }}
        >
          {LOOKBACK_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
          <option value={SINCE_OPTION}>Since…</option>
        </select>
      </label>
      {sinceMode && (
        <label class={error ? 'chart-since chart-since-invalid' : 'chart-since'}>
          Since
          <input
            type="date"
            value={draft}
            max={localDateKey(new Date())}
            aria-invalid={Boolean(error)}
            onChange={(e) => applyDraft((e.target as HTMLInputElement).value)}
          />
          {error && <span class="chart-since-error">{error}</span>}
        </label>
      )}
    </>
  )
}

/** The sessions scatter's exertion axis, and the field that colours (and can collapse) its dots. */
function ScatterControls({
  state,
  onUpdate,
}: {
  state: ChartState
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const typeDef = useActivityTypeDef(state)
  const groupings = sessionGroupings(categoricalFields(typeDef?.data_schema))
  return (
    <>
      <label>
        Exertion
        <div class="chart-type-toggle">
          {scatterYOptions.map((o) => (
            <button
              key={o.value}
              class={`chart-type-btn ${state.scatter_y === o.value ? 'active' : ''}`}
              onClick={() => onUpdate({ scatter_y: o.value })}
            >
              {o.label}
            </button>
          ))}
        </div>
      </label>
      <label>
        Colour
        <SessionGroupPicker
          fields={groupings}
          value={state.group_by}
          onChange={(group_by) => onUpdate({ collapse: group_by ? state.collapse : false, group_by })}
          noneLabel="None"
        />
      </label>
      {state.group_by && (
        <label class="breakdown-checkbox chart-scatter-collapse">
          <input
            type="checkbox"
            checked={state.collapse}
            onChange={() => onUpdate({ collapse: !state.collapse })}
          />
          One dot per value
        </label>
      )}
    </>
  )
}

function ChartControls({
  firstDay,
  state,
  journalPicker,
  onJournalPicker,
  onUpdate,
}: {
  firstDay: string | undefined
  state: ChartState
  journalPicker: JournalPicker
  onJournalPicker: (picker: JournalPicker) => void
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const measureTrend = isMeasureTrend(state)
  return (
    <div class="chart-controls">
      <div class="chart-controls-row">
        <label>
          Chart Type
          <div class="chart-type-toggle">
            <button
              class={`chart-type-btn ${state.chart_type === 'trend' ? 'active' : ''}`}
              onClick={() =>
                onUpdate(
                  state.measure
                    ? {
                        chart_type: 'trend',
                        half_life_days:
                          state.half_life_days >= 30 ? state.half_life_days : MEASURE_HALF_LIFE_DEFAULT,
                        ...trendFilterPatch(state),
                      }
                    : { chart_type: 'trend' },
                )
              }
            >
              {state.measure ? 'Trend (best)' : 'Trend (EMA)'}
            </button>
            <button
              class={`chart-type-btn ${state.chart_type === 'bar' ? 'active' : ''}`}
              onClick={() => onUpdate({ chart_type: 'bar' })}
            >
              Bar
            </button>
            {state.source_type === 'activity_type' && (
              <button
                class={`chart-type-btn ${state.chart_type === 'scatter' ? 'active' : ''}`}
                onClick={() => onUpdate({ chart_type: 'scatter' })}
              >
                Sessions
              </button>
            )}
          </div>
        </label>
      </div>

      <SourcePicker
        state={state}
        journalPicker={journalPicker}
        onJournalPicker={onJournalPicker}
        onUpdate={onUpdate}
      />

      <div class="chart-controls-row">
        <RangeControl firstDay={firstDay} state={state} onUpdate={onUpdate} />

        {state.chart_type === 'scatter' ? (
          <ScatterControls state={state} onUpdate={onUpdate} />
        ) : state.chart_type === 'trend' ? (
          <>
            {!measureTrend && (
              <label>
                Display Period
                <select
                  value={state.display_period}
                  onChange={(e) =>
                    onUpdate({ display_period: (e.target as HTMLSelectElement).value as TrendDisplayPeriod })
                  }
                >
                  <option value="daily">Per day</option>
                  <option value="weekly">Per week</option>
                  <option value="monthly">Per month</option>
                </select>
              </label>
            )}

            <label>
              Half-life
              <select
                value={state.half_life_days}
                onChange={(e) => onUpdate({ half_life_days: Number((e.target as HTMLSelectElement).value) })}
              >
                {halfLifeOptions(state.measure).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <label>
            Bucket Size
            <select
              value={state.bucket_size}
              onChange={(e) => onUpdate({ bucket_size: (e.target as HTMLSelectElement).value as BucketSize })}
            >
              {BUCKET_SIZE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {!measureTrend && state.chart_type !== 'scatter' && (
          <label>
            Aggregation
            <select
              value={state.aggregation}
              onChange={(e) =>
                onUpdate({ aggregation: (e.target as HTMLSelectElement).value as ChartDataAggregation })
              }
            >
              {aggregationOptions(state.source_type, state.measure).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {state.source_type === 'metric' && state.chart_type === 'trend' && (
          <label>
            Missing days
            <select
              value={state.missing_days}
              onChange={(e) =>
                onUpdate({ missing_days: (e.target as HTMLSelectElement).value as MissingDaysChoice })
              }
            >
              <option value="">Auto (by metric kind)</option>
              <option value="zero">Count as zero</option>
              <option value="skip">Skip</option>
            </select>
          </label>
        )}
      </div>
    </div>
  )
}

const NO_TREND_POINTS: { date: string; value: number }[] = []
const NO_BAR_BUCKETS: { bucket_start: string; value: number }[] = []

/** A journal chart needs no pattern: the journal is its source. */
const hasSource = (params: { activity_type_id?: string; pattern?: string; source_type: string }): boolean =>
  params.source_type === 'journal' || Boolean(params.pattern || params.activity_type_id)

function TrendDisplay({ params, menu }: { params: FetchTrendParams; menu: ComponentChild }) {
  const trendQuery = useQuery({
    enabled: hasSource(params),
    queryFn: () => fetchTrend(params),
    queryKey: ['trend', params],
    staleTime: 5 * 60 * 1000,
  })

  const trendData = trendQuery.data
  const multiSeries = useMemo(() => {
    const names = trendData?.breakdown_series
    const histories = trendData?.breakdown_histories
    if (!names?.length || !histories) return null
    return trendPlotSeries(
      names.map((name, i) => ({
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        data: (histories[name] ?? []).map((p) => ({ date: p.date, value: p.value })),
        name,
      })),
    )
  }, [trendData])
  const single = useMemo(() => trendPlot(trendData?.history ?? NO_TREND_POINTS), [trendData])

  if (!hasSource(params)) return <div class="chart-empty">Select a source to view trend data.</div>
  if (trendQuery.isLoading) return <div class="chart-loading">Loading trend data...</div>
  if (trendQuery.isError || !trendQuery.data) return <div class="chart-error">Failed to load trend data.</div>

  const { breakdown_series, current_value, display_unit } = trendQuery.data

  if (breakdown_series && multiSeries) {
    return (
      <div class="chart-display">
        <div class="chart-display-header">{menu}</div>
        <BreakdownLegend series={breakdown_series} />
        <TrendLineChart
          data={NO_TREND_POINTS}
          color={CHART_PRIMARY}
          height={350}
          multiSeries={multiSeries.series}
          xDomain={multiSeries.xDomain}
        />
      </div>
    )
  }

  return (
    <div class="chart-display">
      <div class="chart-display-header">
        <div class="chart-current-value">
          <span class="chart-current-number">{current_value.toFixed(1)}</span>
          <span class="chart-current-unit">{display_unit}</span>
        </div>
        {menu}
      </div>
      <TrendLineChart data={single.data} xDomain={single.xDomain} color={CHART_PRIMARY} height={350} />
      {params.measure && (
        <p class="chart-caption">
          {activityMeasureLabels[params.measure]}, decaying with a {params.half_life_days}-day half-life
          between sessions.
        </p>
      )}
    </div>
  )
}

function BarDisplay({ params, menu }: { params: FetchChartDataParams; menu: ComponentChild }) {
  const { source_type, pattern, bucket_size, breakdown_fields } = params
  const { journal_entity_types, journal_q, journal_related_id, journal_related_type, journal_tags } = params
  const getBarHref = useMemo(() => {
    if (source_type === 'journal') {
      const filters = {
        journal_entity_types,
        journal_q,
        journal_related_id,
        journal_related_type,
        journal_tags,
      }
      return (info: BarClickInfo) => journalBarHref(info, bucket_size ?? '1d', breakdown_fields, filters)
    }
    return source_type === 'activity_type' && pattern
      ? (info: BarClickInfo) => buildBarDataHref(info, pattern, bucket_size ?? '1d', breakdown_fields)
      : undefined
  }, [
    source_type,
    pattern,
    bucket_size,
    breakdown_fields,
    journal_entity_types,
    journal_q,
    journal_related_id,
    journal_related_type,
    journal_tags,
  ])

  const barQuery = useQuery({
    enabled: hasSource(params),
    queryFn: () => fetchChartData(params),
    queryKey: ['chart-data', params],
    staleTime: 5 * 60 * 1000,
  })

  const result = barQuery.data
  const multiSeries = useMemo(() => {
    const breakdownBuckets = result?.breakdown_buckets
    if (!breakdownBuckets?.length) return null
    return (result?.breakdown_series ?? []).map((name, i) => ({
      color: SERIES_COLORS[i % SERIES_COLORS.length],
      data: breakdownBuckets.map((b) => ({
        bucket_start: b.bucket_start,
        value: b.series[name] ?? 0,
      })),
      name,
    }))
  }, [result])

  if (!hasSource(params)) {
    return <div class="chart-empty">Select a source to view chart data.</div>
  }

  if (barQuery.isLoading) {
    return <div class="chart-loading">Loading chart data...</div>
  }

  if (barQuery.isError) {
    return <div class="chart-error">Failed to load chart data.</div>
  }

  if (multiSeries) {
    return (
      <div class="chart-display">
        <div class="chart-display-header">{menu}</div>
        <BreakdownLegend series={result?.breakdown_series ?? []} />
        <BarChart
          data={NO_BAR_BUCKETS}
          height={350}
          bucketSize={params.bucket_size}
          rangeStart={params.start}
          rangeEnd={params.end}
          getBarHref={getBarHref}
          multiSeries={multiSeries}
          stacked={
            source_type === 'journal' ||
            muscleGroupFilter(params.filter_field, params.filter_value) !== undefined
          }
        />
      </div>
    )
  }

  const buckets = result?.buckets ?? NO_BAR_BUCKETS

  return (
    <div class="chart-display">
      <div class="chart-display-header">{menu}</div>
      <BarChart
        data={buckets}
        color={CHART_PRIMARY}
        height={350}
        bucketSize={params.bucket_size}
        rangeStart={params.start}
        rangeEnd={params.end}
        getBarHref={getBarHref}
      />
    </div>
  )
}

const NO_SESSIONS: never[] = []

const sessionHref = (p: ScatterPoint): string => `/detail/activity/${p.id}`

function ScatterDisplay({
  state,
  start,
  end,
  onUpdate,
}: {
  state: ChartState
  start: string
  end: string
  onUpdate: (patch: Partial<ChartState>) => void
}) {
  const { route } = useLocation()
  const typeDef = useActivityTypeDef(state)
  const [highlight, setHighlight] = useState<string | undefined>(undefined)
  const groupBy = state.group_by || undefined
  const sessionsQuery = useQuery({
    enabled: Boolean(state.pattern),
    queryFn: () => fetchActivitySessions(state.pattern, { end, group_by: groupBy, start }),
    queryKey: ['activity-sessions', state.pattern, groupBy, start, end],
    staleTime: 5 * 60 * 1000,
  })

  const field = sessionGroupings(categoricalFields(typeDef?.data_schema)).find((f) => f.name === groupBy)
  const fieldName = field ? fieldLabel(field) : groupBy
  const labelOf = useCallback(
    (key: string) => (key === NONE_KEY ? `No ${(fieldName ?? 'value').toLowerCase()}` : key),
    [fieldName],
  )

  const data = sessionsQuery.data
  const sessionPoints = useMemo(
    () =>
      buildSessionPoints(
        data?.sessions ?? NO_SESSIONS,
        state.scatter_y,
        groupBy ? sessionGroupKeys(data?.groups) : undefined,
      ),
    [data, state.scatter_y, groupBy],
  )
  const collapsed = Boolean(groupBy) && state.collapse
  const points = useMemo(
    () => (collapsed ? collapsePoints(sessionPoints.points) : sessionPoints.points),
    [collapsed, sessionPoints],
  )
  const legend = useMemo(() => buildLegend(sessionPoints.points, labelOf), [sessionPoints, labelOf])
  const onSessionClick = useCallback((p: ScatterPoint) => route(sessionHref(p)), [route])
  const onGroupClick = useCallback(
    (p: ScatterPoint) => {
      setHighlight(legendKeyOf(p.group, legend.entries))
      onUpdate({ collapse: false })
    },
    [legend, onUpdate],
  )

  if (!state.pattern) return <div class="chart-empty">Select an activity type to plot its sessions.</div>
  if (sessionsQuery.isLoading) return <div class="chart-loading">Loading sessions...</div>
  if (sessionsQuery.isError || !data) return <div class="chart-error">Failed to load sessions.</div>

  const shownHighlight = legend.entries.some((e) => e.key === highlight) ? highlight : undefined
  const caption = missingCaption(sessionPoints, state.scatter_y)

  return (
    <div class="chart-display">
      {legend.entries.length > 0 && (
        <div class="session-scatter-legend" role="group" aria-label={fieldName}>
          {legend.entries.map((e) => (
            <button
              key={e.key}
              type="button"
              class={`session-scatter-legend-item${shownHighlight && shownHighlight !== e.key ? ' dimmed' : ''}`}
              aria-pressed={shownHighlight === e.key}
              onClick={() => setHighlight(shownHighlight === e.key ? undefined : e.key)}
            >
              <span class="session-scatter-legend-dot" style={{ background: e.color }} />
              {e.label}
              <span class="session-scatter-legend-count">{e.count}</span>
            </button>
          ))}
        </div>
      )}
      <SessionScatterChart
        points={points}
        y={state.scatter_y}
        collapsed={collapsed}
        colorOf={legend.colorOf}
        entries={legend.entries}
        highlight={shownHighlight}
        labelOf={labelOf}
        sessionHref={sessionHref}
        onSessionClick={onSessionClick}
        onGroupClick={onGroupClick}
      />
      {caption.length > 0 && <p class="chart-caption">{caption.join(' ')}</p>}
    </div>
  )
}

/**
 * Build a dashboard widget config from the current chart state. Pass `id` to
 * update an existing widget in place; omit it to create a new one.
 */
function buildWidgetFromState(
  state: ChartState,
  title: string,
  id: string = newWidgetId(),
  maskedBreakdownFields: string[] = [],
): DashboardWidget {
  // Only mask fields that are actually part of the breakdown.
  const masked = maskedBreakdownFields.filter((f) => state.breakdown_fields.includes(f))
  const range = {
    lookback_days: chartRange(state, new Date()).lookback_days,
    ...(state.since ? { since: state.since } : {}),
  }
  const breakdownConfig = {
    ...(state.breakdown_fields.length ? { breakdown_fields: state.breakdown_fields } : {}),
    ...(masked.length ? { masked_breakdown_fields: masked } : {}),
  }
  const journalConfig = journalParamsOf(state)

  if (state.chart_type === 'bar') {
    return {
      config: {
        aggregation: state.aggregation,
        ...breakdownConfig,
        bucket_size: state.bucket_size,
        ...measureParams(state),
        ...range,
        ...(state.pattern ? { pattern: state.pattern } : {}),
        source_type: state.source_type,
        ...(state.activity_type_id ? { tag_definition_id: state.activity_type_id } : {}),
        ...journalConfig,
        ...(title ? { title } : {}),
      },
      id,
      type: 'bar_chart',
    } as DashboardWidget
  }

  return {
    config: {
      ...(state.measure
        ? measureParams(state)
        : { aggregation: trendAggregation(state.aggregation), display_period: state.display_period }),
      ...breakdownConfig,
      half_life_days: state.half_life_days,
      ...range,
      ...(state.source_type === 'metric' && state.missing_days ? { missing_days: state.missing_days } : {}),
      ...trendPatternOf(state),
      source_type: state.source_type,
      ...(state.activity_type_id ? { tag_definition_id: state.activity_type_id } : {}),
      ...journalConfig,
      ...(title ? { title } : {}),
    },
    id,
    type: 'trend_chart',
  } as DashboardWidget
}

/** The Goals page prefilled with a goal on this chart: its trend, or its measure for a measure's bars. */
function chartGoalHref(state: ChartState): string | undefined {
  const trendOnMuscleGroup = state.chart_type === 'trend' && muscleFilterOf(state)
  if (state.source_type === 'journal' || !state.pattern || trendOnMuscleGroup) return undefined
  if (state.chart_type === 'trend') {
    return goalsHref({
      ...(state.measure
        ? measureParams(state)
        : { aggregation: trendAggregation(state.aggregation), display_period: state.display_period }),
      half_life_days: state.half_life_days,
      new: 'trend',
      pattern: state.pattern,
      source_type: state.source_type,
    })
  }
  return state.measure
    ? goalsHref({
        activity_type: state.pattern,
        ...measureParams(state),
        measure: state.measure,
        new: 'measure',
      })
    : undefined
}

/** What a chart card saved without a title is called, as the title field's placeholder. */
const defaultChartTitle = (state: ChartState): string =>
  journalChartTitle({
    ...journalFilters(state),
    aggregation: state.aggregation,
    source_type: state.source_type,
  }) ||
  state.pattern ||
  'Chart title'

/**
 * Bottom-of-page control shown when the user navigated here from a board chart.
 * Lets them replace that widget in place with the current chart configuration,
 * optionally under a new title.
 */
function UpdateChartOnBoard({ state, origin }: { state: ChartState; origin: ChartOrigin }) {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const isHome = origin.board_id === 'home'
  const [expanded, setExpanded] = useState(false)
  const [title, setTitle] = useState('')
  const [masked, setMasked] = useState<string[]>([])

  const toggleMasked = (field: string) =>
    setMasked((prev) => (prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field]))

  const dashboardQuery = useQuery({
    enabled: isHome,
    queryFn: fetchDashboard,
    queryKey: ['dashboard'],
    staleTime: 5 * 60 * 1000,
  })

  const sharedQuery = useQuery({
    enabled: !isHome,
    queryFn: listSharedDashboards,
    queryKey: ['sharedDashboards'],
    staleTime: 60 * 1000,
  })

  const shared = isHome ? undefined : sharedQuery.data?.find((d) => d.id === origin.board_id)
  const targetConfig: DashboardConfig | undefined = isHome ? dashboardQuery.data : shared?.config
  const boardName = isHome ? 'home dashboard' : shared?.name
  const section = targetConfig?.sections.find((s) => s.id === origin.section_id)
  const existingWidget = section?.widgets.find((w) => w.id === origin.widget_id)

  // Where to send the user after a successful update: the board they came from.
  const destination = boardReturnPath(origin, auth.value.user, shared?.slug)

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (!targetConfig) return
      const widget = buildWidgetFromState(state, title.trim(), origin.widget_id, masked)
      const nextConfig = replaceWidgetInConfig(targetConfig, origin.section_id, origin.widget_id, widget)
      if (isHome) await saveDashboard(nextConfig)
      else await updateSharedDashboard(origin.board_id, { config: nextConfig })
    },
    onError: () => alert('Failed to update the chart. Please try again.'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] })
      void queryClient.invalidateQueries({ queryKey: ['sharedDashboards'] })
      route(destination)
    },
  })

  // The origin no longer resolves to a real widget (widget/section/board removed).
  if (!section || !existingWidget) return null

  const label = `Update Chart in ${boardName} / ${section.title}`

  if (!expanded) {
    return (
      <div class="add-to-dashboard-row">
        <button
          class="btn-add-to-dashboard"
          onClick={() => {
            setTitle(chartWidgetTitle(existingWidget) ?? '')
            setMasked(initialMaskedFields(state.breakdown_fields, existingWidget))
            setExpanded(true)
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
            <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
          </svg>
          {label}
        </button>
      </div>
    )
  }

  return (
    <div class="chart-goal-form">
      <h3>{label}</h3>
      <p class="goal-form-description">
        Replace this chart on <strong>{boardName}</strong> with the current configuration. You'll be taken
        back to the dashboard.
      </p>
      <div class="goal-form-fields">
        <label style={{ flex: 1 }}>
          Title (optional)
          <input
            class="chart-update-title"
            type="text"
            value={title}
            onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
            placeholder={defaultChartTitle(state)}
          />
        </label>
      </div>
      <BreakdownMaskPicker fields={state.breakdown_fields} masked={masked} onToggle={toggleMasked} />
      <JournalFiltersNote
        shared={!isHome}
        source={{ ...journalFilters(state), source_type: state.source_type }}
      />
      <div class="goal-form-actions">
        <button class="btn-cancel" onClick={() => setExpanded(false)}>
          Cancel
        </button>
        <button class="btn-save" disabled={updateMutation.isPending} onClick={() => updateMutation.mutate()}>
          {updateMutation.isPending ? 'Updating...' : 'Update Chart'}
        </button>
      </div>
    </div>
  )
}

// eslint-disable-next-line complexity -- chart page with multiple feature sections
export function Chart() {
  const isLoggedIn = auth.value.token
  const { query } = useLocation()
  const [state, setState] = useState(() => parseQuery(query))
  const [origin] = useState(() => parseChartOrigin(query))
  const [journalPicker, setJournalPicker] = useState<JournalPicker>(undefined)
  const [legacyCategoryPath, setLegacyCategoryPath] = useState(() =>
    query.source_type === LEGACY_CATEGORY_SOURCE ? (query.pattern ?? '') : null,
  )

  const handleUpdate = useCallback(
    (patch: Partial<ChartState>) => {
      const next = { ...state, ...patch }
      setState(next)
      syncUrl(next, origin)
    },
    [state, origin],
  )

  const { data: screentimeCategories } = useQuery({
    enabled: Boolean(isLoggedIn) && legacyCategoryPath !== null,
    queryFn: fetchScreentimeCategories,
    queryKey: ['screentime-categories'],
    staleTime: 5 * 60 * 1000,
  })

  useEffect(() => {
    if (legacyCategoryPath === null || !screentimeCategories) return
    setLegacyCategoryPath(null)
    handleUpdate(
      mapLegacyCategorySource(
        {
          aggregation: query.aggregation as TrendAggregation | undefined,
          pattern: legacyCategoryPath,
        },
        screentimeCategories,
      ),
    )
  }, [legacyCategoryPath, screentimeCategories, handleUpdate, query.aggregation])

  const firstDaySource = {
    ...trendPatternOf(state),
    ...(state.activity_type_id ? { activity_type_id: state.activity_type_id } : {}),
    ...journalParamsOf(state),
    source_type: state.source_type,
  }
  const { firstDay, pending: firstDayPending } = useChartFirstDay(
    firstDaySource,
    Boolean(isLoggedIn) && isAllTime(state.lookback_days, state.since) && hasSource(firstDaySource),
  )

  if (!isLoggedIn) {
    return (
      <div class="page page--full chart-page">
        <div class="chart-login-prompt">
          <h2>Please log in to explore charts</h2>
          <a href="/login">Log in</a>
        </div>
      </div>
    )
  }

  const { end, lookback_days, start } = useMemo(
    () => chartRange({ lookback_days: state.lookback_days, since: state.since }, new Date(), firstDay),
    [state.lookback_days, state.since, firstDay],
  )
  const scatter = state.chart_type === 'scatter'
  const journal = state.source_type === 'journal'
  const journalParams = journalParamsOf(state)
  const menu =
    !scatter && (journal || state.pattern || state.activity_type_id) ? (
      <ChartMenu
        widget={(title, masked) => buildWidgetFromState(state, title, undefined, masked)}
        breakdownFields={state.breakdown_fields}
        goalHref={chartGoalHref(state)}
      />
    ) : null

  return (
    <div class="page page--full chart-page">
      <h1>Chart Explorer</h1>
      <p class="chart-page-description">
        Explore time-weighted averages (EMA) or raw bucketed data for activity types and metrics. Screentime
        categories are activity types too. Toggle between Trend and Bar chart modes, or plot an activity
        type's Sessions by length and exertion. A measure of an activity's list items, such as an exercise's
        e1RM, charts as bars or as its decaying best. The Journal source counts your entries or the words in
        them, filtered and broken down by tag or by who they are about.
      </p>

      <ChartControls
        firstDay={firstDay}
        state={state}
        journalPicker={journalPicker}
        onJournalPicker={setJournalPicker}
        onUpdate={handleUpdate}
      />
      {journal && (
        <JournalFilterPickers
          state={state}
          picker={journalPicker}
          onPicker={setJournalPicker}
          onUpdate={handleUpdate}
        />
      )}

      {firstDayPending && state.chart_type !== 'trend' ? (
        <div class="chart-loading">Loading chart data...</div>
      ) : scatter ? (
        <ScatterDisplay key={state.group_by} state={state} start={start} end={end} onUpdate={handleUpdate} />
      ) : state.chart_type === 'trend' ? (
        <TrendDisplay
          menu={menu}
          params={{
            ...(state.measure
              ? measureParams(state)
              : { aggregation: trendAggregation(state.aggregation), display_period: state.display_period }),
            breakdown_fields: state.breakdown_fields.length > 0 ? state.breakdown_fields : undefined,
            half_life_days: state.half_life_days,
            lookback_days,
            ...(state.source_type === 'metric' && state.missing_days
              ? { missing_days: state.missing_days }
              : {}),
            ...trendPatternOf(state),
            ...journalParams,
            source_type: state.source_type,
            ...(state.activity_type_id ? { activity_type_id: state.activity_type_id } : {}),
          }}
        />
      ) : (
        <BarDisplay
          menu={menu}
          params={{
            aggregation: state.aggregation,
            breakdown_fields: state.breakdown_fields.length > 0 ? state.breakdown_fields : undefined,
            bucket_size: state.bucket_size,
            end,
            ...measureParams(state),
            pattern: state.pattern || undefined,
            source_type: state.source_type,
            start,
            ...(state.activity_type_id ? { activity_type_id: state.activity_type_id } : {}),
            ...journalParams,
          }}
        />
      )}

      {origin && !scatter && <UpdateChartOnBoard state={state} origin={origin} />}
    </div>
  )
}
