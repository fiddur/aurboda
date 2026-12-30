import {
  outboundSyncAckItemSchema,
  outboundSyncToolSchema,
  reprocessGarminPushesBodySchema,
  resettableSyncProviders,
  syncProviderSchema,
  tzSchema,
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
import { errorResponse, jsonResponse, type McpServer, tzJsonResponse } from './helpers.ts'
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

  server.tool(
    'reprocess_garmin_pushes',
    'Process the stored Connect with Garmin pushes again, the same way a fresh push is processed: every record Garmin pushed since the given time (default 7 days ago, at most 90 days back) is queued and read as it is stored now. Use it after processing failed or changed. Answers how many records were queued.',
    { ...reprocessGarminPushesBodySchema.shape },
    async ({ since }) => {
      if (!reprocessGarminPushes) return errorResponse('Garmin push processing is not available.')
      try {
        const queued = await reprocessGarminPushes(user, since ? new Date(since) : undefined)
        return jsonResponse({ queued, success: true })
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('reprocess_garmin_pushes', error), success: false })
      }
    },
  )

  server.tool(
    'subscribe_withings_push',
    'Ask Withings again to notify this server of new measurements (weight and body composition, temperature, blood pressure and heart rate, profile changes), the same as POST /auth/withings/subscribe. Withings checks the notify URL first, so this fails while it cannot reach the server; the answer carries the push status and the reason of a refusal.',
    {},
    async () => {
      if (!withings) return errorResponse('Withings integration is not available on this server.')
      if (!(await withings.isConnected(user))) {
        return errorResponse('Withings is not connected. Connect it on its data source page first.')
      }
      return jsonResponse({ push: await withings.subscribePush(user), success: true })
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
    'ack_outbound_sync',
    'Acknowledge that outbound sync entries were successfully written to Health Connect. Pass the entry ID and optionally the Health Connect record ID assigned after writing.',
    {
      entries: z
        .array(z.object({ ...outboundSyncAckItemSchema.shape }))
        .min(1)
        .describe('Entries to acknowledge'),
    },
    async ({ entries }) => {
      try {
        let acknowledged = 0
        for (const entry of entries) {
          const ok = await ackOutboundSync(user, entry.id, entry.hc_record_id)
          if (ok) acknowledged++
        }
        return jsonResponse({ acknowledged, success: true })
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('ack_outbound_sync', error), success: false })
      }
    },
  )

  server.tool(
    'requeue_outbound_sync',
    'Re-queue a failed or synced outbound sync entry for retry to Health Connect.',
    {
      id: z.string().uuid().describe('The outbound sync queue entry ID to re-queue'),
    },
    async ({ id }) => {
      try {
        const requeued = await requeueOutboundSync(user, id)
        return jsonResponse({ requeued, success: true })
      } catch (error) {
        return jsonResponse({ error: toolErrorMessage('requeue_outbound_sync', error), success: false })
      }
    },
  )
}
