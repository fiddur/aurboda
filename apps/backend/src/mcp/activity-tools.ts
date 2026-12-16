import {
  addActivityBodySchema,
  deleteActivityParamsSchema,
  startActivityBodySchema,
  stopActivityBodySchema,
  tzSchema,
  updateActivityBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { ActivityNotifier } from '../services/deduction-queue.ts'

import { listRunningActivities, startActivity, stopActivity } from '../services/activity-timers.ts'
import {
  addActivity,
  deleteActivity,
  mergeActivities,
  restoreActivity,
  updateActivity,
} from '../services/mutations.ts'
import { backfillUserTracks, defaultTrackBackfillDeps } from '../services/track-backfill.ts'
import { errorResponse, jsonResponse, type McpServer, tzJsonResponse } from './helpers.ts'

export const registerActivityTools = (
  server: McpServer,
  user: string,
  onActivityMutated?: ActivityNotifier,
) => {
  server.tool(
    'add_activity',
    'Add an activity session (exercise type like yoga/running/weightlifting, meditation, nap, rest, …). Pass the specific activity_type directly; structured fields go in `data`, who it was with in `people` (IDs from list_people). activity_type may also be a built-in catalogue type not used yet (list_activity_type_catalog), which is added on first use.',
    {
      ...addActivityBodySchema.shape,
      tz: tzSchema,
    },
    async ({ activity_type, data, end_time, id, notes, people, start_time, title, tz }) => {
      const startDate = new Date(start_time)
      const endDate = end_time ? new Date(end_time) : undefined

      const result = await addActivity(
        user,
        {
          activity_type,
          data,
          end_time: endDate,
          id,
          notes,
          people,
          start_time: startDate,
          title,
        },
        onActivityMutated,
      )

      if (!result.success) {
        return errorResponse(result.error ?? 'Failed to add activity')
      }

      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'start_activity',
    "Start a timer for an activity now (or at start_time): it is stored running (no end, `data.in_progress: true`) until stop_activity; discard it with delete_activity. Pass `id` (a UUID you choose) to make a retry safe. Pass `timer_id`, one of the type's timers with sounds (list_activity_types), to record it: a timer that stops at its length is stopped by the server at start + length. The sounds play only in a client.",
    {
      ...startActivityBodySchema.shape,
      tz: tzSchema,
    },
    async ({ activity_type, data, id, notes, people, start_time, timer_id, title, tz }) => {
      const result = await startActivity(
        user,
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

      if (!result.success) {
        return errorResponse(result.error ?? 'Failed to start activity')
      }

      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'stop_activity',
    'Stop a running activity (one started with start_activity, or a strength session logged live): its end is set to end_time, by default now and never before its start, `data` is merged in and `data.in_progress` set false. Stopping one already stopped answers it unchanged.',
    {
      id: z.string().uuid().describe('The ID of the running activity'),
      ...stopActivityBodySchema.shape,
      tz: tzSchema,
    },
    async ({ id, data, end_time, tz }) => {
      const result = await stopActivity(
        user,
        id,
        { data, end_time: end_time ? new Date(end_time) : undefined },
        onActivityMutated,
      )

      if (!result.success) return errorResponse(result.error)

      return tzJsonResponse(result.activity, tz)
    },
  )

  server.tool(
    'list_running_activities',
    'List the running activities (timers): those with no end and `data.in_progress: true`, whatever their start, newest first, at most 50. Includes strength sessions logged live.',
    { tz: tzSchema },
    async ({ tz }) => tzJsonResponse({ activities: await listRunningActivities(user) }, tz),
  )

  server.tool(
    'delete_activity',
    'Delete an activity by its ID. Returns success if the activity was found and deleted.',
    { ...deleteActivityParamsSchema.shape },
    async ({ id }) => {
      const result = await deleteActivity(user, id)
      return jsonResponse(result)
    },
  )

  server.tool(
    'restore_activity',
    'Restore a soft-deleted activity by its ID.',
    { id: z.string().uuid().describe('The ID of the activity to restore') },
    async ({ id }) => {
      const result = await restoreActivity(user, id)
      return jsonResponse(result)
    },
  )

  server.tool(
    'update_activity',
    'Update an existing activity. Can modify activity_type, start_time, end_time, title, notes, data, and people (replaces who it was with; [] clears). Only provided fields will be updated. Validates that end_time is after start_time (considering both new and existing values).',
    {
      id: z
        .string()
        .describe('The ID of the activity to update (a "merged:" prefix is accepted and stripped)'),
      ...updateActivityBodySchema.shape,
      tz: tzSchema,
    },
    async ({ id, activity_type, data, start_time, end_time, title, notes, people, tz }) => {
      const result = await updateActivity(
        user,
        id,
        {
          activity_type,
          data,
          end_time: end_time ? new Date(end_time) : undefined,
          notes,
          people,
          start_time: start_time ? new Date(start_time) : undefined,
          title,
        },
        onActivityMutated,
      )

      if (!result.success) {
        return errorResponse(result.error ?? 'Failed to update activity')
      }

      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'merge_activities',
    'Permanently merge 2+ activities of the same type into one. Creates a new merged activity spanning the full time range and soft-deletes the originals. Useful for fixing split activities (e.g., a run that got recorded as two separate activities).',
    {
      activity_ids: z.array(z.string().uuid()).min(2).describe('IDs of activities to merge (minimum 2)'),
      notes: z.string().optional().describe('Optional notes override for the merged activity'),
      title: z.string().optional().describe('Optional title override for the merged activity'),
      tz: tzSchema,
    },
    async ({ activity_ids, notes, title, tz }) => {
      const result = await mergeActivities(user, { activity_ids, notes, title }, undefined, onActivityMutated)

      if (!result.success) {
        return errorResponse(result.error ?? 'Failed to merge activities')
      }

      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'backfill_activity_tracks',
    'Build missing activity GPS tracks from stored raw records: Garmin activity details at full resolution, Strava polylines as shape-only tracks. Incremental: only activities without a track. Times the segments each written track covers. Returns counts written per source and skipped.',
    {},
    async () => jsonResponse(await backfillUserTracks(user, defaultTrackBackfillDeps)),
  )
}
