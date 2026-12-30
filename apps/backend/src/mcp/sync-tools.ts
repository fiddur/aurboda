import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  outboundSyncToolSchema,
  resettableSyncProviders,
  runSourceTaskToolSchema,
  type SourceTask,
  syncProviderSchema,
  tzSchema,
  updateOutboundSyncToolSchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { HomeAssistantClient } from '../integrations/home-assistant/client.ts'

import {
  ackOutboundSync,
  getOutboundSyncHistory,
  getPendingOutboundSync,
  requeueOutboundSync,
} from '../db/index.ts'
import { garminDetailResync } from '../integrations/garmin/sync.ts'
import { resyncDetailAnswer, resyncGarminActivityDetail } from '../services/garmin-resync-detail.ts'
import { listHomeAssistantEntities } from '../services/home-assistant.ts'
import { getSettings } from '../services/settings.ts'
import { resetProviderSyncState } from '../services/sync-reset.ts'
import { getSyncStatus } from '../services/sync-status.ts'
import {
  errorResponse,
  jsonResponse,
  type McpServer,
  parameterError,
  tzJsonResponse,
  untakenParameters,
} from './helpers.ts'
import { registerSyncSourceTool, type SyncSourceDeps } from './sync-source-tool.ts'
import { toolErrorMessage } from './tool-errors.ts'
import { formatInTz } from './tz-utils.ts'

export interface SyncToolDeps extends SyncSourceDeps {
  homeAssistant?: HomeAssistantClient
  reprocessGarminPushes?: (user: string, since?: Date) => Promise<number>
}

const outboundSyncViewsOf = {
  history: async (user: string, limit?: number) => ({ entries: await getOutboundSyncHistory(user, limit) }),
  pending: (user: string, limit?: number) => getPendingOutboundSync(user, limit),
}

export const registerSyncTools = (server: McpServer, user: string, deps: SyncToolDeps = {}) => {
  const {
    garmin,
    homeAssistant,
    onDetailSynced,
    onTrackWritten,
    reprocessGarminPushes,
    stravaQueue,
    withings,
  } = deps

  registerSyncSourceTool(server, user, deps)

  server.tool(
    'resync_garmin_activity_detail',
    "Fetch one activity's Garmin detail (per-second metrics, GPS track) again, through the Garmin Connect login or a Personal API key that Garmin accepts; Connect with Garmin only receives what Garmin sends, so it cannot. The activity, or a source merged with it, must carry a Garmin activity id. Answers the number of points synced, or why it could not: not connected that way, no activity file at Garmin, no Garmin id, not found, or Garmin refused.",
    { id: z.string().describe('Activity ID (a "merged:" prefix is accepted and stripped)') },
    async ({ id }) => {
      const outcome = await resyncGarminActivityDetail(
        user,
        id.replace(/^merged:/, ''),
        garmin && garminDetailResync(garmin, { onDetailSynced, onTrackWritten }),
      )
      const { body } = resyncDetailAnswer(outcome)
      return body.success ? jsonResponse(body) : errorResponse(body.error ?? 'Re-sync failed')
    },
  )

  const sourceTasks: Record<SourceTask, (since?: string) => Promise<CallToolResult>> = {
    reprocess_garmin_pushes: async (since) => {
      if (!reprocessGarminPushes) return errorResponse('Garmin push processing is not available.')
      try {
        const queued = await reprocessGarminPushes(user, since ? new Date(since) : undefined)
        return jsonResponse({ queued, success: true })
      } catch (error) {
        const message = toolErrorMessage('run_source_task reprocess_garmin_pushes', error)
        return jsonResponse({ error: message, success: false })
      }
    },
    subscribe_withings_push: async () => {
      if (!withings) return errorResponse('Withings integration is not available on this server.')
      if (!(await withings.isConnected(user))) {
        return errorResponse('Withings is not connected. Connect it on its data source page first.')
      }
      return jsonResponse({ push: await withings.subscribePush(user), success: true })
    },
  }

  server.tool(
    'run_source_task',
    `Run a repair task of a data source: process stored Garmin pushes again, or ask Withings again for its notifications.
- reprocess_garmin_pushes: process the stored Connect with Garmin pushes again, the same way a fresh push is processed. Every record Garmin pushed since \`since\` (default 7 days ago, at most 90 days back) is queued and read as it is stored now. Use it after processing failed or changed. Answers how many records were queued.
- subscribe_withings_push: ask Withings again to notify this server of new measurements (weight and body composition, temperature, blood pressure and heart rate, profile changes), the same as POST /auth/withings/subscribe. Withings checks the notify URL first, so this fails while it cannot reach the server; the answer carries the push status and the reason of a refusal.`,
    { ...runSourceTaskToolSchema.shape },
    async ({ since, task }) => {
      const untaken = untakenParameters(
        `task "${task}"`,
        { since },
        task === 'reprocess_garmin_pushes' ? ['since'] : [],
      )
      return untaken ? errorResponse(untaken) : sourceTasks[task](since)
    },
  )

  server.tool(
    'list_home_assistant_entities',
    'List the person.* and device_tracker.* entities with coordinates on the configured Home Assistant server, person.* first, to choose home_assistant_entity_id. Needs home_assistant_url and home_assistant_token in user settings; doubles as a connection test.',
    {},
    async () => {
      if (!homeAssistant) {
        return errorResponse('Home Assistant integration is not available on this server.')
      }
      const result = await listHomeAssistantEntities(user, { client: homeAssistant, getSettings })
      return result.ok
        ? jsonResponse({ data: result.entities, success: true })
        : jsonResponse({ error: result.error, success: false })
    },
  )

  server.tool(
    'get_sync_status',
    'Get the current sync status for Oura, Garmin, Strava, RescueTime, Calendar, Last.fm, ActivityWatch, Gravl, Home Assistant, weather, Dropbox, Withings, Wahoo and Nextcloud data sources. Shows last sync time, status, and any errors. For Strava, also includes queue counts (pending and active jobs). For Wahoo, `wahoo_history` tells whether the whole workout history has been listed and which page the next sync goes on from.',
    {
      provider: syncProviderSchema.optional().describe('Which provider to check. Defaults to "all".'),
      tz: tzSchema,
    },
    async ({ provider = 'all', tz }) => {
      try {
        const status = await getSyncStatus(user, provider, stravaQueue)
        return tzJsonResponse({ ...status, success: true }, tz)
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('get_sync_status', error), success: false })
      }
    },
  )

  server.tool(
    'reset_sync_state',
    'Reset sync state for a provider, the same as DELETE /sync/<provider>/state. Use this to recover from stuck "syncing" states or to force a full re-sync. Strava, Gravl and Withings are set idle with their error cleared and keep the last sync time, so the next sync continues from it; every other provider forgets status, error and last sync time, so the next sync is a first sync (Dropbox also lists its whole folder again; Nextcloud reads every chosen calendar and every address book with linked contacts again, and lists its whole folder of activity files again; Wahoo keeps which workouts it imported).',
    {
      data_type: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          'Specific data type to reset (e.g. "activities", or a calendar\'s name). If omitted, resets all data types for the provider; Gravl, Home Assistant, weather and Withings have only one.',
        ),
      provider: z.enum(resettableSyncProviders).describe('Which provider to reset sync state for'),
    },
    async ({ data_type, provider }) => {
      try {
        await resetProviderSyncState(user, provider, data_type)
        return jsonResponse({ data_type: data_type ?? 'all', provider, reset: true, success: true })
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('reset_sync_state', error), success: false })
      }
    },
  )

  server.tool(
    'get_outbound_sync',
    'Changes (inserts, updates, deletes) queued for the Android app to write to Health Connect: the pending ones, or the history with completed and failed ones. The history shows fail_count and fail_reason, to debug sync issues.',
    { ...outboundSyncToolSchema.shape, tz: tzSchema },
    async ({ limit, tz, view = 'pending' }) => {
      try {
        const { entries, ...totals } = await outboundSyncViewsOf[view](user, limit)
        return tzJsonResponse(
          {
            count: entries.length,
            data: entries.map((e) => ({
              ...e,
              created_at: formatInTz(e.created_at, tz),
              synced_at: e.synced_at ? formatInTz(e.synced_at, tz) : undefined,
            })),
            success: true,
            ...totals,
          },
          tz,
        )
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('get_outbound_sync', error), success: false })
      }
    },
  )

  server.tool(
    'update_outbound_sync',
    `Acknowledge entries of the Health Connect queue as written, or queue one again. The entries are those of get_outbound_sync.
- action ack: the \`entries\` were successfully written to Health Connect. Each has the entry ID and optionally the Health Connect record ID assigned after writing. Answers how many were \`acknowledged\`.
- action requeue: try the failed or synced entry \`id\` again. Answers \`requeued\`.`,
    { ...updateOutboundSyncToolSchema.shape },
    async ({ action, entries, id }) => {
      const problem = parameterError(
        `action "${action}"`,
        { entries, id },
        { needs: [action === 'ack' ? 'entries' : 'id'] },
      )
      if (problem) return errorResponse(problem)
      try {
        if (action === 'requeue') {
          return jsonResponse({ requeued: await requeueOutboundSync(user, id!), success: true })
        }
        let acknowledged = 0
        for (const entry of entries!) {
          const ok = await ackOutboundSync(user, entry.id, entry.hc_record_id)
          if (ok) acknowledged++
        }
        return jsonResponse({ acknowledged, success: true })
      } catch (error) {
        const message = toolErrorMessage(`update_outbound_sync ${action}`, error)
        return jsonResponse({ error: message, success: false })
      }
    },
  )
}
