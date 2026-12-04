import {
  flaggedWindowsNote,
  getTrendQuerySchema,
  JOURNAL_BREAKDOWN_MAX_SERIES,
  JOURNAL_OTHER_SERIES,
  journalChartError,
  journalChartFiltersOf,
  timeWeightedAveragesNote,
} from '@aurboda/api-spec'

import { getCustomMetrics } from '../services/mutations.ts'
import { getUserTimezone } from '../services/settings.ts'
import { getTrend } from '../services/trends.ts'
import { jsonResponse, type McpServer } from './helpers.ts'

export const registerTrendTools = (server: McpServer, user: string) => {
  server.tool(
    'get_trend',
    `Calculate time-weighted trend for tags or metrics using Exponential Moving Average (EMA).
EMA gives more weight to recent data while smoothing over a configurable period.
The half-life parameter controls decay: after half-life days, an event's weight drops to 50%.

Examples:
- Tag trend: "How many painkillers per month?" -> pattern: "pain_killer", sourceType: "tag"
- Metric trend: "What's my average weight trend?" -> pattern: "weight", sourceType: "metric"

All time: lookback_days 0 starts the trend on the first day the source has data (get_chart_first_day); the result's lookback_days is the days that came to.

Measure trend (activity_type only): with measure set, the trend is the decaying best of that list-item measure
(e1rm, max_weight, ...) per session: a running best that decays with the half-life between sessions and is lifted by
any session that beats it, so one weak session never pulls it down. filter_field/filter_value pick one exercise
(filter_field: "sets.exercise", filter_value: "Squat"). A longer half-life such as 120 days suits it. display_period,
aggregation, breakdown_fields and missing_days do not apply; the result's aggregation is 'max'.

Breakdown (activity_type): breakdown_fields gives one EMA per value of each data field; "@people" gives one per person the activity was with, an activity with several people counted in each, "(none)" for no one.

Journal: source_type="journal" (no pattern) trends the journal's entries, the thread roots search_notes lists, from the day of the first matching entry: aggregation count (default) is entries per display period, sum words written per display period. breakdown_fields takes "@tags" and "@people" (one EMA per tag or per person the entry is related to, "(none)" for none), at most ${JOURNAL_BREAKDOWN_MAX_SERIES} series with the rest summed as "${JOURNAL_OTHER_SERIES}". Filters as in search_notes: journal_tags, journal_related_type + journal_related_id, journal_q, journal_entity_types. measure, missing_days and include_flagged do not apply.
Example: words written per month in entries tagged travel: source_type="journal", aggregation="sum", display_period="monthly", journal_tags="travel"

Metric means: ${timeWeightedAveragesNote}

Metric trends: ${flaggedWindowsNote} A day left without samples is then skipped, not counted as zero.

missing_days (metric only): 'zero' counts days without samples as 0, 'skip' leaves them out; defaults to the metric kind (zero for amounts like steps or a custom metric with aggregation 'sum', skip for levels like weight).

Common half-life values:
- 7 days (quick): Responds to changes within a week
- 15 days (responsive): Balanced, good default
- 30 days (stable): Smooths out short-term variation`,
    { ...getTrendQuerySchema.shape },
    async (params) => {
      const {
        activity_type_id,
        aggregation,
        breakdown_fields,
        display_period,
        filter_field,
        filter_value,
        half_life_days,
        include_flagged,
        lookback_days,
        measure,
        missing_days,
        pattern,
        source_type,
        tag_definition_id,
        tz,
      } = params
      if (source_type !== 'journal' && !pattern) {
        return jsonResponse({ error: 'pattern is required unless source_type is journal', success: false })
      }
      const queryError = journalChartError(params)
      if (queryError) return jsonResponse({ error: queryError, success: false })
      try {
        const customMetrics = await getCustomMetrics(user)

        const result = await getTrend(user, {
          activity_type_id,
          aggregation,
          breakdown_fields,
          custom_metrics: customMetrics,
          display_period,
          exclude_flagged: !include_flagged,
          filter_field,
          filter_value,
          half_life_days,
          lookback_days,
          measure,
          missing_days,
          pattern: pattern ?? '',
          source_type,
          tag_definition_id,
          tz: tz ?? (await getUserTimezone(user)),
          ...journalChartFiltersOf(params),
        })
        return jsonResponse({ data: result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )
}
