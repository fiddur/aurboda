import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  activitiesQuerySchema,
  activityFieldValuesQuerySchema,
  activityRecordsQuerySchema,
  activitySessionsQuerySchema,
  activityTypeSchema,
  activityTypeSummaryQuerySchema,
  type ActivityView,
  getActivityToolSchema,
  getRecentActivitiesToolSchema,
  recentActivitiesFilterSchema,
  timeRangeQuerySchema,
  tzSchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { getActivityById, getAllActivityTypeNames } from '../db/index.ts'
import { isHttpError } from '../http-error.ts'
import { firstActivityFeatures } from '../services/activity-features.ts'
import { activityPeopleOf } from '../services/activity-people.ts'
import { getActivityRecords } from '../services/activity-records.ts'
import { listRunningActivities } from '../services/activity-timers.ts'
import { listJournalEntryRefs } from '../services/notes.ts'
import {
  computeActivityDetailMetrics,
  getActivityFullDetail,
  getActivityNeighbors,
  getActivityTypeSummary,
  getRecentActivities,
  parseActivityId,
  parseDataFilter,
  parseMetricsParam,
  queryActivities,
  queryActivityFieldValues,
  queryActivityItemHistory,
  queryActivitySessions,
  queryTags,
  resolveActivityWindow,
  sessionsOptionsFromQuery,
} from '../services/queries/index.ts'
import { activitySegmentEfforts } from '../services/segments.ts'
import {
  activityShowsTrack,
  findActivityTrack,
  serializeActivityTrack,
  trackOwnerIds,
} from '../services/tracks.ts'
import {
  errorResponse,
  jsonResponse,
  type McpServer,
  parameterError,
  type SyncProvider,
  tzJsonResponse,
  untakenParameters,
} from './helpers.ts'

type ActivityParams = Omit<z.output<typeof getActivityToolSchema>, 'view'> & { tz: string }

const activityViewParameters: Record<ActivityView, { needs?: string[]; takes?: string[] }> = {
  detail: { takes: ['include_gps', 'metrics'] },
  item_history: { needs: ['field'] },
  neighbors: { takes: ['same_field'] },
  track: {},
}

export const registerActivityQueryTools = (server: McpServer, user: string, sync?: SyncProvider) => {
  server.tool(
    'query_activities',
    `Query activities of any type, or only the tags, for a time range.
- By default: activities of any type (sleep, exercise and its subtypes such as running, meditation, custom types; list_activity_types lists them). Returns activity sessions with duration, HR zones for exercise, \`people\` (who it was with, when anyone) and other metadata. category filters to runs carrying that run category (low_hr, intervals, long, tempo, hard, or any rule's output_category). person_id keeps the activities with that person (list_people gives the ids).
- tags_only: true: only what is neither exercise nor sleep (formerly called tags), with start times, optional end times, comments and tag text. Takes none of the filters.`,
    {
      ...timeRangeQuerySchema.shape,
      types: z
        .array(activityTypeSchema)
        .optional()
        .describe(
          "Activity types to include (names from list_activity_types). Defaults to all of the user's types.",
        ),
      data_filter: z
        .string()
        .optional()
        .describe(
          'Filter by JSONB data field values. Format: "field:value" (comma-separated). Use "(none)" for null/empty.',
        ),
      route_id: activitiesQuerySchema.shape.route_id,
      category: activitiesQuerySchema.shape.category,
      person_id: activitiesQuerySchema.shape.person_id,
      tags_only: z
        .boolean()
        .optional()
        .describe('true returns only what is neither exercise nor sleep. Takes no filter with it'),
      tz: tzSchema,
    },
    async ({ end, start, tags_only, tz, ...filters }) => {
      if (tags_only) {
        const untaken = untakenParameters('tags_only', filters, [])
        if (untaken) return errorResponse(untaken)
        const tags = await queryTags(user, new Date(start), new Date(end), sync)
        return tzJsonResponse({ data: tags, success: true }, tz)
      }
      const { category, data_filter, person_id, route_id, types } = filters
      const requestedTypes = types ?? (await getAllActivityTypeNames(user))
      try {
        const activities = await queryActivities(
          user,
          requestedTypes,
          new Date(start),
          new Date(end),
          sync,
          parseDataFilter(data_filter),
          undefined,
          route_id,
          category,
          { people: true, person_id },
        )
        return tzJsonResponse({ data: activities, success: true }, tz)
      } catch (err) {
        if (isHttpError(err) && err.status === 400) return errorResponse(err.message)
        throw err
      }
    },
  )

  server.tool(
    'get_recent_activities',
    `The latest activities, newest first, or the timers running now, as short rows.
- today (default) and latest: each row has type and display name, title, start and end, duration, and distance, set count, average heart rate and calories where recorded, and summary_fields (the type's show_in_summary data fields the activity has); id is the one get_activity takes. avg_hr is the stored average, else the mean of the heart rate samples in the activity (so far, for a running timer), so on an activity with an end its absence means there are no samples; get_activity has max HR, zones and the series. Without types it lists the types a day overview draws as icons (shown on the timeline, in an activity category, not sleep), so sleep, screen time, music, calendar events and other tags are left out; types lists exactly those types and their subtypes, whatever their category. window today lists every activity overlapping today in tz (one running across midnight included), latest the most recent ones over lookback_days (default 30). manual_only keeps only activities logged by hand in Aurboda. The read behind the dashboard's latest activities card.
- running: the running activities (timers): those with no end and \`data.in_progress: true\`, whatever their type and start, at most 50. Includes strength sessions logged live. Takes none of the filters.`,
    { ...getRecentActivitiesToolSchema.shape, tz: tzSchema },
    async ({ tz, window, ...filter }) => {
      if (window === 'running') {
        const untaken = untakenParameters('window "running"', filter, [])
        if (untaken) return errorResponse(untaken)
        return tzJsonResponse({ activities: await listRunningActivities(user) }, tz)
      }
      const query = recentActivitiesFilterSchema.parse({ ...filter, window })
      const data = await getRecentActivities(user, query, { tz })
      return tzJsonResponse({ data, success: true }, tz)
    },
  )

  server.tool(
    'query_activity_sessions',
    `Sessions of one activity type (descendant types included), newest first, each with duration, avg/max HR, HR-zone seconds and the five-number summary of its HR samples, plus the values of the type's data_schema fields.

Pass group_by (a data field, typically one marked is_categorical, e.g. session_name) to also get one group per value — count, last done, duration range, median avg HR, max HR, summed zone seconds and the pooled HR distribution — for comparing or choosing sessions by length and exertion. filter_field + filter_value narrow to one value ("(none)" for sessions without one). Omit start for all time.

group_by=place (a reserved value, which wins over a data field named place) groups by where each session happened instead, e.g. yoga at home versus at the studio: the named location it overlaps longest (an OwnTracks region or Home Assistant zone named like a named location counts as it), or, when no place visit falls in the session, the place of the last one ending up to 6 hours before it; sessions with neither form the null group. Each session then carries its place in fields.place.

group_by and filter_field also take an item path into a list field, such as sets.exercise: group_by then gives one group per item value (a session in each group it has an item for) with the members' measures for that value combined (volume, e1rm, max_weight, set_count, max_time, total_reps, max_reps) and best_set (the working set the e1rm comes from: weight and reps). With a catalogue-backed path (sets.exercise on strength types) a group matched to an exercise of the catalogue also has catalog_key, muscle_groups (each muscle group it works with its recruitment weight, highest first; 0.75 or more means it mainly works the group) and equipment. filter_field keeps the sessions with an item of that value, each carrying those items, their measures and the records it set against every earlier session with the value.

category filters to runs carrying that run category (low_hr, intervals, long, tempo, hard, or any rule's output_category).`,
    { activity_type: activityTypeSchema, ...activitySessionsQuerySchema.shape, tz: tzSchema },
    async ({ activity_type, tz, ...query }) => {
      if ((query.filter_field === undefined) !== (query.filter_value === undefined)) {
        return errorResponse('filter_field and filter_value must be given together')
      }
      const sessions = await queryActivitySessions(user, activity_type, sessionsOptionsFromQuery(query))
      return tzJsonResponse({ data: sessions, success: true }, tz)
    },
  )

  server.tool(
    'get_activity_records',
    'The best value of each record measure (e1rm, max_weight, max_time, max_reps) for one activity type, optionally one item value such as sets.exercise = Bench Press, with the date and set that reached it and the session it was reached in. filter_field + filter_value narrow to one value ("(none)" for sessions without one); start and end limit it to sessions in that range, all time when omitted.',
    { activity_type: activityTypeSchema, ...activityRecordsQuerySchema.shape, tz: tzSchema },
    async ({ activity_type, tz, ...query }) => {
      if ((query.filter_field === undefined) !== (query.filter_value === undefined)) {
        return errorResponse('filter_field and filter_value must be given together')
      }
      const records = await getActivityRecords(user, activity_type, query)
      return tzJsonResponse({ data: records, success: true }, tz)
    },
  )

  server.tool(
    'get_activity_type_summary',
    'Roll-up of one activity type (descendants included) over a time range: session count, total duration, total distance, best pace and average speed where the sessions carry distance, and for sleep the average night, the best night and the average minutes per stage. filter_field + filter_value narrow to sessions whose field (or an item path such as sets.exercise) has that value.',
    { activity_type: activityTypeSchema, ...activityTypeSummaryQuerySchema.shape, tz: tzSchema },
    async ({ activity_type, tz, ...query }) => {
      if ((query.filter_field === undefined) !== (query.filter_value === undefined)) {
        return errorResponse('filter_field and filter_value must be given together')
      }
      const summary = await getActivityTypeSummary(user, activity_type, query)
      return tzJsonResponse({ data: summary, success: true }, tz)
    },
  )

  server.tool(
    'list_activity_field_values',
    'The values a data field (e.g. session_name) has taken across an activity type and its subtypes, most recently used first, with how often each was used. For reusing an existing value when filling the field instead of spelling a new variant. field may be an item path such as sets.exercise: the values of that key across the list items, compared trimmed and case-insensitively, spelled as most recently used, counted per session. For a catalogue-backed item path (sets.exercise) each value also carries catalog_key and state (user, catalog, dismissed or unmapped), and the result carries catalog and catalog_version.',
    { activity_type: activityTypeSchema, ...activityFieldValuesQuerySchema.shape, tz: tzSchema },
    async ({ activity_type, field, tz }) => {
      const values = await queryActivityFieldValues(user, activity_type, field)
      return tzJsonResponse({ data: values, success: true }, tz)
    },
  )

  const activityViewOf: Record<ActivityView, (params: ActivityParams) => Promise<CallToolResult>> = {
    detail: async ({ id: rawId, include_gps, metrics, tz }) => {
      const { id, isMerged } = parseActivityId(rawId)
      const activity = await getActivityById(user, id, true)
      if (!activity) return errorResponse('Activity not found')

      const window = await resolveActivityWindow(user, activity, isMerged)
      const ownerIds = trackOwnerIds(id, activity)
      const [summary, fullDetail, features, segmentEfforts, people, journalEntries, hasTrack] =
        await Promise.all([
          computeActivityDetailMetrics(user, window),
          getActivityFullDetail(
            user,
            { ...window, id, override_target_ids: activity.override_target_ids },
            {
              includeGps: include_gps ?? true,
              metrics: parseMetricsParam(metrics),
            },
          ),
          firstActivityFeatures(user, ownerIds),
          activitySegmentEfforts(user, ownerIds),
          activityPeopleOf(user, ownerIds),
          listJournalEntryRefs(user, 'activity', ownerIds),
          activityShowsTrack(user, id, activity),
        ])

      return tzJsonResponse(
        {
          data: {
            ...summary,
            ...fullDetail,
            activity_type: activity.activity_type,
            data: window.data,
            end_time: activity.end_time?.toISOString(),
            features,
            has_track: hasTrack,
            id: activity.id,
            journal_entries: journalEntries,
            people,
            segment_efforts: segmentEfforts,
            source: activity.source,
            start_time: activity.start_time.toISOString(),
            title: activity.title,
          },
          success: true,
        },
        tz,
      )
    },
    item_history: async ({ field = '', id, tz }) => {
      const history = await queryActivityItemHistory(user, id, field)
      if (!history) return errorResponse('Activity not found')
      return tzJsonResponse({ data: history, success: true }, tz)
    },
    neighbors: async ({ id, same_field, tz }) => {
      const neighbors = await getActivityNeighbors(user, id, same_field)
      if (!neighbors) return errorResponse('Activity not found')
      return tzJsonResponse({ data: neighbors, success: true }, tz)
    },
    track: async ({ id: rawId }) => {
      const { id } = parseActivityId(rawId)
      const track = await findActivityTrack(user, id)
      if (!track) return errorResponse('No track for activity')
      return jsonResponse(serializeActivityTrack(track))
    },
  }

  server.tool(
    'get_activity',
    `Get one activity: its details, the activities before and after it, its list items against earlier sessions, or its GPS track.
- detail (default): summary metrics (distance, avg pace, avg cadence, avg power, avg ground contact time, body battery before/after, elevation gain/loss, HR zones), GPS trace, and per-metric time series. With the "merged:" prefix on id it includes all overlapping cross-source data in the time window. metrics controls the payload size: omit it for summary + GPS only (compact), pass 'all' for every metric with data in the activity range, or a comma-separated list (e.g. 'heart_rate,speed,elevation') for specific ones. people lists who the activity was with, when anyone; journal_entries lists the journal entries related to it, newest first. has_track says whether the track view has a stored track for this id. It works for an activity from any source that has time series or GPS within its time range.
- neighbors: the previous and next activity of the same type, skipping its other merged sources. With same_field, only activities sharing its value of that data field (e.g. the same session_name).
- item_history: its list items grouped by an item value such as the exercise of each set (field=sets.exercise): per value the items, their measures (volume, e1rm, max_weight, set_count, max_time, total_reps, max_reps), which of those are records against every earlier session with that value, the previous session with it, and per measure the decaying-best trend (as on the exercise page, trend_half_life_days) just before and after this session. Totals over the whole session. When the item field is backed by the exercise catalogue, muscle_groups splits the session's working sets per muscle group (set_count, volume, total_reps, each set weighted by the exercise's recruitment: a bench press set is 1 for the chest and 0.5 for the shoulders; exercises without muscle groups under null: in_catalogue false when not in the catalogue, true when their entry has no muscle data), most sets first.
- track: the full-resolution GPS track: points with lat, lon, altitude (alt, metres) and t (seconds since start_time, the start of the row that owns the track, activity_id: for an override, possibly a row it overrides), plus length_m and point_count. full_resolution is false for a shape-only track (a Strava polyline backfill), whose times are spread evenly and unfit for timing. start_time is in UTC whatever tz is.`,
    { ...getActivityToolSchema.shape, tz: tzSchema },
    async ({ id, tz, view = 'detail', ...given }) => {
      const problem = parameterError(`view "${view}"`, given, activityViewParameters[view])
      return problem ? errorResponse(problem) : activityViewOf[view]({ id, tz, ...given })
    },
  )
}
