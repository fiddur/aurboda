import {
  linkNextcloudContactsBodySchema,
  nextcloudFoldersQuerySchema,
  setNextcloudCalendarsBodySchema,
  setNextcloudFilesFolderBodySchema,
  startNextcloudLoginBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { NextcloudService } from '../services/nextcloud.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { CONTACT_LINK_NOT_FOUND } from '../services/nextcloud-contacts.ts'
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
    'Ask Nextcloud once whether the user has finished the sign-in, and store the connection and start a sync when they have: pending, connected, expired (after 20 minutes, start again) or not_started. Signing in to another server or as another user forgets the chosen calendars, the links between people and contacts, and the folder activity files are imported from. The same as POST /nextcloud/login/poll.',
    {},
    () => answer((service) => service.pollLogin(user)),
  )

  server.tool(
    'disconnect_nextcloud',
    'Disconnect Nextcloud: withdraw the app password at Nextcloud (best effort; when `revoked` is false, the user removes the app password named Aurboda in their security settings in Nextcloud), and delete the connection, the chosen calendars, the links between people and contacts, the folder activity files are imported from, and the sync state. Events and activities already imported stay, and so do the people and their dates. The same as DELETE /nextcloud.',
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
    'list_nextcloud_contacts',
    'List the contacts in every address book of the connected Nextcloud account as Nextcloud has them now, each with its birthday and other dates, the `person` it is linked to, or else the `suggested_person` of the same name. An address book that could not be read has an `error`. The same as GET /nextcloud/contacts.',
    {},
    () => answer((service) => service.listContacts(user)),
  )

  server.tool(
    'link_nextcloud_contacts',
    "Link Nextcloud contacts, by `addressbook_href` and `uid` from list_nextcloud_contacts, each to the person `person_id` or, without one, to a new person with the contact's name. The birthday and dates of the contact are added to the person right away, and later syncs carry changes from Nextcloud; a date the person already has, or that is changed in Aurboda afterwards, is left alone, and nothing is ever written to Nextcloud. `notify_days_before` sets a reminder on what this adds. A contact that cannot be linked is in `failed` with the reason. The same as POST /nextcloud/contacts/links.",
    { ...linkNextcloudContactsBodySchema.shape },
    (params) => answer((service) => service.linkContacts(user, params)),
  )

  server.tool(
    'unlink_nextcloud_contact',
    'Unlink a person from their Nextcloud contact. The person and all their dates stay, and no longer follow the contact. The same as DELETE /nextcloud/contacts/links/{person_id}.',
    { person_id: z.string().uuid().describe('The linked person') },
    ({ person_id }) =>
      answer(async (service) => {
        if (!(await service.unlinkContact(user, person_id))) {
          throw new NextcloudInputError(CONTACT_LINK_NOT_FOUND)
        }
        return { success: true }
      }),
  )

  server.tool(
    'get_nextcloud_files_folder',
    'The folder in Nextcloud whose FIT, GPX and TCX files are imported as activities, with its subfolders; null when none is chosen. Asks nothing of Nextcloud. The same as GET /nextcloud/files/folder.',
    {},
    () => answer((service) => service.getFilesFolder(user)),
  )

  server.tool(
    'list_nextcloud_folders',
    'List the folders directly in a folder of the connected Nextcloud account, by name, to find the one to import activity files from; without `path`, those at the top of their files. The same as GET /nextcloud/files/folders.',
    { ...nextcloudFoldersQuerySchema.shape },
    ({ path }) => answer((service) => service.listFolders(user, path)),
  )

  server.tool(
    'set_nextcloud_files_folder',
    'Choose the one folder in Nextcloud whose FIT, GPX and TCX files are imported as activities, with its subfolders, by a path such as `/Sport/Rides` (`/` for all files, null to import none). Another folder is read from the start, and a file imported before is recognised by its content. Activities already imported stay, and nothing is ever written to Nextcloud. Call sync_nextcloud afterwards to read it now. The same as PUT /nextcloud/files/folder.',
    { ...setNextcloudFilesFolderBodySchema.shape },
    ({ folder_path }) => answer((service) => service.setFilesFolder(user, folder_path)),
  )

  server.tool(
    'sync_nextcloud',
    'Sync the chosen Nextcloud calendars, each that changed since the last sync and each at least once a day, the contacts that people are linked to, and the new and changed activity files in the chosen folder. Runs in the background: answers syncing, already_syncing or not_connected; follow it with get_sync_status (provider nextcloud). The same as POST /sync/nextcloud.',
    {},
    () => answer(async (service) => ({ status: await service.startSync(user), success: true })),
  )
}
