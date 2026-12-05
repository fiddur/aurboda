import type { TimelineDailyMetric } from '@aurboda/api-spec'
import type { FunctionComponent, RefObject } from 'preact'

import type { LegendCategory, ScreentimeSubEntry } from './legendCategories'
import type { Orientation } from './types'

import {
  BUILTIN_ACTIVITY_COLORS,
  EXERCISE_ZONE_COLORS,
  PLACE_COLORS,
  PRODUCTIVITY_COLORS,
  SCREENTIME_COLORS,
  TAG_SOURCE_COLORS,
  TIMELINE_COLORS,
  TIMELINE_METRIC_COLORS,
  TRAINING_LOAD_COLORS,
} from '../../theme'
import { DAILY_METRIC_SPECS } from './drawDailyMetricTracks'

interface DailyPickerProps {
  shown: boolean
  options: readonly TimelineDailyMetric[]
  picked: readonly TimelineDailyMetric[]
  toggle: (metric: TimelineDailyMetric) => void
}

const DailyMetricPicker: FunctionComponent<DailyPickerProps & { metricsHidden: boolean }> = ({
  options,
  picked,
  toggle,
  metricsHidden,
}) => {
  const disabled = metricsHidden ? ' legend-sub-item--disabled' : ''
  return (
    <>
      <span class="legend-separator" />
      <div class="legend-group" role="group" aria-label="Daily metrics">
        <span class={`legend-item legend-group-header${disabled}`}>Daily</span>
        {options.map((metric) => (
          <label key={metric} class={`legend-item legend-sub-item legend-daily-item${disabled}`}>
            <input
              type="checkbox"
              checked={picked.includes(metric)}
              onChange={() => toggle(metric)}
              style={{ accentColor: DAILY_METRIC_SPECS[metric].color }}
            />
            {DAILY_METRIC_SPECS[metric].label}
          </label>
        ))}
      </div>
    </>
  )
}

interface TimelineLegendProps {
  orientation: Orientation
  hiddenCategories: Set<LegendCategory>
  toggleCategory: (cat: LegendCategory) => void
  hasLastFm: boolean
  legendCollapsed: boolean
  setLegendCollapsed: (fn: (v: boolean) => boolean) => void
  legendRef: RefObject<HTMLDivElement>
  /** Dynamic per-top-level screentime category sub-toggles (#718). */
  screentimeSubEntries: ScreentimeSubEntry[]
  /** The daily metric picker, shown while the daily tracks can be drawn. */
  dailyPicker: DailyPickerProps
}

const ImportantDatesToggle = ({
  hidden,
  toggle,
}: {
  hidden: boolean
  toggle: (category: LegendCategory) => void
}) => (
  <button
    key="important_dates"
    class={`legend-item${hidden ? ' legend-item-hidden' : ''}`}
    onClick={() => toggle('important_dates')}
    type="button"
    title="Birthdays and other dates of the people in your life"
  >
    🎉 Important dates
  </button>
)

export const TimelineLegend: FunctionComponent<TimelineLegendProps> = ({
  orientation,
  hiddenCategories,
  toggleCategory,
  hasLastFm,
  legendCollapsed,
  setLegendCollapsed,
  legendRef,
  screentimeSubEntries,
  dailyPicker,
}) => {
  const hiddenCount = hiddenCategories.size

  return (
    <div class={`timeline-legend-wrapper${legendCollapsed ? ' collapsed' : ''}`}>
      <button
        class="timeline-legend-toggle"
        onClick={() => setLegendCollapsed((v) => !v)}
        type="button"
        title={legendCollapsed ? 'Show legend' : 'Hide legend'}
      >
        Legend{hiddenCount > 0 ? ` (${hiddenCount} hidden)` : ''}{' '}
        <span class="dropdown-arrow">{legendCollapsed ? '\u25BE' : '\u25B4'}</span>
      </button>
      {!legendCollapsed && (
        <div class="timeline-legend" ref={legendRef}>
          {hasLastFm && (
            <>
              <button
                key="music"
                class={`legend-item${hiddenCategories.has('music') ? ' legend-item-hidden' : ''}`}
                onClick={() => toggleCategory('music')}
                type="button"
              >
                <span class="legend-dot" style={{ background: TIMELINE_COLORS.music }} />
                Music
              </button>
              <span class="legend-separator" />
            </>
          )}

          <div class="legend-group">
            <button
              key="activity"
              class={`legend-item legend-group-header${hiddenCategories.has('activity') ? ' legend-item-hidden' : ''}`}
              onClick={() => toggleCategory('activity')}
              type="button"
            >
              <span class="legend-dot" style={{ background: BUILTIN_ACTIVITY_COLORS.sleep! }} />
              Activity
            </button>
            {[
              {
                cat: 'sleep_rest' as LegendCategory,
                color: BUILTIN_ACTIVITY_COLORS.sleep!,
                label: 'Sleep/Nap/Rest',
              },
              {
                cat: 'meditation' as LegendCategory,
                color: BUILTIN_ACTIVITY_COLORS.meditation!,
                label: 'Meditation',
              },
              { cat: 'exercise' as LegendCategory, color: EXERCISE_ZONE_COLORS[2]!, label: 'Exercise' },
              { cat: 'other' as LegendCategory, color: TIMELINE_COLORS.tag, label: 'Other' },
              { cat: 'calendar' as LegendCategory, color: TAG_SOURCE_COLORS.calendar!, label: 'Calendar' },
              // Screen time blocks are drawn only in the horizontal Activity lane; vertically,
              // screen time is the Metrics bars alone. One sub-toggle per top-level screentime
              // category (#718) hides that category's blocks with its descendants.
              ...(orientation === 'horizontal'
                ? [
                    {
                      cat: 'screentime' as LegendCategory,
                      color: PRODUCTIVITY_COLORS[1]!,
                      label: 'Screen Time',
                    },
                    ...screentimeSubEntries.map((e) => ({
                      cat: e.legendKey,
                      color: e.color,
                      label: e.label,
                    })),
                  ]
                : []),
            ].map(({ cat, color, label }) => (
              <button
                key={cat}
                class={`legend-item legend-sub-item${hiddenCategories.has('activity') ? ' legend-sub-item--disabled' : ''}${hiddenCategories.has(cat) ? ' legend-item-hidden' : ''}`}
                onClick={() => toggleCategory(cat)}
                type="button"
              >
                <span class="legend-dot legend-dot-small" style={{ background: color }} />
                {label}
              </button>
            ))}
          </div>

          <span class="legend-separator" />

          <div class="legend-group">
            <button
              key="metrics"
              class={`legend-item legend-group-header${hiddenCategories.has('metrics') ? ' legend-item-hidden' : ''}`}
              onClick={() => toggleCategory('metrics')}
              type="button"
            >
              <span class="legend-dot" style={{ background: TIMELINE_METRIC_COLORS.hr }} />
              Metrics
            </button>
            {[
              { cat: 'hr' as LegendCategory, color: TIMELINE_METRIC_COLORS.hr, label: 'HR' },
              { cat: 'hrv' as LegendCategory, color: TIMELINE_METRIC_COLORS.hrv, label: 'HRV' },
              { cat: 'stress' as LegendCategory, color: TIMELINE_METRIC_COLORS.stress, label: 'Stress' },
              { cat: 'steps' as LegendCategory, color: TIMELINE_METRIC_COLORS.steps, label: 'Steps' },
              {
                cat: 'calories' as LegendCategory,
                color: TIMELINE_METRIC_COLORS.calories,
                label: 'Calories',
              },
              ...(orientation === 'horizontal'
                ? [
                    {
                      cat: 'training_load' as LegendCategory,
                      color: TRAINING_LOAD_COLORS.ctl,
                      label: 'Training Load',
                    },
                  ]
                : []),
              {
                cat: 'screen_time_h' as LegendCategory,
                color: SCREENTIME_COLORS.default,
                label: 'Screen Time',
              },
            ].map(({ cat, color, label }) => (
              <button
                key={cat}
                class={`legend-item legend-sub-item${hiddenCategories.has('metrics') ? ' legend-sub-item--disabled' : ''}${hiddenCategories.has(cat) ? ' legend-item-hidden' : ''}`}
                onClick={() => toggleCategory(cat)}
                type="button"
              >
                <span class="legend-dot legend-dot-small" style={{ background: color }} />
                {label}
              </button>
            ))}
          </div>

          {dailyPicker.shown && (
            <DailyMetricPicker {...dailyPicker} metricsHidden={hiddenCategories.has('metrics')} />
          )}

          <span class="legend-separator" />

          <button
            key="location"
            class={`legend-item${hiddenCategories.has('location') ? ' legend-item-hidden' : ''}`}
            onClick={() => toggleCategory('location')}
            type="button"
          >
            <span class="legend-dot" style={{ background: PLACE_COLORS[0]! }} />
            Location
          </button>

          <span class="legend-separator" />

          <button
            key="comments"
            class={`legend-item${hiddenCategories.has('comments') ? ' legend-item-hidden' : ''}`}
            onClick={() => toggleCategory('comments')}
            type="button"
          >
            <span class="legend-dot" style={{ background: TIMELINE_COLORS.comment }} />💬 Comments
          </button>

          <ImportantDatesToggle hidden={hiddenCategories.has('important_dates')} toggle={toggleCategory} />
        </div>
      )}
    </div>
  )
}
