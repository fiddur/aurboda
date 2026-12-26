import type {
  NextcloudCalendar,
  NextcloudCalendarsResponse,
  NextcloudConnectionResponse,
  NextcloudDisconnectResponse,
  NextcloudLoginPollResponse,
  NextcloudLoginResponse,
  NextcloudLoginStatus,
} from '@aurboda/api-spec'

import { addMinutes } from 'date-fns'

import type {
  ChosenNextcloudCalendar,
  NextcloudCalendarRow,
  NextcloudConnection,
  NextcloudLogin,
  SyncState,
} from '../db/index.ts'
import type { ListedCalendar } from '../integrations/nextcloud/calendar-home.ts'
import type { NextcloudClient } from '../integrations/nextcloud/client.ts'
import type { NextcloudFilesService } from './nextcloud-files.ts'

import { normalizeServerUrl } from '../integrations/nextcloud/client.ts'
import { NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { NEXTCLOUD_FILES_DATA_TYPE } from '../integrations/nextcloud/files-sync.ts'
import { NEXTCLOUD_CALENDARS_DATA_TYPE, NEXTCLOUD_PROVIDER } from '../integrations/nextcloud/sync.ts'
import { createBackgroundSync } from './background-sync.ts'
import { NEXTCLOUD_CONTACTS_DATA_TYPE, type NextcloudContactsService } from './nextcloud-contacts.ts'

/** How long Nextcloud keeps the token of a Login Flow v2. */
const LOGIN_VALID_MINUTES = 20
const MAX_NAME_LENGTH = 200

export interface NextcloudServiceDeps {
  client: Omit<NextcloudClient, 'downloadFile' | 'listAddressBooks' | 'listContacts' | 'listFolder'>
  contacts: Pick<
    NextcloudContactsService,
    'clearContacts' | 'linkContacts' | 'listContacts' | 'unlinkContact'
  >
  files: Pick<NextcloudFilesService, 'clearFiles' | 'getFolder' | 'listFolders' | 'setFolder'>
  runPass: (user: string) => Promise<unknown>
  getConnection: (user: string) => Promise<NextcloudConnection | null>
  setConnection: (user: string, connection: NextcloudConnection) => Promise<void>
  deleteConnection: (user: string) => Promise<void>
  getLogin: (user: string) => Promise<NextcloudLogin | null>
  setLogin: (user: string, login: NextcloudLogin) => Promise<void>
  deleteLogin: (user: string) => Promise<void>
  getCalendars: (user: string) => Promise<NextcloudCalendarRow[]>
  setCalendars: (user: string, calendars: ChosenNextcloudCalendar[]) => Promise<void>
  /** The names of the ICS calendars in the settings, which a Nextcloud calendar may not share. */
  getIcsCalendarNames: (user: string) => Promise<string[]>
  clearAuthFailures: (user: string) => Promise<void>
  resetSyncState: (user: string) => Promise<void>
  /** The sync states as the status routes show them, a stale `syncing` already read as idle. */
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
  now: () => Date
}

const loginExpiry = ({ started_at }: Pick<NextcloudLogin, 'started_at'>): Date =>
  addMinutes(started_at, LOGIN_VALID_MINUTES)

const connectionFields = (connection: NextcloudConnection | null) => ({
  connected: connection !== null,
  ...(connection && { login_name: connection.login_name, server_url: connection.server_url }),
})

const freeName = (displayName: string, taken: ReadonlySet<string>): string => {
  const base = displayName.trim().slice(0, MAX_NAME_LENGTH).trim() || 'Nextcloud calendar'
  if (!taken.has(base)) return base
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? ' (Nextcloud)' : ` (Nextcloud ${number})`
    const name = `${base.slice(0, MAX_NAME_LENGTH - suffix.length)}${suffix}`
    if (!taken.has(name)) return name
  }
}

/**
 * The selection to store. Events are told apart by calendar name only, so a calendar that stays chosen
 * keeps its name, and a new one gets a name no other calendar has.
 */
export const chooseCalendars = (
  selected: ListedCalendar[],
  before: Pick<NextcloudCalendarRow, 'href' | 'name'>[],
  icsNames: string[],
): ChosenNextcloudCalendar[] => {
  const names = new Map(before.map(({ href, name }) => [href, name]))
  const taken = new Set([...icsNames, ...selected.flatMap(({ href }) => names.get(href) ?? [])])
  return selected.map(({ color, display_name, href }) => {
    const name = names.get(href) ?? freeName(display_name, taken)
    taken.add(name)
    return { color, display_name, href, name }
  })
}

const chosenFields = ({ error, last_synced_at, name }: NextcloudCalendarRow) => ({
  name,
  selected: true,
  ...(last_synced_at && { last_synced_at: last_synced_at.toISOString() }),
  ...(error && { error }),
})

export const mergeCalendars = (
  listed: ListedCalendar[],
  chosen: NextcloudCalendarRow[],
): NextcloudCalendar[] => {
  const chosenByHref = new Map(chosen.map((row) => [row.href, row]))
  const listedHrefs = new Set(listed.map(({ href }) => href))
  return [
    ...listed.map(({ color, display_name, href }) => {
      const row = chosenByHref.get(href)
      return {
        display_name,
        href,
        ...(color && { color }),
        ...(row ? chosenFields(row) : { selected: false }),
      }
    }),
    ...chosen
      .filter(({ href }) => !listedHrefs.has(href))
      .map((row) => ({
        display_name: row.display_name ?? row.name,
        href: row.href,
        ...(row.color && { color: row.color }),
        ...chosenFields(row),
        missing: true,
      })),
  ]
}

/**
 * Runs the parts of a pass one after the other, each whatever became of those before it. The parts record
 * their own failures; one that throws all the same fails the pass once every part has run.
 */
export const runParts = async (parts: readonly (() => Promise<unknown>)[]): Promise<void> => {
  const errors: unknown[] = []
  for (const part of parts) {
    try {
      await part()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) throw errors[0]
}

export const createNextcloudService = (deps: NextcloudServiceDeps) => {
  const isConnected = async (user: string): Promise<boolean> => (await deps.getConnection(user)) !== null

  const sync = createBackgroundSync({
    dataTypes: [NEXTCLOUD_CALENDARS_DATA_TYPE, NEXTCLOUD_CONTACTS_DATA_TYPE, NEXTCLOUD_FILES_DATA_TYPE],
    getVisibleSyncStates: deps.getVisibleSyncStates,
    isConnected,
    provider: NEXTCLOUD_PROVIDER,
    runPass: deps.runPass,
  })

  const connectionOf = async (user: string): Promise<NextcloudConnection> => {
    const connection = await deps.getConnection(user)
    if (!connection) throw new NextcloudInputError('Nextcloud is not connected')
    return connection
  }

  const storeConnection = async (user: string, connection: NextcloudConnection): Promise<void> => {
    const before = await deps.getConnection(user)
    if (before && before.app_password !== connection.app_password) {
      await deps.client.revokeAppPassword(before)
    }
    const isSameAccount =
      before?.server_url === connection.server_url && before.user_id === connection.user_id
    if (!isSameAccount) {
      await deps.setCalendars(user, [])
      await deps.contacts.clearContacts(user)
      await deps.files.clearFiles(user)
    }
    await deps.setConnection(user, connection)
    await deps.deleteLogin(user)
    await deps.clearAuthFailures(user)
  }

  const pollStatus = async (user: string): Promise<NextcloudLoginStatus> => {
    const login = await deps.getLogin(user)
    if (!login) return 'not_started'
    if (loginExpiry(login) <= deps.now()) {
      await deps.deleteLogin(user)
      return 'expired'
    }
    const credentials = await deps.client.pollLogin(login)
    if (!credentials) return 'pending'
    const user_id = await deps.client.getUserId(login.server_url, credentials)
    await storeConnection(user, { ...credentials, server_url: login.server_url, user_id })
    return 'connected'
  }

  return {
    getFilesFolder: deps.files.getFolder,
    isConnected,
    linkContacts: deps.contacts.linkContacts,
    listContacts: deps.contacts.listContacts,
    listFolders: deps.files.listFolders,
    setFilesFolder: deps.files.setFolder,
    startSync: sync.startSync,
    syncNow: sync.syncNow,
    unlinkContact: deps.contacts.unlinkContact,

    async getConnection(user: string): Promise<NextcloudConnectionResponse> {
      const [connection, login] = await Promise.all([deps.getConnection(user), deps.getLogin(user)])
      const expires = login && loginExpiry(login)
      return {
        ...connectionFields(connection),
        ...(expires &&
          expires > deps.now() && {
            pending_login: { expires_at: expires.toISOString(), login_url: login.login_url },
          }),
        success: true,
      }
    },

    async startLogin(user: string, address: string): Promise<NextcloudLoginResponse> {
      const server_url = normalizeServerUrl(address)
      const started = await deps.client.startLogin(server_url)
      const login = { ...started, server_url, started_at: deps.now() }
      await deps.setLogin(user, login)
      return { expires_at: loginExpiry(login).toISOString(), login_url: login.login_url, success: true }
    },

    async pollLogin(user: string): Promise<NextcloudLoginPollResponse> {
      const status = await pollStatus(user)
      // A pass right away replaces what the sync state says of the sign-in that was refused.
      if (status === 'connected') await sync.startSync(user)
      return { ...connectionFields(await deps.getConnection(user)), status, success: true }
    },

    async disconnect(user: string): Promise<NextcloudDisconnectResponse> {
      const connection = await deps.getConnection(user)
      const revoked = connection ? await deps.client.revokeAppPassword(connection) : false
      await deps.deleteConnection(user)
      await deps.deleteLogin(user)
      await deps.setCalendars(user, [])
      await deps.contacts.clearContacts(user)
      await deps.files.clearFiles(user)
      await deps.resetSyncState(user)
      return { revoked, success: true }
    },

    async listCalendars(user: string): Promise<NextcloudCalendarsResponse> {
      const listed = await deps.client.listCalendars(await connectionOf(user))
      return { data: mergeCalendars(listed, await deps.getCalendars(user)), success: true }
    },

    async setCalendars(user: string, hrefs: string[]): Promise<NextcloudCalendarsResponse> {
      const listed = await deps.client.listCalendars(await connectionOf(user))
      const listedHrefs = new Set(listed.map(({ href }) => href))
      const unknown = hrefs.find((href) => !listedHrefs.has(href))
      if (unknown !== undefined) {
        throw new NextcloudInputError(`Not one of your Nextcloud calendars: ${unknown}`)
      }
      const wanted = new Set(hrefs)
      const selected = listed.filter(({ href }) => wanted.has(href))
      const [before, icsNames] = await Promise.all([deps.getCalendars(user), deps.getIcsCalendarNames(user)])
      await deps.setCalendars(user, chooseCalendars(selected, before, icsNames))
      return { data: mergeCalendars(listed, await deps.getCalendars(user)), success: true }
    },
  }
}

export type NextcloudService = ReturnType<typeof createNextcloudService>
