import { setNextcloudCalendarsBodySchema, startNextcloudLoginBodySchema } from '@aurboda/api-spec'

import type { NextcloudService } from '../services/nextcloud.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export type NextcloudToolService = Omit<NextcloudService, 'isConnected' | 'syncNow'>

export const registerNextcloudTools = (server: McpServer, user: string, nextcloud?: NextcloudToolService) => {
  const answer = async (run: (service: NextcloudToolService) => Promise<unknown>) => {
    if (!nextcloud) return errorResponse('Nextcloud integration is not available on this server.')
    try {
      return jsonResponse(await run(nextcloud))
    } catch (error) {
      if (error instanceof NextcloudInputError || error instanceof NextcloudApiError) {
        return errorResponse(error.message)
      }
      throw error
    }
  }

  server.tool(
    'get_nextcloud_connection',
    'Whether a Nextcloud account is connected, its server and login name, and a sign-in that is waiting to be finished. Asks nothing of Nextcloud. The same as GET /nextcloud.',
    {},
    () => answer((service) => service.getConnection(user)),
  )

  server.tool(
    'start_nextcloud_login',
    'Start a sign-in at a Nextcloud server: give the user `login_url` to open in a browser, where they sign in and allow Aurboda, then call poll_nextcloud_login until it answers connected. Never ask for their password: Aurboda gets an app password of its own. Replaces a sign-in that was waiting; an existing connection stays until the new one is made. The same as POST /nextcloud/login.',
    { ...startNextcloudLoginBodySchema.shape },
    ({ server_url }) => answer((service) => service.startLogin(user, server_url)),
  )

  server.tool(
    'poll_nextcloud_login',
    'Ask Nextcloud once whether the user has finished the sign-in, and store the connection and start a sync when they have: pending, connected, expired (after 20 minutes, start again) or not_started. Signing in to another server or as another user forgets the chosen calendars. The same as POST /nextcloud/login/poll.',
    {},
    () => answer((service) => service.pollLogin(user)),
  )

  server.tool(
    'disconnect_nextcloud',
    'Disconnect Nextcloud: withdraw the app password at Nextcloud (best effort; when `revoked` is false, the user removes the app password named Aurboda in their security settings in Nextcloud), and delete the connection, the chosen calendars and the sync state. Events already synced stay. The same as DELETE /nextcloud.',
    {},
    () => answer((service) => service.disconnect(user)),
  )

  server.tool(
    'list_nextcloud_calendars',
    'List the calendars of the connected Nextcloud account, each with whether it is synced, and for a synced one the calendar name its events carry, when it was last read and why it failed. A synced one that is no longer on Nextcloud has `missing`. The same as GET /nextcloud/calendars.',
    {},
    () => answer((service) => service.listCalendars(user)),
  )

  server.tool(
    'set_nextcloud_calendars',
    'Choose which Nextcloud calendars are synced, by `href` from list_nextcloud_calendars. The list is the whole selection: a calendar left out is no longer synced, and its events stay. Call sync_nextcloud afterwards to read them now. The same as PUT /nextcloud/calendars.',
    { ...setNextcloudCalendarsBodySchema.shape },
    ({ hrefs }) => answer((service) => service.setCalendars(user, hrefs)),
  )

  server.tool(
    'sync_nextcloud',
    'Sync the chosen Nextcloud calendars: each that changed since the last sync, and each at least once a day. Runs in the background: answers syncing, already_syncing or not_connected; follow it with get_sync_status (provider nextcloud). The same as POST /sync/nextcloud.',
    {},
    () => answer(async (service) => ({ status: await service.startSync(user), success: true })),
  )
}
