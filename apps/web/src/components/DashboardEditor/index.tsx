import {
  activityMeasureLabels,
  type DashboardWidget,
  dayOverviewDefaultMetrics,
  recordMeasures,
  type SectionType,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { tagList } from '../../pages/Journal/journal-list'
import { fetchCorrelationSelectors } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { SPARKLINE_DEFAULT_COLOR } from '../../theme'
import { getMetricDisplayName } from '../../utils/metricLabels'
import { ActivityTypePicker } from '../ActivityTypePicker'
import { MetricPicker } from '../MetricPicker'
import { ActivityTimerConfigForm } from './ActivityTimerConfigForm'
import { ChallengeCardConfigForm } from './ChallengeCardConfigForm'
import { type ConfigValues, editConfigValues, withConfigValue } from './configValues'
import { FitnessScorecardConfigForm } from './FitnessScorecardConfigForm'
import { offeredWidgetTypes } from './periodWidgets'
import { RecentActivitiesConfigForm } from './RecentActivitiesConfigForm'
import { blankRequiredFields } from './requiredConfig'
import { DAY_OVERVIEW_VISITOR_WARNING, VisibleToVisitorsField } from './VisibleToVisitorsField'
import './style.css'

const JOURNAL_CONFIG_KEYS = [
  'journal_entity_types',
  'journal_q',
  'journal_related_id',
  'journal_related_type',
  'journal_tags',
] as const

/** A trend card's config on another source: the journal takes no pattern, the others no journal filters. */
const withTrendSource = (config: ConfigValues, source_type: string): ConfigValues => {
  const rest = Object.fromEntries(
    Object.entries(config).filter(
      ([key]) => !(JOURNAL_CONFIG_KEYS as readonly string[]).includes(key) && key !== 'pattern',
    ),
  )
  return source_type === 'journal'
    ? { ...rest, source_type }
    : { ...rest, ...(config.pattern === undefined ? {} : { pattern: config.pattern }), source_type }
}

/** The journal tags a chart counts, typed comma-separated and kept as stored tags. */
function JournalTagsInput({ value, onChange }: { value: string; onChange: (tags: string) => void }) {
  const [text, setText] = useState(value)
  return (
    <input
      type="text"
      value={text}
      onInput={(e) => {
        const raw = (e.target as HTMLInputElement).value
        setText(raw)
        onChange(tagList(raw).join(','))
      }}
      placeholder="e.g., travel, work"
    />
  )
}

type DashboardEditorProps = {
  sectionId: string
  sectionType: SectionType
  onClose: () => void
  /** A period dashboard: hide the widgets that have no meaning for a past period. */
  periodMode?: boolean
  /** A dashboard other than the home one, which visitors may see once it is published. */
  sharedBoard?: boolean
} & (
  | { onAddWidget: (widget: DashboardWidget) => void; onSaveWidget?: never; widget?: never }
  | { onAddWidget?: never; onSaveWidget: (widget: DashboardWidget) => void; widget: DashboardWidget }
)

const metricCardUnits: Record<string, string> = {
  body_fat: '%',
  hrv_30day: 'ms',
  hrv_7day: 'ms',
  rhr_30day: 'bpm',
  rhr_7day: 'bpm',
  weight: 'kg',
  zone2_weekly: 'min',
}

const generateWidgetId = () => `widget-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

interface WidgetTemplate {
  type: DashboardWidget['type']
  label: string
  description: string
  defaultConfig: () => DashboardWidget['config']
  allowedSections: SectionType[]
  /** Charts are edited on the Chart page. */
  hasSettings?: false
}

const widgetTemplates: WidgetTemplate[] = [
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({
      metric: 'hrv_7day',
      title: 'HRV (7-day)',
      unit: 'ms',
    }),
    description: 'Display a single metric value with optional trend',
    label: 'Metric Card',
    type: 'metric_card',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({
      color: SPARKLINE_DEFAULT_COLOR,
      lookback_days: 30,
      metric: 'sleep_score',
    }),
    description: 'Metric value with a mini chart',
    label: 'Sparkline Card',
    type: 'sparkline_card',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({}),
    description: 'Latest sleep: score, stages, vitals',
    label: 'Last night',
    type: 'last_sleep',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({}),
    description: 'Sleep owed against your sleep need, with its severity and the last two weeks',
    label: 'Sleep debt',
    type: 'sleep_debt',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({
      measure: 'e1rm',
      pattern: 'strength_training',
      source_type: 'activity_type',
    }),
    description: 'Best value of an activity measure, with the date it was reached',
    label: 'Record Card',
    type: 'record_card',
  },
  {
    allowedSections: ['metrics', 'charts'],
    defaultConfig: () => ({
      lookback_days: 30,
      pattern: 'exercise',
    }),
    description: 'Sessions, time, distance and pace of one activity type; sleep stages for sleep',
    label: 'Activity card',
    type: 'activity_type_card',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({ limit: 3, source: 'media_artist' }),
    description: 'Total music plays, screen time or place visits, with the top entries',
    label: 'Top list',
    type: 'top_list_card',
  },
  {
    allowedSections: ['metrics'],
    defaultConfig: () => ({}),
    description: 'Nights at home and away, distinct places and the most visited',
    label: 'Places card',
    type: 'places_card',
  },
  {
    allowedSections: ['metrics', 'charts'],
    defaultConfig: () => ({
      lookback_days: 7,
    }),
    description: 'Workout, sleep, and meditation stats',
    label: 'Activity Summary',
    type: 'activity_summary',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({
      display_period: 'monthly',
      half_life_days: 15,
      lookback_days: 90,
      pattern: 'coffee',
      source_type: 'activity_type',
    }),
    description: 'EMA trend visualization for activity types, metrics or the journal',
    label: 'Trend Chart',
    type: 'trend_chart',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({
      bucket_size: '1d',
      lookback_days: 30,
      pattern: 'coffee',
      source_type: 'activity_type',
    }),
    description: 'Bucketed bar chart for activity types, metrics, or categories',
    hasSettings: false,
    label: 'Bar Chart',
    type: 'bar_chart',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({ metrics: [...dayOverviewDefaultMetrics], window: 'rolling_24h' }),
    description: 'Stress, Body Battery, sleep and activities of one day on one time axis',
    label: 'Day overview',
    type: 'day_overview',
  },
  {
    allowedSections: ['metrics', 'charts'],
    defaultConfig: () => ({ limit: 5, window: 'today' }),
    description: "Your latest activities: today's, or the most recent ones",
    label: 'Latest activities',
    type: 'recent_activities',
  },
  {
    allowedSections: ['metrics', 'charts'],
    defaultConfig: () => ({ show: 'areas' }),
    description: 'Your fitness score, its areas and, if you like, each test.',
    label: 'Fitness scorecard',
    type: 'fitness_scorecard',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({}),
    description: 'The race chart and leaderboard of a challenge you host or joined',
    label: 'Challenge',
    type: 'challenge_card',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({
      layers: [
        { bucket_size: '1w', kind: 'bars', pattern: 'coffee', source_type: 'activity_type' },
        { display_period: 'weekly', kind: 'trend', pattern: 'coffee', source_type: 'activity_type' },
      ],
      lookback_days: 90,
    }),
    description: 'Bars and trend lines over one time axis',
    hasSettings: false,
    label: 'Combined Chart',
    type: 'combined_chart',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({
      activity: 'exercise',
      activity_type: 'activity_type',
      period_days: 90,
    }),
    description: 'Activity impact on HRV/HR timeline',
    label: 'Correlation Impact',
    type: 'correlation',
  },
  {
    allowedSections: ['charts'],
    defaultConfig: () => ({
      lookback_days: 7,
      show_targets: true,
    }),
    description: 'Heart rate zone progress bars with targets',
    label: 'HR Zones',
    type: 'hr_zones',
  },
  {
    allowedSections: ['metrics', 'charts'],
    defaultConfig: () => ({
      compact: false,
    }),
    description: 'Progress bars showing goal achievement',
    label: 'Goal Progress',
    type: 'goal_progress',
  },
  {
    allowedSections: ['links'],
    defaultConfig: () => ({
      href: '/timeline',
      icon: 'timeline',
      label: 'Timeline',
    }),
    description: 'Navigation card to another page',
    label: 'Quick Link',
    type: 'quick_link',
  },
  {
    allowedSections: ['metrics', 'links'],
    defaultConfig: () => ({ activity_types: [] }),
    description: 'Start and stop a timer for your activities with one tap',
    label: 'Activity timers',
    type: 'activity_timer',
  },
]

const templateOf = (type: DashboardWidget['type']) => widgetTemplates.find((t) => t.type === type)

export const widgetHasSettings = (type: DashboardWidget['type'], periodMode: boolean): boolean => {
  const template = templateOf(type)
  return (
    template !== undefined &&
    template.hasSettings !== false &&
    offeredWidgetTypes([template], periodMode).length > 0
  )
}

const linkOptions = [
  { icon: 'timeline', label: 'Timeline', value: '/timeline' },
  { icon: 'sleep', label: 'Sleep', value: '/sleep' },
  { icon: 'correlations', label: 'Correlations', value: '/correlations' },
  { icon: 'goals', label: 'Goals', value: '/goals' },
  { icon: 'places', label: 'Places', value: '/places' },
  { icon: 'trends', label: 'Chart', value: '/chart' },
  { icon: 'settings', label: 'Settings', value: '/settings' },
]

const topListSourceOptions = [
  { label: 'Music: artists', value: 'media_artist' },
  { label: 'Music: albums', value: 'media_album' },
  { label: 'Music: tracks', value: 'media_track' },
  { label: 'Screen time: apps', value: 'screentime_app' },
  { label: 'Places: visits', value: 'place' },
] as const

const isMediaTopListSource = (source: string) => source.startsWith('media_')

const SensitivityFlagField = ({ value, onChange }: { value: string; onChange: (flag: string) => void }) => {
  const { data: selectors } = useQuery({
    queryFn: fetchCorrelationSelectors,
    queryKey: ['correlationSelectors'],
    staleTime: 5 * 60_000,
  })
  return (
    <div class="form-group">
      <label>Sensitivity flag</label>
      <select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
        {value === '' && <option value="">Pick a flag</option>}
        {selectors?.sensitivities.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/** A text field whose key is dropped from the config while blank, so an optional `min(1)` field stays valid. */
const OptionalTextField = ({
  configKey,
  configValues,
  label,
  placeholder,
  setConfigValues,
}: {
  configKey: string
  configValues: Record<string, unknown>
  label: string
  placeholder: string
  setConfigValues: (update: (prev: Record<string, unknown>) => Record<string, unknown>) => void
}) => (
  <div class="form-group">
    <label>{label}</label>
    <input
      type="text"
      value={(configValues[configKey] as string) ?? ''}
      onChange={(e) => {
        const value = (e.target as HTMLInputElement).value
        setConfigValues(({ [configKey]: _dropped, ...rest }) =>
          value.trim() ? { ...rest, [configKey]: value } : rest,
        )
      }}
      placeholder={placeholder}
    />
  </div>
)

export function DashboardEditor({
  sectionType,
  onAddWidget,
  onSaveWidget,
  onClose,
  periodMode = false,
  sharedBoard = false,
  widget: existingWidget,
}: DashboardEditorProps) {
  useHeldPage()
  const [selectedTemplate, setSelectedTemplate] = useState<WidgetTemplate | null>(
    () => (existingWidget && templateOf(existingWidget.type)) ?? null,
  )
  const [configValues, setConfigValues] = useState<Record<string, unknown>>(() => {
    const template = existingWidget && templateOf(existingWidget.type)
    return template
      ? editConfigValues(template.defaultConfig() as Record<string, unknown>, existingWidget.config)
      : {}
  })

  const availableTemplates = offeredWidgetTypes(
    widgetTemplates.filter((t) => t.allowedSections.includes(sectionType)),
    periodMode,
  )

  const handleSelectTemplate = (template: WidgetTemplate) => {
    setSelectedTemplate(template)
    setConfigValues(template.defaultConfig() as Record<string, unknown>)
  }

  const blankFields = selectedTemplate ? blankRequiredFields(selectedTemplate.type, configValues) : []

  const handleSubmit = () => {
    if (!selectedTemplate || blankFields.length > 0) return

    const widget = {
      config: configValues,
      id: existingWidget?.id ?? generateWidgetId(),
      type: selectedTemplate.type,
    } as DashboardWidget

    if (existingWidget) onSaveWidget(widget)
    else onAddWidget(widget)
  }

  const updateConfig = (key: string, value: unknown) => {
    setConfigValues((prev) => ({ ...prev, [key]: value }))
  }

  // eslint-disable-next-line complexity -- TODO: refactor
  const renderConfigForm = () => {
    if (!selectedTemplate) return null

    switch (selectedTemplate.type) {
      case 'metric_card':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Metric</label>
              <MetricPicker
                value={(configValues.metric as string) ?? 'hrv_7day'}
                onChange={(metric) => {
                  updateConfig('metric', metric)
                  updateConfig('title', getMetricDisplayName(metric))
                  updateConfig('unit', metricCardUnits[metric] ?? '')
                }}
              />
            </div>
            <div class="form-group">
              <label>Title</label>
              <input
                type="text"
                value={(configValues.title as string) ?? ''}
                onChange={(e) => updateConfig('title', (e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="form-group">
              <label>Unit (optional)</label>
              <input
                type="text"
                value={(configValues.unit as string) ?? ''}
                onChange={(e) => updateConfig('unit', (e.target as HTMLInputElement).value)}
                placeholder="e.g., ms, bpm"
              />
            </div>
          </div>
        )

      case 'sparkline_card':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Metric</label>
              <MetricPicker
                value={(configValues.metric as string) ?? 'sleep_score'}
                onChange={(metric) => updateConfig('metric', metric)}
              />
            </div>
            <div class="form-group">
              <label>Lookback Days</label>
              <input
                type="number"
                value={(configValues.lookback_days as number) ?? 30}
                onChange={(e) =>
                  updateConfig('lookback_days', parseInt((e.target as HTMLInputElement).value, 10))
                }
                min={7}
                max={365}
              />
            </div>
            <div class="form-group">
              <label>Color</label>
              <input
                type="color"
                value={(configValues.color as string) ?? SPARKLINE_DEFAULT_COLOR}
                onChange={(e) => updateConfig('color', (e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
        )

      case 'activity_summary':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Lookback Days</label>
              <input
                type="number"
                value={(configValues.lookback_days as number) ?? 7}
                onChange={(e) =>
                  updateConfig('lookback_days', parseInt((e.target as HTMLInputElement).value, 10))
                }
                min={1}
                max={30}
              />
            </div>
          </div>
        )

      case 'trend_chart':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Source Type</label>
              <select
                value={(configValues.source_type as string) ?? 'activity_type'}
                onChange={(e) =>
                  setConfigValues((prev) => withTrendSource(prev, (e.target as HTMLSelectElement).value))
                }
              >
                <option value="activity_type">Activity Type</option>
                <option value="metric">Metric</option>
                <option value="journal">Journal</option>
              </select>
            </div>
            {(configValues.source_type as string) === 'journal' ? (
              <div class="form-group">
                <label>Tags (comma-separated)</label>
                <JournalTagsInput
                  value={(configValues.journal_tags as string) ?? ''}
                  onChange={(tags) => setConfigValues((prev) => withConfigValue(prev, 'journal_tags', tags))}
                />
              </div>
            ) : (
              <div class="form-group">
                <label>{(configValues.source_type as string) === 'metric' ? 'Metric' : 'Pattern'}</label>
                {(configValues.source_type as string) === 'metric' ? (
                  <MetricPicker
                    value={(configValues.pattern as string) ?? ''}
                    onChange={(metric) => updateConfig('pattern', metric)}
                    placeholder="Search metrics..."
                  />
                ) : (
                  <ActivityTypePicker
                    value={(configValues.pattern as string) ?? ''}
                    onChange={(activityType) => updateConfig('pattern', activityType)}
                    placeholder="e.g., coffee, exercise"
                  />
                )}
              </div>
            )}
            <div class="form-group">
              <label>Display Period</label>
              <select
                value={(configValues.display_period as string) ?? 'monthly'}
                onChange={(e) => updateConfig('display_period', (e.target as HTMLSelectElement).value)}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </div>
          </div>
        )

      case 'record_card':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Activity Type</label>
              <ActivityTypePicker
                value={(configValues.pattern as string) ?? ''}
                onChange={(activityType) => updateConfig('pattern', activityType)}
                placeholder="e.g., strength_training"
              />
            </div>
            <div class="form-group">
              <label>Measure</label>
              <select
                value={(configValues.measure as string) ?? 'e1rm'}
                onChange={(e) => updateConfig('measure', (e.target as HTMLSelectElement).value)}
              >
                {recordMeasures.map((m) => (
                  <option key={m} value={m}>
                    {activityMeasureLabels[m]}
                  </option>
                ))}
              </select>
            </div>
            <div class="form-group">
              <label>Exercise (optional)</label>
              <input
                type="text"
                value={(configValues.filter_value as string) ?? ''}
                onChange={(e) => {
                  const value = (e.target as HTMLInputElement).value.trim()
                  setConfigValues(({ filter_field: _field, filter_value: _value, ...rest }) =>
                    value ? { ...rest, filter_field: 'sets.exercise', filter_value: value } : rest,
                  )
                }}
                placeholder="e.g., Bench Press"
              />
            </div>
          </div>
        )

      case 'activity_type_card':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Activity Type</label>
              <ActivityTypePicker
                value={(configValues.pattern as string) ?? ''}
                onChange={(activityType) => updateConfig('pattern', activityType)}
                placeholder="e.g., running, sleep"
              />
            </div>
            <div class="form-group">
              <label>Title</label>
              <input
                type="text"
                value={(configValues.title as string) ?? ''}
                onChange={(e) => {
                  const value = (e.target as HTMLInputElement).value
                  setConfigValues(({ title: _title, ...rest }) =>
                    value.trim() ? { ...rest, title: value } : rest,
                  )
                }}
                placeholder="Defaults to the activity type name"
              />
            </div>
            <div class="form-group">
              <label>Exercise (optional)</label>
              <input
                type="text"
                value={(configValues.filter_value as string) ?? ''}
                onChange={(e) => {
                  const value = (e.target as HTMLInputElement).value.trim()
                  setConfigValues(({ filter_field: _field, filter_value: _value, ...rest }) =>
                    value ? { ...rest, filter_field: 'sets.exercise', filter_value: value } : rest,
                  )
                }}
                placeholder="e.g., Bench Press"
              />
            </div>
            <div class="form-group">
              <label>Show</label>
              <select
                value={(configValues.speed_display as string) ?? ''}
                onChange={(e) => {
                  const value = (e.target as HTMLSelectElement).value
                  setConfigValues(({ speed_display: _display, ...rest }) =>
                    value ? { ...rest, speed_display: value } : rest,
                  )
                }}
              >
                <option value="">Default for the type</option>
                <option value="pace">Pace (min/km)</option>
                <option value="speed">Speed (km/h)</option>
              </select>
            </div>
          </div>
        )

      case 'top_list_card':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Source</label>
              <select
                value={(configValues.source as string) ?? 'media_artist'}
                onChange={(e) => {
                  const value = (e.target as HTMLSelectElement).value
                  setConfigValues((prev) => {
                    if (isMediaTopListSource(value)) return { ...prev, source: value }
                    const { media_source: _mediaSource, ...rest } = prev
                    return { ...rest, source: value }
                  })
                }}
              >
                {topListSourceOptions.map(({ label, value }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            {isMediaTopListSource((configValues.source as string) ?? 'media_artist') && (
              <div class="form-group">
                <label>Plays from</label>
                <select
                  value={(configValues.media_source as string) ?? ''}
                  onChange={(e) => {
                    const value = (e.target as HTMLSelectElement).value
                    setConfigValues(({ media_source: _mediaSource, ...rest }) =>
                      value ? { ...rest, media_source: value } : rest,
                    )
                  }}
                >
                  <option value="">All plays</option>
                  <option value="lastfm">Last.fm</option>
                  <option value="mpris">MPRIS player</option>
                </select>
              </div>
            )}
            <div class="form-group">
              <label>Limit</label>
              <input
                type="number"
                value={(configValues.limit as number) ?? 3}
                onChange={(e) => updateConfig('limit', parseInt((e.target as HTMLInputElement).value, 10))}
                min={1}
                max={10}
              />
            </div>
            <OptionalTextField
              configKey="title"
              configValues={configValues}
              label="Title"
              placeholder="Defaults to Top artists, Top apps, ..."
              setConfigValues={setConfigValues}
            />
          </div>
        )

      case 'places_card':
        return (
          <div class="config-form">
            <OptionalTextField
              configKey="title"
              configValues={configValues}
              label="Title"
              placeholder="Places"
              setConfigValues={setConfigValues}
            />
          </div>
        )

      case 'correlation': {
        const activityType = (configValues.activity_type as string) ?? 'activity_type'
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Activity Type</label>
              <select
                value={activityType}
                onChange={(e) => {
                  const value = (e.target as HTMLSelectElement).value
                  if ((value === 'meal_sensitivity') !== (activityType === 'meal_sensitivity')) {
                    updateConfig('activity', '')
                  }
                  updateConfig('activity_type', value)
                }}
              >
                <option value="activity_type">Activity Type</option>
                <option value="location">Location</option>
                <option value="meal_sensitivity">Meal sensitivity</option>
              </select>
            </div>
            {activityType === 'meal_sensitivity' ? (
              <SensitivityFlagField
                value={(configValues.activity as string) ?? ''}
                onChange={(flag) => updateConfig('activity', flag)}
              />
            ) : (
              <div class="form-group">
                <label>Activity/Tag Name</label>
                <input
                  type="text"
                  value={(configValues.activity as string) ?? ''}
                  onChange={(e) => updateConfig('activity', (e.target as HTMLInputElement).value)}
                  placeholder="e.g., coffee, exercise, gym"
                />
              </div>
            )}
          </div>
        )
      }

      case 'hr_zones':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Lookback Days</label>
              <input
                type="number"
                value={(configValues.lookback_days as number) ?? 7}
                onChange={(e) =>
                  updateConfig('lookback_days', parseInt((e.target as HTMLInputElement).value, 10))
                }
                min={1}
                max={90}
              />
            </div>
            <div class="form-group">
              <label>
                <input
                  type="checkbox"
                  checked={(configValues.show_targets as boolean) ?? true}
                  onChange={(e) => updateConfig('show_targets', (e.target as HTMLInputElement).checked)}
                />{' '}
                Show target percentages
              </label>
            </div>
          </div>
        )

      case 'goal_progress':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>
                <input
                  type="checkbox"
                  checked={(configValues.compact as boolean) ?? false}
                  onChange={(e) => updateConfig('compact', (e.target as HTMLInputElement).checked)}
                />{' '}
                Compact mode (hide losing-tomorrow info)
              </label>
            </div>
          </div>
        )

      case 'last_sleep':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Title (optional)</label>
              <input
                type="text"
                value={(configValues.title as string) ?? ''}
                onChange={(e) => updateConfig('title', (e.target as HTMLInputElement).value || undefined)}
                placeholder="Last night"
              />
            </div>
          </div>
        )

      case 'sleep_debt':
        return (
          <div class="config-form">
            <OptionalTextField
              configKey="title"
              configValues={configValues}
              label="Title"
              placeholder="Sleep debt"
              setConfigValues={setConfigValues}
            />
          </div>
        )

      case 'day_overview': {
        const metrics = (configValues.metrics as string[] | undefined) ?? [...dayOverviewDefaultMetrics]
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Window</label>
              <select
                value={(configValues.window as string) ?? 'rolling_24h'}
                onChange={(e) => updateConfig('window', (e.target as HTMLSelectElement).value)}
              >
                <option value="rolling_24h">Last 24 hours</option>
                <option value="yesterday">Yesterday</option>
                <option value="today">Today</option>
              </select>
            </div>
            <div class="form-group">
              <label>Bars</label>
              <MetricPicker
                value={metrics[0] ?? ''}
                onChange={(metric) => updateConfig('metrics', [metric, ...metrics.slice(1)])}
              />
            </div>
            <div class="form-group">
              <label>Line</label>
              <MetricPicker
                clearable
                value={metrics[1] ?? ''}
                onChange={(metric) =>
                  updateConfig(
                    'metrics',
                    metric ? [metrics[0] ?? metric, metric] : [metrics[0] ?? dayOverviewDefaultMetrics[0]],
                  )
                }
              />
            </div>
            <OptionalTextField
              configKey="title"
              configValues={configValues}
              label="Title"
              placeholder="Last 24 hours, Yesterday or Today"
              setConfigValues={setConfigValues}
            />
            {sharedBoard && (
              <VisibleToVisitorsField
                checked={configValues.visible_to_visitors === true}
                onChange={(checked) => updateConfig('visible_to_visitors', checked)}
                warning={DAY_OVERVIEW_VISITOR_WARNING}
              />
            )}
          </div>
        )
      }

      case 'recent_activities':
        return (
          <RecentActivitiesConfigForm
            configValues={configValues}
            periodMode={periodMode}
            setConfigValues={setConfigValues}
            sharedBoard={sharedBoard}
          />
        )

      case 'activity_timer':
        return <ActivityTimerConfigForm configValues={configValues} setConfigValues={setConfigValues} />

      case 'challenge_card':
        return (
          <ChallengeCardConfigForm
            configValues={configValues}
            setConfigValues={setConfigValues}
            sharedBoard={sharedBoard}
            isNew={!existingWidget}
          />
        )

      case 'fitness_scorecard':
        return (
          <FitnessScorecardConfigForm
            configValues={configValues}
            setConfigValues={setConfigValues}
            sharedBoard={sharedBoard}
          />
        )

      case 'quick_link':
        return (
          <div class="config-form">
            <div class="form-group">
              <label>Page</label>
              <select
                value={(configValues.href as string) ?? '/timeline'}
                onChange={(e) => {
                  const href = (e.target as HTMLSelectElement).value
                  const option = linkOptions.find((o) => o.value === href)
                  updateConfig('href', href)
                  updateConfig('label', option?.label ?? '')
                  updateConfig('icon', option?.icon ?? '')
                }}
              >
                {linkOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div class="form-group">
              <label>Label</label>
              <input
                type="text"
                value={(configValues.label as string) ?? ''}
                onChange={(e) => updateConfig('label', (e.target as HTMLInputElement).value)}
              />
            </div>
          </div>
        )

      default:
        return null
    }
  }

  return (
    <div class="dashboard-editor-overlay" onClick={onClose}>
      <div class="dashboard-editor-modal" onClick={(e) => e.stopPropagation()}>
        <div class="modal-header">
          <h3>
            {existingWidget && selectedTemplate
              ? `Edit ${selectedTemplate.label}`
              : selectedTemplate
                ? `Configure ${selectedTemplate.label}`
                : 'Add Widget'}
          </h3>
          <button class="close-btn" onClick={onClose}>
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div class="modal-content">
          {!selectedTemplate ? (
            <div class="widget-picker">
              {availableTemplates.map((template) => (
                <button
                  key={template.type}
                  class="widget-template"
                  onClick={() => handleSelectTemplate(template)}
                >
                  <span class="template-label">{template.label}</span>
                  <span class="template-description">{template.description}</span>
                </button>
              ))}
            </div>
          ) : (
            <div class="widget-config">
              {!existingWidget && (
                <button class="back-btn" onClick={() => setSelectedTemplate(null)}>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path d="M19 12H5M12 19l-7-7 7-7" />
                  </svg>
                  Back to widgets
                </button>
              )}
              {renderConfigForm()}
            </div>
          )}
        </div>

        {selectedTemplate && (
          <div class="modal-footer">
            <button class="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              class="btn-primary"
              onClick={handleSubmit}
              disabled={blankFields.length > 0}
              title={blankFields.length > 0 ? `Fill in: ${blankFields.join(', ')}` : undefined}
            >
              {existingWidget ? 'Save' : 'Add Widget'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
