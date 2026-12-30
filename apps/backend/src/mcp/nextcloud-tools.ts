import {
  linkNextcloudContactsBodySchema,
  listNextcloudToolSchema,
  nextcloudFoldersQuerySchema,
  type NextcloudListKind,
  setNextcloudCalendarsBodySchema,
  startNextcloudLoginBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { NextcloudService } from '../services/nextcloud.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { CONTACT_LINK_NOT_FOUND } from '../services/nextcloud-contacts.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'

export type NextcloudToolService = Omit<NextcloudService, 'isConnected' | 'syncNow'>

/** Runs `run`, with a refusal by Nextcloud, or of what was asked of it, as a tool error. */
export const answerFromNextcloud = async <Service>(
  nextcloud: Service | undefined,
  run: (service: Service) => Promise<unknown>,
) => {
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

const lists: Record<
  NextcloudListKind,
  (service: NextcloudToolService, user: string, path?: string) => Promise<unknown>
> = {
  calendars: (service, user) => service.listCalendars(user),
  contacts: (service, user) => service.listContacts(user),
  folders: (service, user, path) =>
    service.listFolders(user, nextcloudFoldersQuerySchema.parse({ path }).path),
}

export const registerNextcloudTools = (server: McpServer, user: string, nextcloud?: NextcloudToolService) => {
  const answer = (run: (service: NextcloudToolService) => Promise<unknown>) =>
    answerFromNextcloud(nextcloud, run)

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
    'list_nextcloud',
    `List what is on the connected Nextcloud account now: its calendars, contacts or folders. The same as GET /nextcloud/calendars, /nextcloud/contacts and /nextcloud/files/folders.
- calendars: each with whether it is synced, and for a synced one the calendar name its events carry, when it was last read and why it failed. A synced one that is no longer on Nextcloud has \`missing\`.
- contacts: those in every address book, each with its birthday and other dates, the \`person\` it is linked to, or else the \`suggested_person\` of the same name. An address book that could not be read has an \`error\`.
- folders: those directly in the folder \`path\`, by name, to find the one to import activity files from; without \`path\`, those at the top of the files.`,
    { ...listNextcloudToolSchema.shape },
    async ({ kind, path }) => {
      const untaken = untakenParameters(`kind "${kind}"`, { path }, kind === 'folders' ? ['path'] : [])
      return untaken ? errorResponse(untaken) : answer((service) => lists[kind](service, user, path))
    },
  )

  server.tool(
    'set_nextcloud_calendars',
    'Choose which Nextcloud calendars are synced, by `href` from list_nextcloud (kind calendars). The list is the whole selection: a calendar left out is no longer synced, and its events stay. Call sync_source (provider nextcloud) afterwards to read them now. The same as PUT /nextcloud/calendars.',
    { ...setNextcloudCalendarsBodySchema.shape },
    ({ hrefs }) => answer((service) => service.setCalendars(user, hrefs)),
  )

  server.tool(
    'link_nextcloud_contacts',
    "Link Nextcloud contacts, by `addressbook_href` and `uid` from list_nextcloud (kind contacts), each to the person `person_id` or, without one, to a new person with the contact's name. The birthday and dates of the contact are added to the person right away, and later syncs carry changes from Nextcloud; a date the person already has, or that is changed in Aurboda afterwards, is left alone, and nothing is ever written to Nextcloud. `notify_days_before` sets a reminder on what this adds. A contact that cannot be linked is in `failed` with the reason. The same as POST /nextcloud/contacts/links.",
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
}
