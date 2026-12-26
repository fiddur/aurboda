/** Productivity routes live in productivity-router.ts. */
import {
  type ActivitiesQuery,
  activitiesQuerySchema,
  type ActivitiesResponse,
  type ActivityComputedMetrics,
  type ActivityConflictError,
  type ActivityDetailResponse,
  type ActivityFullDetailQuery,
  activityFullDetailQuerySchema,
  type ActivityFullDetailResponse,
  type ActivityItemHistoryQuery,
  activityItemHistoryQuerySchema,
  type ActivityItemHistoryResponse,
  type ActivityNeighborsQuery,
  activityNeighborsQuerySchema,
  type ActivityNeighborsResponse,
  type ActivityRouteSummary,
  type ActivityTrackResponse,
  type AddActivityBody,
  addActivityBodySchema,
  type AddActivityResponse,
  type BaseResponse,
  type DeleteActivityResponse,
  type MergeActivitiesBody,
  mergeActivitiesBodySchema,
  type MergeActivitiesResponse,
  type NearbyActivitiesQuery,
  nearbyActivitiesQuerySchema,
  type NearbyActivitiesResponse,
  type RecentActivitiesQuery,
  recentActivitiesQuerySchema,
  type RecentActivitiesResponse,
  type ResyncActivityDetailResponse,
  type RunningActivitiesResponse,
  type StartActivityBody,
  startActivityBodySchema,
  type StopActivityBody,
  stopActivityBodySchema,
  type UnknownPeopleError,
  type UpdateActivityBody,
  updateActivityBodySchema,
  type UpdateActivityResponse,
  type UploadFitResponse,
} from '@aurboda/api-spec'

import type { ResyncActivityDetailFn } from '../integrations/garmin/sync.ts'
import type { ActivityNotifier } from '../services/deduction-queue.ts'

import { singleUpload } from '../api/upload.ts'
import {
  blendGroupData,
  getActivityById,
  getAllActivityTypeNames,
  getDeductionRule,
  getNearbyActivities,
  getOverlappingActivities,
  getRouteForActivity,
  insertTimeSeries,
  pickOverrideWinner,
  type TimeSeriesPoint,
} from '../db/index.ts'
import { httpError, logHiddenError, routeErrorMessage } from '../http-error.ts'
import { firstActivityFeatures } from '../services/activity-features.ts'
import { activityPeopleOf, refusalBody } from '../services/activity-people.ts'
import { listRunningActivities, startActivity, stopActivity } from '../services/activity-timers.ts'
import { parseFitBuffer } from '../services/fit-parser.ts'
import { resyncDetailAnswer, resyncGarminActivityDetail } from '../services/garmin-resync-detail.ts'
import {
  type AddActivityResult,
  addActivity,
  deleteActivity,
  mergeActivities,
  restoreActivity,
  updateActivity,
} from '../services/mutations.ts'
import { listJournalEntryRefs } from '../services/notes.ts'
import {
  computeActivityDetailMetrics,
  dedupeCommentsForIds,
  getActivityFullDetail,
  getActivityNeighbors,
  getCommentsMap,
  getRecentActivities,
  parseActivityId,
  parseDataFilter,
  parseMetricsParam,
  queryActivities,
  queryActivityItemHistory,
  resolveActivityWindow,
  type SyncProvider,
} from '../services/queries/index.ts'
import { activitySegmentEfforts } from '../services/segments.ts'
import { getUserTimezone } from '../services/settings.ts'
import {
  activityShowsTrack,
  findActivityTrack,
  serializeActivityTrack,
  trackOwnerIds,
} from '../services/tracks.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { requireUuidParam, validateBody, validateQuery } from '../validation.ts'

type ActivityRow = Awaited<ReturnType<typeof getActivityById>> & {}

type AddedActivityAnswer =
  | { status: 200; body: AddActivityResponse }
  | {
      status: 400 | 409
      body: ActivityConflictError | UnknownPeopleError | { error?: string; success: false }
    }

/** The status and body `POST /activities` and `POST /activities/start` answer an add with. */
const addedActivityAnswer = (result: AddActivityResult): AddedActivityAnswer => {
  if (result.success) {
    return {
      body: {
        data: {
          activity_type: result.activity_type!,
          end_time: result.end_time,
          id: result.id!,
          start_time: result.start_time!,
          title: result.title,
        },
        success: true,
      },
      status: 200,
    }
  }
  const { error_code, ...refusal } = result
  if (error_code === 'activity_deleted') {
    return { body: { error: result.error ?? 'Activity deleted', error_code, success: false }, status: 409 }
  }
  return { body: refusalBody({ ...refusal, error_code }), status: 400 }
}

/** The route of the first of `ids` that has one: a merged activity's sources may be routed individually. */
const routeSummary = async (user: string, ids: string[]): Promise<ActivityRouteSummary | undefined> => {
  for (const id of ids) {
    const route = await getRouteForActivity(user, id)
    if (route) return { activity_count: route.activity_count, id: route.id, name: route.name }
  }
  return undefined
}

const RULE_REFERENCE_KEYS = ['rule_id', '_enriched_by', '_retyped_by', '_titled_by'] as const

/** Names of the deduction rules an activity's data points at, keyed by rule id. */
const resolveReferencedRules = async (
  user: string,
  data: Record<string, unknown> | undefined,
): Promise<Record<string, string> | undefined> => {
  const ruleIds = new Set(
    RULE_REFERENCE_KEYS.map((key) => data?.[key]).filter((id): id is string => typeof id === 'string'),
  )
  const referenced: Record<string, string> = {}
  for (const ruleId of ruleIds) {
    const rule = await getDeductionRule(user, ruleId)
    if (rule) referenced[ruleId] = rule.name
  }
  return Object.keys(referenced).length > 0 ? referenced : undefined
}

const buildMergedResponse = async (
  user: string,
  activity: NonNullable<ActivityRow>,
  activityMetrics: ActivityComputedMetrics,
) => {
  const overlapping = await getOverlappingActivities(user, activity)
  const hasMultipleSources = overlapping.length > 1

  const sourceRecords = hasMultipleSources
    ? overlapping.map((a) => {
        const data = a.data
        const dataOrigin = data?.dataOrigin
        return {
          activity_type: a.activity_type,
          data_origin: typeof dataOrigin === 'string' ? dataOrigin : undefined,
          end_time: a.end_time?.toISOString(),
          id: a.id!,
          source: a.source,
          start_time: a.start_time.toISOString(),
          title: a.title,
        }
      })
    : undefined

  const overrideWinner = pickOverrideWinner(overlapping)
  const blended = overrideWinner ? [overrideWinner] : overlapping

  const mergedStartTime = hasMultipleSources
    ? new Date(Math.min(...blended.map((a) => a.start_time.getTime()))).toISOString()
    : undefined
  const mergedEndTime = hasMultipleSources
    ? new Date(Math.max(...blended.map((a) => (a.end_time ?? a.start_time).getTime()))).toISOString()
    : undefined

  const sorted = [...blended].sort((a, b) => a.start_time.getTime() - b.start_time.getTime())
  const mergedTitle = overrideWinner
    ? overrideWinner.title
    : (sorted.find((a) => a.title)?.title ?? activity.title)
  const blendedData = blendGroupData(blended)
  const mergedData = overrideWinner
    ? overrideWinner.data
    : Object.keys(blendedData).length > 0
      ? blendedData
      : activity.data

  // For merged activities, recompute over the full merged time range — HR
  // zones, HRV, and summary metrics all need the wider window.
  let metrics = activityMetrics
  if (mergedStartTime && mergedEndTime) {
    metrics = await computeActivityDetailMetrics(user, {
      data: mergedData,
      end_time: new Date(mergedEndTime),
      start_time: new Date(mergedStartTime),
    })
  }

  // Collect user notes/comments across every merged source (deduped by id) so
  // the detail page's Notes row reflects the real note (#794).
  const commentLookupIds = overlapping.map((a) => a.id).filter((id): id is string => Boolean(id))
  const commentsMap = await getCommentsMap(user, 'activity', commentLookupIds)
  const comments = dedupeCommentsForIds(commentsMap, commentLookupIds)
  const sourceIds = [...new Set([activity.id!, ...commentLookupIds])]
  const rowIds = [...sourceIds, ...(activity.override_target_ids ?? [])]
  const [route, features, segmentEfforts, people, journalEntries] = await Promise.all([
    routeSummary(user, sourceIds),
    firstActivityFeatures(user, sourceIds),
    activitySegmentEfforts(user, sourceIds),
    activityPeopleOf(user, rowIds),
    listJournalEntryRefs(user, 'activity', rowIds),
  ])

  return {
    ...metrics,
    activity_type: activity.activity_type,
    comments,
    data: mergedData,
    end_time: activity.end_time?.toISOString(),
    features,
    id: activity.id,
    journal_entries: journalEntries,
    merged_end_time: mergedEndTime,
    merged_start_time: mergedStartTime,
    override_target_ids: activity.override_target_ids,
    people,
    route,
    segment_efforts: segmentEfforts,
    source: activity.source,
    source_records: sourceRecords,
    start_time: activity.start_time.toISOString(),
    title: mergedTitle,
  }
}

export const createActivitiesRouter = (
  authMiddleware: AnyMiddleware,
  syncProvider?: SyncProvider,
  onActivityMutated?: ActivityNotifier,
  resyncActivityDetail?: ResyncActivityDetailFn,
): TypedRouter => {
  const router = typedRouter()
  const activityId = requireUuidParam()
  const activityViewId = requireUuidParam('id', (raw) => parseActivityId(raw).id)

  router.get<Record<string, never>, ActivitiesResponse, unknown, ActivitiesQuery>(
    '/activities',
    authMiddleware,
    validateQuery(activitiesQuerySchema),
    async (req, res) => {
      const {
        start,
        end,
        types: typesParam,
        exclude_types: excludeTypesParam,
        data_filter: dataFilterStr,
        deduction_rule_id: deductionRuleId,
        route_id: routeId,
        category,
        person_id: personId,
      } = req.query
      const user = req.user!

      // When no types specified, query all activity types (not just those with definitions)
      let types = typesParam ? typesParam.split(',') : await getAllActivityTypeNames(user)

      if (excludeTypesParam) {
        const excludeSet = new Set(excludeTypesParam.split(','))
        types = types.filter((t) => !excludeSet.has(t))
      }

      const activities = await queryActivities(
        user,
        types,
        new Date(start),
        new Date(end),
        syncProvider,
        parseDataFilter(dataFilterStr),
        deductionRuleId,
        routeId,
        category,
        { people: true, person_id: personId },
      )
      res.json({ data: activities, success: true })
    },
  )

  router.get<Record<string, never>, RecentActivitiesResponse, unknown, RecentActivitiesQuery>(
    '/activities/recent',
    authMiddleware,
    validateQuery(recentActivitiesQuerySchema),
    async (req, res) => {
      const user = req.user!
      const { exclude_types, limit, lookback_days, manual_only, types, tz, window } = req.query
      const list = (value: string | undefined) => value?.split(',').filter((t) => t.length > 0)
      const data = await getRecentActivities(
        user,
        { exclude_types: list(exclude_types), limit, lookback_days, manual_only, types: list(types), window },
        { tz: tz ?? (await getUserTimezone(user)) },
      )
      res.json({ data, success: true })
    },
  )

  router.get<Record<string, never>, RunningActivitiesResponse>(
    '/activities/running',
    authMiddleware,
    async (req, res) => {
      res.json({ data: await listRunningActivities(req.user!), success: true })
    },
  )

  router.post<
    Record<string, never>,
    AddActivityResponse | ActivityConflictError | UnknownPeopleError,
    AddActivityBody
  >('/activities', authMiddleware, validateBody(addActivityBodySchema), async (req, res) => {
    const {
      activity_type,
      start_time,
      end_time,
      id,
      title,
      notes,
      merge_span,
      people,
      data: bodyData,
    } = req.body
    const user = req.user!

    const startDate = new Date(start_time)
    const endDate = end_time ? new Date(end_time) : undefined

    const result = await addActivity(
      user,
      {
        activity_type,
        data: bodyData,
        end_time: endDate,
        id,
        merge_span,
        notes,
        people,
        start_time: startDate,
        title,
      },
      onActivityMutated,
    )

    const { body, status } = addedActivityAnswer(result)
    res.status(status).json(body)
  })

  router.post<
    Record<string, never>,
    AddActivityResponse | ActivityConflictError | UnknownPeopleError,
    StartActivityBody
  >('/activities/start', authMiddleware, validateBody(startActivityBodySchema), async (req, res) => {
    const { activity_type, data, id, notes, people, start_time, timer_id, title } = req.body
    const result = await startActivity(
      req.user!,
      {
        activity_type,
        data,
        id,
        notes,
        people,
        start_time: start_time ? new Date(start_time) : undefined,
        timer_id,
        title,
      },
      onActivityMutated,
    )

    const { body, status } = addedActivityAnswer(result)
    res.status(status).json(body)
  })

  const upload = singleUpload({ field: 'fit_file', fields: 2, fileSize: 10 * 1024 * 1024 })

  router.post<Record<string, never>, UploadFitResponse>(
    '/activities/upload-fit',
    authMiddleware,
    upload,
    async (req, res) => {
      const user = req.user!
      const file = req.file

      if (!file) {
        res.status(400).json({ error: 'No file uploaded', success: false })
        return
      }

      let fitActivities
      try {
        const { buffer, byteLength, byteOffset } = file.buffer
        fitActivities = await parseFitBuffer(buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer)
      } catch (error) {
        logHiddenError('POST /activities/upload-fit', error)
        throw httpError(400, routeErrorMessage(error, 'Failed to parse FIT file'))
      }

      const results: NonNullable<AddActivityResponse['data']>[] = []

      for (const fitAct of fitActivities) {
        const result = await addActivity(
          user,
          {
            activity_type: fitAct.activity_type,
            data: fitAct.data,
            end_time: fitAct.end_time,
            notes: fitAct.notes,
            start_time: fitAct.start_time,
            title: fitAct.title,
          },
          onActivityMutated,
        )

        if (!result.success) {
          res.status(400).json({ error: result.error, success: false })
          return
        }

        if (fitAct.timeSeries.length > 0 && result.id) {
          const points: TimeSeriesPoint[] = fitAct.timeSeries.map((ts) => ({
            metric: ts.metric,
            source: 'aurboda' as const,
            time: ts.time,
            value: ts.value,
          }))
          await insertTimeSeries(user, points)
        }

        results.push({
          activity_type: fitAct.activity_type,
          end_time: fitAct.end_time.toISOString(),
          id: result.id!,
          start_time: fitAct.start_time.toISOString(),
          title: fitAct.title,
        })
      }

      res.json({
        data: results.length === 1 ? results[0] : results,
        success: true,
      })
    },
  )

  router.post<Record<string, never>, MergeActivitiesResponse, MergeActivitiesBody>(
    '/activities/merge',
    authMiddleware,
    validateBody(mergeActivitiesBodySchema),
    async (req, res) => {
      const { activity_ids, title, notes } = req.body
      const user = req.user!

      const result = await mergeActivities(user, { activity_ids, notes, title }, undefined, onActivityMutated)

      if (!result.success) {
        return res.status(400).json({ error: result.error, success: false })
      }

      res.json({
        data: {
          activity_type: result.activity_type!,
          end_time: result.end_time,
          id: result.id,
          source: 'aurboda',
          start_time: result.start_time!,
          title: result.title,
        },
        success: true,
      })
    },
  )

  router.get<{ id: string }, NearbyActivitiesResponse, unknown, NearbyActivitiesQuery>(
    '/activities/:id/nearby',
    authMiddleware,
    activityId,
    validateQuery(nearbyActivitiesQuerySchema),
    async (req, res) => {
      const { id } = req.params
      const user = req.user!
      const { hours } = req.query

      const activity = await getActivityById(user, id)
      if (!activity) {
        return res.status(404).json({ data: [], error: 'Activity not found', success: false })
      }

      const nearby = await getNearbyActivities(
        user,
        id,
        activity.activity_type,
        activity.start_time,
        activity.end_time,
        hours,
      )

      res.json({
        data: nearby.map((a) => ({
          activity_type: a.activity_type,
          data: a.data,
          end_time: a.end_time?.toISOString(),
          id: a.id,
          source: a.source,
          start_time: a.start_time.toISOString(),
          title: a.title,
        })),
        success: true,
      })
    },
  )

  router.get<{ id: string }, ActivityNeighborsResponse, unknown, ActivityNeighborsQuery>(
    '/activities/:id/neighbors',
    authMiddleware,
    activityViewId,
    validateQuery(activityNeighborsQuerySchema),
    async (req, res) => {
      const neighbors = await getActivityNeighbors(req.user!, req.params.id, req.query.same_field)
      if (!neighbors) return res.status(404).json({ error: 'Activity not found', success: false })
      res.json({ data: neighbors, success: true })
    },
  )

  router.get<{ id: string }, ActivityItemHistoryResponse, unknown, ActivityItemHistoryQuery>(
    '/activities/:id/item-history',
    authMiddleware,
    activityViewId,
    validateQuery(activityItemHistoryQuerySchema),
    async (req, res) => {
      const history = await queryActivityItemHistory(req.user!, req.params.id, req.query.field)
      if (!history) return res.status(404).json({ error: 'Activity not found', success: false })
      res.json({ data: history, success: true })
    },
  )

  router.delete<{ id: string }, DeleteActivityResponse>(
    '/activities/:id',
    authMiddleware,
    activityId,
    async (req, res) => {
      const { id } = req.params
      const user = req.user!

      const result = await deleteActivity(user, id)

      if (!result.success) {
        return res.status(404).json({ error: 'Activity not found', success: false })
      }

      res.json({ success: true })
    },
  )

  router.patch<{ id: string }, UpdateActivityResponse | UnknownPeopleError, UpdateActivityBody>(
    '/activities/:id',
    authMiddleware,
    activityViewId,
    validateBody(updateActivityBodySchema),
    async (req, res) => {
      const { id } = req.params
      const {
        activity_type,
        start_time,
        end_time,
        title,
        notes,
        data: bodyData,
        override_target_ids,
        people,
      } = req.body
      const user = req.user!

      const result = await updateActivity(
        user,
        id,
        {
          activity_type,
          data: bodyData,
          end_time: end_time === null ? null : end_time ? new Date(end_time) : undefined,
          notes,
          override_target_ids,
          people,
          start_time: start_time ? new Date(start_time) : undefined,
          title,
        },
        onActivityMutated,
      )

      if (!result.success) {
        return res.status(result.error === 'Activity not found' ? 404 : 400).json(refusalBody(result))
      }

      res.json({
        data: {
          activity_type: result.activity_type!,
          end_time: result.end_time ?? undefined,
          id: result.id!,
          start_time: result.start_time!,
          title: result.title,
        },
        success: true,
      })
    },
  )

  // Supports merged: prefix -- merged:<uuid> returns merged view, plain uuid returns raw activity
  router.get<{ id: string }, ActivityDetailResponse>(
    '/activities/:id',
    authMiddleware,
    activityViewId,
    async (req, res) => {
      const rawId = req.params.id
      const user = req.user!

      const isMerged = rawId.startsWith('merged:')
      const realId = isMerged ? rawId.slice('merged:'.length) : rawId

      const activity = await getActivityById(user, realId, true)
      if (!activity) {
        return res.status(404).json({ error: 'Activity not found', success: false })
      }

      const ownerIds = trackOwnerIds(realId, activity)
      const [activityMetrics, hasTrack] = await Promise.all([
        computeActivityDetailMetrics(user, activity),
        activityShowsTrack(user, realId, activity),
      ])

      if (isMerged && !activity.deleted_at) {
        const data = await buildMergedResponse(user, activity, activityMetrics)
        return res.json({
          data: { ...data, has_track: hasTrack },
          referenced_rules: await resolveReferencedRules(user, data.data),
          success: true,
        })
      }

      // Attach user notes/comments so the detail page's Notes row and edit-mode
      // notes textarea reflect the real note (#794).
      const commentsMap = await getCommentsMap(user, 'activity', [realId])
      const route = activity.deleted_at ? undefined : await routeSummary(user, [realId])
      const features = activity.deleted_at ? undefined : await firstActivityFeatures(user, ownerIds)
      const segmentEfforts = activity.deleted_at ? undefined : await activitySegmentEfforts(user, ownerIds)
      const [people, journalEntries] = await Promise.all([
        activityPeopleOf(user, ownerIds),
        listJournalEntryRefs(user, 'activity', ownerIds),
      ])

      res.json({
        data: {
          ...activityMetrics,
          activity_type: activity.activity_type,
          comments: commentsMap.get(realId) ?? [],
          data: activity.data,
          deleted_at: activity.deleted_at?.toISOString(),
          end_time: activity.end_time?.toISOString(),
          features,
          has_track: hasTrack,
          id: activity.id,
          journal_entries: journalEntries,
          override_target_ids: activity.override_target_ids,
          people,
          route,
          segment_efforts: segmentEfforts,
          source: activity.source,
          start_time: activity.start_time.toISOString(),
          title: activity.title,
        },
        referenced_rules: await resolveReferencedRules(user, activity.data),
        success: true,
      })
    },
  )

  router.get<{ id: string }, ActivityFullDetailResponse, unknown, ActivityFullDetailQuery>(
    '/activities/:id/full',
    authMiddleware,
    activityViewId,
    validateQuery(activityFullDetailQuerySchema),
    async (req, res) => {
      const user = req.user!
      const { id, isMerged } = parseActivityId(req.params.id)
      const { metrics, include_gps } = req.query

      const activity = await getActivityById(user, id, true)
      if (!activity) {
        return res.status(404).json({ error: 'Activity not found', success: false })
      }

      const window = await resolveActivityWindow(user, activity, isMerged)
      const ownerIds = trackOwnerIds(id, activity)
      const [activityMetrics, fullDetail, features, segmentEfforts, people, journalEntries, hasTrack] =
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

      res.json({
        data: {
          ...activityMetrics,
          ...fullDetail,
          activity_type: activity.activity_type,
          data: window.data,
          deleted_at: activity.deleted_at?.toISOString(),
          end_time: activity.end_time?.toISOString(),
          features,
          has_track: hasTrack,
          id: activity.id,
          journal_entries: journalEntries,
          override_target_ids: activity.override_target_ids,
          people,
          segment_efforts: segmentEfforts,
          source: activity.source,
          start_time: activity.start_time.toISOString(),
          title: activity.title,
        },
        success: true,
      })
    },
  )

  router.get<{ id: string }, ActivityTrackResponse>(
    '/activities/:id/track',
    authMiddleware,
    activityViewId,
    async (req, res) => {
      const { id } = parseActivityId(req.params.id)
      const track = await findActivityTrack(req.user!, id)
      if (!track) {
        return res.status(404).json({ error: 'No track for activity', success: false })
      }
      res.json({ data: serializeActivityTrack(track), success: true })
    },
  )

  router.post<{ id: string }, BaseResponse>(
    '/activities/:id/restore',
    authMiddleware,
    activityId,
    async (req, res) => {
      const { id } = req.params
      const user = req.user!

      const result = await restoreActivity(user, id)
      if (!result.success) {
        return res.status(404).json({ error: 'Activity not found or not deleted', success: false })
      }

      res.json({ success: true })
    },
  )

  router.post<{ id: string }, UpdateActivityResponse | ActivityConflictError, StopActivityBody>(
    '/activities/:id/stop',
    authMiddleware,
    activityId,
    validateBody(stopActivityBodySchema),
    async (req, res) => {
      const { data, end_time } = req.body
      const result = await stopActivity(
        req.user!,
        req.params.id,
        { data, end_time: end_time ? new Date(end_time) : undefined },
        onActivityMutated,
      )

      if (result.success) return res.json({ data: result.activity, success: true })
      if (result.error_code) {
        return res
          .status(result.status)
          .json({ error: result.error, error_code: result.error_code, success: false })
      }
      res.status(result.status).json({ error: result.error, success: false })
    },
  )

  router.post<{ id: string }, ResyncActivityDetailResponse>(
    '/activities/:id/resync-detail',
    authMiddleware,
    async (req, res) => {
      const { id } = parseActivityId(req.params.id)
      const outcome = await resyncGarminActivityDetail(req.user!, id, resyncActivityDetail)
      const { body, http_status } = resyncDetailAnswer(outcome)
      res.status(http_status).json(body)
    },
  )

  return router
}
