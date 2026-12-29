import {
  activitiesQuerySchema,
  activityFieldValuesQuerySchema,
  activityItemHistoryQuerySchema,
  activityNeighborsQuerySchema,
  activityRecordsQuerySchema,
  activitySessionsQuerySchema,
  activityTypeSchema,
  activityTypeSummaryQuerySchema,
  bucketSizeSchema,
  dateOnlySchema,
  excludeFlaggedSchema,
  locationsQuerySchema,
  locationSummaryQuerySchema,
  mediaPlaysQuerySchema,
  mediaSummaryQuerySchema,
  metricsBucketAlignmentNote,
  type MetricType,
  overnightStaysQuerySchema,
  placesSummaryQuerySchema,
  recentActivitiesFilterShape,
  sleepDebtQuerySchema,
  timeRangeQuerySchema,
  timeWeightedAveragesNote,
  topAppsQuerySchema,
  topMediaQuerySchema,
  tzSchema,
  uncategorizedAppsQuerySchema,
  validMetrics,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { getActivityById, getAllActivityTypeNames } from '../db/index.ts'
import { isHttpError } from '../http-error.ts'
import { firstActivityFeatures } from '../services/activity-features.ts'
import { activityPeopleOf } from '../services/activity-people.ts'
import { getActivityRecords } from '../services/activity-records.ts'
import { getLatestSleep } from '../services/latest-sleep.ts'
import { getMediaPlaysWithKinds, getMediaPlayWithKind } from '../services/media-artist-kinds.ts'
import { getCustomMetrics } from '../services/mutations.ts'
import { listJournalEntryRefs } from '../services/notes.ts'
import {
  computeActivityDetailMetrics,
  getActivityFullDetail,
  getActivityNeighbors,
  getActivityTypeSummary,
  getDailySummary,
  getLocationSummary,
  getMediaSummary,
  getPeriodSummary,
  getPlacesSummary,
  getRecentActivities,
  getTopApps,
  getTopMedia,
  getUncategorizedApps,
  mediaSummaryOptionsFromQuery,
  parseActivityId,
  parseDataFilter,
  parseMetricsParam,
  queryActivities,
  queryActivityFieldValues,
  queryActivityItemHistory,
  queryActivitySessions,
  sessionsOptionsFromQuery,
  queryLocations,
  queryMetrics,
  queryMetricsBucketed,
  queryOvernightStays,
  queryProductivity,
  queryTags,
  resolveActivityWindow,
} from '../services/queries/index.ts'
import { activitySegmentEfforts } from '../services/segments.ts'
import { getSleepDebt } from '../services/sleep-debt.ts'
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
  metricDescription,
  type SyncProvider,
  tzJsonResponse,
} from './helpers.ts'

export const registerQueryTools = (
  server: McpServer,
  user: string,
  isReadOnly: (user: string) => Promise<boolean>,
  sync?: SyncProvider,
) => {
  server.tool(
    'query_metrics',
    'Query health metrics for a time range. Returns time series data with timestamps and values. To page through single measurements without knowing when they are, use list_measurements.',
    {
      ...timeRangeQuerySchema.shape,
      metric: z.string().describe(metricDescription),
      tz: tzSchema,
    },
    async ({ end, metric, start, tz }) => {
      const customMetrics = await getCustomMetrics(user)

      const result = await queryMetrics(user, metric, new Date(start), new Date(end), customMetrics)
      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'query_metrics_bucketed',
    `Query pre-aggregated health metrics in time buckets. Returns buckets with min/max/avg/count for each metric.
Much more efficient than query_metrics for analysis - returns ~96 buckets for a day (15m intervals) instead of 30,000+ individual samples.
Cumulative metrics (steps, calories, etc.) also include a 'sum' field.
For buckets wider than 5 minutes: ${timeWeightedAveragesNote}

If metrics is omitted, returns ALL metrics with data in the time range.
Use exclude to skip specific metrics when fetching all.

Bucket size format: {number}{unit} where unit is s (seconds), m (minutes), h (hours), d (days), M (months).
Examples: 10s, 5m, 1h, 1d, 1M

tz: ${metricsBucketAlignmentNote}

Use cases:
- Daily timeline analysis: "Show me HR/HRV patterns across the day"
- Sleep quality analysis: "How did my HRV change during sleep?"
- Exercise response: "Compare pre/during/post exercise HR"
- Multi-day trends: "What's my average resting HR this week?" (use 1d bucket)
- All metrics overview: Omit metrics param to get everything`,
    {
      ...timeRangeQuerySchema.shape,
      bucket: bucketSizeSchema,
      exclude: z.array(z.string()).optional().describe('Metrics to exclude (useful when fetching all)'),
      exclude_flagged: excludeFlaggedSchema,
      metrics: z
        .array(z.string())
        .optional()
        .describe(`Metrics to include (omit for all). Valid built-in metrics: ${validMetrics.join(', ')}`),
      tz: tzSchema,
    },
    async ({ bucket, end, exclude, exclude_flagged, metrics, start, tz }) => {
      const customMetrics = await getCustomMetrics(user)

      const result = await queryMetricsBucketed(
        user,
        metrics as MetricType[] | undefined,
        new Date(start),
        new Date(end),
        bucket,
        { customMetrics, exclude, excludeFlagged: exclude_flagged, tz },
      )
      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'get_daily_summary',
    'Get a comprehensive daily timeline of health data. Returns a unified chronological `activities` array combining exercises, meditations, screen time categories, and all other activities — each with optional stress_zone_secs and hr_zone_secs. Screen time entries have a category_path (e.g., ["Work & Dev", "Software Dev"]).\n\nAlso includes: heart_rate stats (avg time-weighted per 5-minute bin), steps, sleep_sessions (with stages, location, date attribution), meals (with macros), productivity summary (with category breakdown), places, Oura scores, and day-level stress_zones.\n\nDesigned for AI correlation analysis — overlay activities with stress/HR data to find patterns.',
    {
      date: dateOnlySchema.describe('Date in YYYY-MM-DD format (e.g., 2024-01-15)'),
      tz: tzSchema,
    },
    async ({ date, tz }) => {
      const dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!dateMatch) {
        return errorResponse('Invalid date format. Use YYYY-MM-DD format.')
      }

      const dateObj = new Date(date)
      if (isNaN(dateObj.getTime())) {
        return errorResponse('Invalid date.')
      }

      const summary = await getDailySummary(user, dateObj, sync, tz)
      return tzJsonResponse(summary, tz)
    },
  )

  server.tool(
    'get_latest_sleep',
    'How did I sleep last night? Returns the most recent sleep that ended within the last 36 hours: bedtime and wake-up, time in bed, total sleep, sleep score, the stage timeline (1 Awake, 2 Sleeping, 3 Out of bed, 4 Light, 5 Deep, 6 REM) and minutes per stage, resting heart rate and overnight HRV with their 30-day baselines, and Body Battery at bedtime and wake-up. Data is null when no sleep was recorded.',
    { tz: tzSchema },
    async ({ tz }) => {
      const data = await getLatestSleep(user)
      return tzJsonResponse({ data, success: true }, tz)
    },
  )

  server.tool(
    'get_sleep_debt',
    'How much sleep do I owe? Sleep debt per night against the sleep need set in user settings (sleep_need_minutes, default 480). Each night debt = max(0, debt × 0.85 + need − slept): slept is the total sleep of the nights ending on that date plus half of each nap over 20 minutes; a date with no night recorded only decays the debt. Returns the debt and severity (none, mild, moderate, severe by the ratio of debt to need) after the last date, and one entry per date. Defaults to the two weeks up to today.',
    { ...sleepDebtQuerySchema.shape },
    async (params) => {
      const result = await getSleepDebt(user, params)
      if ('error' in result) return errorResponse(result.error)
      return jsonResponse({ data: result, success: true })
    },
  )

  server.tool(
    'query_period_summary',
    `Get aggregated statistics for a time period. Returns min/max/avg/stddev for each metric, trend compared to previous period, and data completeness. ${timeWeightedAveragesNote}`,
    {
      ...timeRangeQuerySchema.shape,
      metrics: z.array(z.string()).describe(`Metrics to include. Valid metrics: ${validMetrics.join(', ')}`),
      tz: tzSchema,
    },
    async ({ end, metrics, start, tz }) => {
      const summary = await getPeriodSummary(user, metrics as string[], new Date(start), new Date(end))
      return tzJsonResponse(summary, tz)
    },
  )

  server.tool(
    'query_tags',
    'Query non-exercise/sleep activities (formerly called tags) for a time range. Returns all tags with start times, optional end times, and tag text.',
    { ...timeRangeQuerySchema.shape, tz: tzSchema },
    async ({ end, start, tz }) => {
      const tags = await queryTags(user, new Date(start), new Date(end), sync)
      return tzJsonResponse({ data: tags, success: true }, tz)
    },
  )

  server.tool(
    'query_activities',
    "Query activities of any type (sleep, exercise and its subtypes such as running, meditation, custom types; list_activity_types lists them) for a time range. Returns activity sessions with duration, HR zones for exercise, `people` (who it was with, when anyone) and other metadata. category filters to runs carrying that run category (low_hr, intervals, long, tempo, hard, or any rule's output_category). person_id keeps the activities with that person (list_people gives the ids).",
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
      tz: tzSchema,
    },
    async ({ category, data_filter, end, person_id, route_id, start, types, tz }) => {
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
    "The latest activities, newest first, as short rows: type and display name, title, start and end, duration, and distance, set count, average heart rate and calories where recorded, and summary_fields (the type's show_in_summary data fields the activity has); id is the one get_activity_detail takes. avg_hr is the stored average, else the mean of the heart rate samples in the activity (so far, for a running timer), so on an activity with an end its absence means there are no samples; get_activity_detail has max HR, zones and the series. Without types it lists the types a day overview draws as icons (shown on the timeline, in an activity category, not sleep), so sleep, screen time, music, calendar events and other tags are left out; types lists exactly those types and their subtypes, whatever their category. window today lists every activity overlapping today in tz (one running across midnight included), latest the most recent ones over lookback_days (default 30). manual_only keeps only activities logged by hand in Aurboda. The read behind the dashboard's latest activities card.",
    { ...recentActivitiesFilterShape, tz: tzSchema },
    async ({ tz, ...filter }) => {
      const data = await getRecentActivities(user, filter, { tz })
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

  server.tool(
    'get_activity_neighbors',
    'The previous and next activity of the same type as a given activity (plain or "merged:" id), skipping its other merged sources. With same_field, only activities sharing its value of that data field (e.g. the same session_name).',
    { id: z.string().describe('Activity ID'), ...activityNeighborsQuerySchema.shape, tz: tzSchema },
    async ({ id, same_field, tz }) => {
      const neighbors = await getActivityNeighbors(user, id, same_field)
      if (!neighbors) return errorResponse('Activity not found')
      return tzJsonResponse({ data: neighbors, success: true }, tz)
    },
  )

  server.tool(
    'get_activity_item_history',
    `For one activity (plain or merged: id), its list items grouped by an item value such as the exercise of each set (field=sets.exercise): per value the items, their measures (volume, e1rm, max_weight, set_count, max_time, total_reps, max_reps), which of those are records against every earlier session with that value, the previous session with it, and per measure the decaying-best trend (as on the exercise page, trend_half_life_days) just before and after this session. Totals over the whole session. When the item field is backed by the exercise catalogue, muscle_groups splits the session's working sets per muscle group (set_count, volume, total_reps, each set weighted by the exercise's recruitment: a bench press set is 1 for the chest and 0.5 for the shoulders; exercises without muscle groups under null: in_catalogue false when not in the catalogue, true when their entry has no muscle data), most sets first.`,
    { id: z.string().describe('Activity ID'), ...activityItemHistoryQuerySchema.shape, tz: tzSchema },
    async ({ id, field, tz }) => {
      const history = await queryActivityItemHistory(user, id, field)
      if (!history) return errorResponse('Activity not found')
      return tzJsonResponse({ data: history, success: true }, tz)
    },
  )

  server.tool(
    'get_activity_detail',
    `Deep-dive detail for a single activity: summary metrics (distance, avg pace, avg cadence, avg power, avg ground contact time, body battery before/after, elevation gain/loss, HR zones), GPS trace, and per-metric time-series.

Pass id with the "merged:" prefix to include all overlapping cross-source data in the time window.

The 'metrics' parameter controls time-series payload size:
- omit it for summary + GPS only (compact)
- pass 'all' for every metric with data in the activity range
- pass a comma-separated list (e.g. 'heart_rate,speed,elevation') for specific metrics

people lists who the activity was with, when anyone; journal_entries lists the journal entries related to it, newest first. has_track says whether get_activity_track has a stored track for this id.

Source-agnostic: works for any activity that has time-series and/or GPS populated within its time range.`,
    {
      id: z.string().describe('Activity ID. Prefix with "merged:" to get the merged cross-source view.'),
      include_gps: z
        .boolean()
        .optional()
        .default(true)
        .describe('Include GPS trace if locations exist for the activity time range.'),
      metrics: z
        .string()
        .optional()
        .describe(
          `Comma-separated metric names, or 'all' for every available metric. Omit for summary + GPS only.`,
        ),
      tz: tzSchema,
    },
    async ({ id: rawId, include_gps, metrics, tz }) => {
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
              includeGps: include_gps,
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
  )

  server.tool(
    'get_activity_track',
    'Full-resolution GPS track of one activity: points with lat, lon, altitude (alt, metres) and t (seconds since start_time, the start of the row that owns the track, activity_id: for an override, possibly a row it overrides), plus length_m and point_count. full_resolution is false for a shape-only track (a Strava polyline backfill), whose times are spread evenly and unfit for timing.',
    { id: z.string().describe('Activity ID (a "merged:" prefix is accepted and stripped).') },
    async ({ id: rawId }) => {
      const { id } = parseActivityId(rawId)
      const track = await findActivityTrack(user, id)
      if (!track) return errorResponse('No track for activity')
      return jsonResponse(serializeActivityTrack(track))
    },
  )

  server.tool(
    'query_productivity',
    'Query productivity data (from RescueTime) for a time range. Returns application/website usage with productivity scores.',
    { ...timeRangeQuerySchema.shape, tz: tzSchema },
    async ({ end, start, tz }) => {
      const result = await queryProductivity(user, new Date(start), new Date(end), sync)
      return tzJsonResponse({ data: result.data, success: true }, tz)
    },
  )

  server.tool(
    'query_media_plays',
    `Query media plays (videos, music, podcasts and other spoken media) for a time range: plays pushed by an MPRIS logger plus Last.fm scrobbles that are not duplicates of one.
Each play has url, title, artist, album, player, device, started_at/ended_at, played_secs, track_secs (null when unknown), played_ratio and kind: the artist's kind when one is set with set_media_artist_kind, otherwise music for Last.fm plays and MPRIS plays with an artist and an album, else null (classify such plays with a deduction rule's media condition, e.g. by url_host).`,
    { ...mediaPlaysQuerySchema.shape, tz: tzSchema },
    async ({ artist, end, limit, order, start, tz }) => {
      const plays = await getMediaPlaysWithKinds(
        user,
        { end: new Date(end), start: new Date(start) },
        { artist, limit, order },
      )
      return tzJsonResponse({ data: plays, success: true }, tz)
    },
  )

  server.tool(
    'query_top_media',
    'Music and other media plays in a time range grouped by artist, album ("artist — album") or track ("artist — title"): the total plays, the number of distinct artists/albums/tracks and the most played with their play counts. Plays without the grouping key (no album, say) count towards the total only. Pass source lastfm to count only Last.fm scrobbles (or mpris for only the MPRIS logger).',
    { ...topMediaQuerySchema.shape, tz: tzSchema },
    async ({ by, end, limit, source, start, tz }) => {
      const top = await getTopMedia(user, { end: new Date(end), start: new Date(start) }, by, limit, source)
      return tzJsonResponse({ data: top, success: true }, tz)
    },
  )

  server.tool(
    'get_media_summary',
    `Summary of the media plays starting in a time range: total_plays and previous_total_plays (the window of equal length before start), kind_counts (music, spoken, video, unsorted; not narrowed by kinds), days_with_plays (local dates), distinct artists/albums/tracks, first_played/last_played, plays per bucket (day, week, month or year, chosen from the days of the first and last play counted unless given; each bucket from the first play to the last, empty ones included) and the limit most played artists (with their kind), albums and tracks.
kinds (comma-separated music, spoken, video, unsorted) narrows what is counted; artist narrows everything to one artist (case- and accent-insensitive; a name blank once folded matches nothing).`,
    { ...mediaSummaryQuerySchema.shape, tz: tzSchema },
    async ({ tz, ...params }) => {
      const parsed = mediaSummaryQuerySchema.safeParse(params)
      if (!parsed.success) return errorResponse(parsed.error.issues.map((issue) => issue.message).join('; '))
      const summary = await getMediaSummary(user, mediaSummaryOptionsFromQuery(parsed.data))
      return tzJsonResponse({ data: summary, success: true }, tz)
    },
  )

  server.tool(
    'query_uncategorized_apps',
    'Screen time in a time range that no screen-time category matches, grouped by app: the uncategorized total, the number of such apps, and the apps with most time first, each with its most used window titles. Use it to find what to add to a category rule with update_screentime_category.',
    { ...uncategorizedAppsQuerySchema.shape, tz: tzSchema },
    async ({ end, limit, start, titles, tz }) => {
      const data = await getUncategorizedApps(
        user,
        { end: new Date(end), start: new Date(start) },
        { limit, titles },
      )
      return tzJsonResponse({ data, success: true }, tz)
    },
  )

  server.tool(
    'query_top_apps',
    'Screen time in a time range grouped by app: total hours, the number of distinct apps and the most used apps with their hours. Records in screen-time categories marked as excluded from screen time (and their subcategories) are left out.',
    { ...topAppsQuerySchema.shape, tz: tzSchema },
    async ({ end, limit, start, tz }) => {
      const top = await getTopApps(user, { end: new Date(end), start: new Date(start) }, limit)
      return tzJsonResponse({ data: top, success: true }, tz)
    },
  )

  server.tool(
    'get_media_play',
    'Get one media play by id (an MPRIS play id, or a Last.fm scrobble external id), with the same fields as query_media_plays.',
    { id: z.string().describe('Play id from query_media_plays'), tz: tzSchema },
    async ({ id, tz }) => {
      const play = await getMediaPlayWithKind(user, id)
      if (!play) return errorResponse('Media play not found')
      return tzJsonResponse({ data: play, success: true }, tz)
    },
  )

  server.tool(
    'query_productivity_bucketed',
    'Query screentime/productivity data bucketed by time interval, grouped by category. Returns stacked duration per category per bucket. Useful for visualizing time spent on different activities over time.',
    {
      bucket: bucketSizeSchema,
      end: timeRangeQuerySchema.shape.end,
      start: timeRangeQuerySchema.shape.start,
      tz: tzSchema,
    },
    async ({ bucket, end, start, tz }) => {
      const { interval, ms: bucketMs } = (await import('../services/queries/index.ts')).parseBucketSize(
        bucket,
      )
      const { assembleScreentimeBuckets } = await import('../services/queries/index.ts')
      const rows = await (
        await import('../db/index.ts')
      ).getProductivityBucketed(user, new Date(start), new Date(end), interval, tz)

      const buckets = assembleScreentimeBuckets(rows, bucketMs)
      return tzJsonResponse({ bucket, buckets, end, start, success: true }, tz)
    },
  )

  server.tool(
    'query_locations',
    'Query location/place visits for a time range. Returns places visited with names, coordinates, duration, and source (named, detected, owntracks or home_assistant region, or unknown). With last_known_hours, a range that starts before its first GPS fix gets the place of the last earlier fix, marked inferred_from.',
    { ...locationsQuerySchema.shape, tz: tzSchema },
    async ({ end, last_known_hours, start, tz }) => {
      const options = { lastKnownHours: last_known_hours }
      const places = await queryLocations(user, new Date(start), new Date(end), options, isReadOnly)
      return tzJsonResponse({ data: places, success: true }, tz)
    },
  )

  server.tool(
    'query_overnight_stays',
    `Detect overnight stays at a named location.

A night between day D and day D+1 counts when a visit overlaps both the evening window
(>=17:00 of D, configurable via departure_after) and the morning window (<=10:00 of D+1,
configurable via arrival_before), with both moments interpreted in the requested timezone.

Multi-night visits yield one entry per crossed night, all sharing the same arrival/departure
timestamps but with distinct overnight_date values.`,
    { ...overnightStaysQuerySchema.shape },
    async ({ arrival_before, departure_after, end, location_name, start, tz }) => {
      const result = await queryOvernightStays(user, {
        arrivalBefore: arrival_before,
        departureAfter: departure_after,
        end: new Date(end),
        locationName: location_name,
        start: new Date(start),
        tz,
      })
      return tzJsonResponse({ data: result.data, success: true, total_nights: result.total_nights }, tz)
    },
  )

  server.tool(
    'get_places_summary',
    `Where the nights of a time range were spent and the named places visited. Each night (by its
evening date in tz) goes to the place the user was at 03:00 the next morning, a phone at rest
included: nights per named place, nights elsewhere (not a named location), nights without location
data, and nights at home (home_location, default "Home", case-insensitive) and away. Also the
number of distinct named places, the visits to them (fragments of one stay count once) and the five
named places with the most nights, with their nights, visits and hours.`,
    { ...placesSummaryQuerySchema.shape },
    async ({ end, home_location, start, tz }) => {
      const summary = await getPlacesSummary(user, {
        end: new Date(end),
        homeName: home_location,
        start: new Date(start),
        tz,
      })
      return tzJsonResponse({ data: summary, success: true }, tz)
    },
  )

  server.tool(
    'get_location_summary',
    `Aggregated statistics for time spent at a named location: total visits, total nights,
total hours, and an optional per-period breakdown (day/week/month/year).

Pairs naturally with query_overnight_stays — use this for the rolled-up numbers and
query_overnight_stays for the per-night detail.`,
    { ...locationSummaryQuerySchema.shape },
    async ({ end, group_by, location_name, start, tz }) => {
      const summary = await getLocationSummary(user, {
        end: new Date(end),
        groupBy: group_by,
        locationName: location_name,
        start: new Date(start),
        tz,
      })
      return tzJsonResponse({ data: summary, success: true }, tz)
    },
  )
}
