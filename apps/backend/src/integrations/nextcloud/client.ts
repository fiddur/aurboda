/**
 * Nextcloud client. The app password goes in the Authorization header and the login token in the poll
 * body, and nowhere else: error messages are built from the status or error code only, because an axios
 * error carries the request (headers, body and URL) and these messages end up in the sync status, the
 * audit log and API answers.
 */

import type { AxiosRequestConfig } from 'axios'

import axios from 'axios'
import { z } from 'zod'

import type { NextcloudConnection } from '../../db/nextcloud.ts'

import { assertPublicUrl, publicOnlyAgents, SafeFetchError } from '../../services/safe-fetch.ts'
import {
  ADDRESSBOOK_CARDS_REPORT,
  ADDRESSBOOK_HOME_PROPFIND,
  type ListedAddressBook,
  parseAddressBookCards,
  parseAddressBookHome,
} from '../carddav/addressbook.ts'
import { type Contact, contactOf, parseVCards } from '../carddav/vcard.ts'
import {
  asFolderPath,
  FOLDER_PROPFIND,
  type FolderListing,
  folderUrl,
  parseFolderListing,
} from '../dav/files.ts'
import { basicAuthorization } from '../ical/credentials.ts'
import { type ListedCalendar, parseCalendarHome } from './calendar-home.ts'
import { NextcloudApiError, NextcloudInputError, oversizedAnswer } from './errors.ts'

export type NextcloudHttp = (config: AxiosRequestConfig) => Promise<{ data: unknown; status: number }>

export interface NextcloudClientDeps {
  /** Read on every request: the `CALENDAR_ALLOW_PRIVATE_ADDRESSES` flag. */
  allowPrivate: () => boolean
  http?: NextcloudHttp
  assertPublic?: (url: string) => Promise<void>
}

export interface StartedLogin {
  login_url: string
  poll_endpoint: string
  poll_token: string
}

export interface LoginCredentials {
  login_name: string
  app_password: string
}

const REQUEST_TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024

/** A server that ignores which properties were asked for sends the photos too. */
const MAX_CONTACTS_BYTES = 20 * 1024 * 1024

const MAX_FOLDER_LISTING_BYTES = 20 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/** Nextcloud names the app password after it. */
const USER_AGENT = 'Aurboda'

const NOT_NEXTCLOUD = 'That address does not answer like a Nextcloud server'

/** The base of the server a user entered, which may be a page of it such as its login page. */
export const normalizeServerUrl = (raw: string): string => {
  const trimmed = raw.trim()
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  if (!url) throw new NextcloudInputError('The Nextcloud address is not a valid address')
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NextcloudInputError('The Nextcloud address must use http or https')
  }
  const path = url.pathname.replace(/\/(?:index\.php|login)(?:\/.*)?$/, '').replace(/\/+$/, '')
  return `${url.origin}${path}`
}

const statusMessage = (status: number): string => {
  if (status === 401) return 'Nextcloud refused the sign-in (401): sign in again'
  if (status === 404) return 'Nextcloud answered 404: check the address'
  if (status >= 300 && status < 400) return `Nextcloud answered ${status} (a redirect): check the address`
  return `Nextcloud answered ${status}`
}

const statusError = (status: number): NextcloudApiError =>
  new NextcloudApiError(statusMessage(status), status)

const fileStatusError = (status: number): NextcloudApiError => {
  if (status === 401) return statusError(status)
  const message =
    status === 404 ? 'The file is no longer at Nextcloud (404)' : `Nextcloud answered ${status} for the file`
  return new NextcloudApiError(message, status)
}

const errorCode = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

/** Axios gives the answer up at `maxContentLength` with an error that only its message tells from others. */
const isPastMaxContentLength = (error: unknown): boolean =>
  errorCode(error) === 'ERR_BAD_RESPONSE' &&
  error instanceof Error &&
  error.message.startsWith('maxContentLength')

const toNextcloudError = (error: unknown): Error => {
  if (error instanceof NextcloudApiError || error instanceof NextcloudInputError) return error
  const code = errorCode(error)
  if (code === 'private_address') {
    return new NextcloudApiError(
      'The Nextcloud address is private (local network or loopback); the server admin can allow it with CALENDAR_ALLOW_PRIVATE_ADDRESSES=true',
    )
  }
  if (isPastMaxContentLength(error)) return oversizedAnswer()
  if (error instanceof SafeFetchError) return new NextcloudApiError('Could not resolve the Nextcloud host')
  return new NextcloudApiError(`Could not reach Nextcloud (${code ?? 'no response'})`)
}

const parsedJson = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

const loginStartSchema = z.object({
  login: z.string().min(1),
  poll: z.object({ endpoint: z.string().min(1), token: z.string().min(1) }),
})

const loginResultSchema = z.object({ appPassword: z.string().min(1), loginName: z.string().min(1) })

const cloudUserSchema = z.object({ ocs: z.object({ data: z.object({ id: z.string().min(1) }) }) })

const isSameOrigin = (url: string, base: string): boolean =>
  URL.parse(url)?.origin === URL.parse(base)?.origin

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:x1="http://apple.com/ns/ical/" xmlns:nc="http://nextcloud.com/ns">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <cs:getctag/>
    <cal:supported-calendar-component-set/>
    <x1:calendar-color/>
    <nc:deleted-at/>
  </d:prop>
</d:propfind>`

const authorizationOf = ({ app_password, login_name }: LoginCredentials): string =>
  basicAuthorization({ password: app_password, username: login_name })

export const calendarHomeUrl = ({
  server_url,
  user_id,
}: Pick<NextcloudConnection, 'server_url' | 'user_id'>): string =>
  `${server_url}/remote.php/dav/calendars/${encodeURIComponent(user_id)}/`

export const addressbookHomeUrl = ({
  server_url,
  user_id,
}: Pick<NextcloudConnection, 'server_url' | 'user_id'>): string =>
  `${server_url}/remote.php/dav/addressbooks/users/${encodeURIComponent(user_id)}/`

export const filesHomeUrl = ({
  server_url,
  user_id,
}: Pick<NextcloudConnection, 'server_url' | 'user_id'>): string =>
  `${server_url}/remote.php/dav/files/${encodeURIComponent(user_id)}`

export const calendarExportUrl = (serverUrl: string, href: string): string =>
  `${new URL(serverUrl).origin}${href}?export`

export const createNextcloudClient = (deps: NextcloudClientDeps) => {
  const http: NextcloudHttp = deps.http ?? ((config) => axios.request(config))
  const assertPublic = deps.assertPublic ?? assertPublicUrl

  /**
   * Outside `allowPrivate` the agents pin every connection to an address the guard accepted. Such a
   * request bypasses an egress proxy from `HTTPS_PROXY`: through one, the agent's lookup would resolve
   * the proxy's name, not Nextcloud's.
   */
  const reachability = async (url: string): Promise<AxiosRequestConfig> => {
    if (deps.allowPrivate()) return {}
    if (new URL(url).protocol !== 'https:') {
      throw new NextcloudInputError('The Nextcloud address must use https')
    }
    await assertPublic(url)
    return { ...publicOnlyAgents, proxy: false }
  }

  const send = async (
    url: string,
    { headers, ...config }: AxiosRequestConfig,
  ): Promise<{ data: unknown; status: number }> => {
    try {
      return await http({
        ...(await reachability(url)),
        maxBodyLength: MAX_RESPONSE_BYTES,
        timeout: REQUEST_TIMEOUT_MS,
        ...config,
        headers: { 'User-Agent': USER_AGENT, ...headers },
        maxRedirects: 0,
        transformResponse: (raw: unknown) => raw,
        url,
        validateStatus: () => true,
      })
    } catch (error) {
      throw toNextcloudError(error)
    }
  }

  const request = async (
    url: string,
    config: Pick<AxiosRequestConfig, 'data' | 'headers' | 'method'>,
    maxResponseBytes = MAX_RESPONSE_BYTES,
  ): Promise<{ body: string; status: number }> => {
    const { data, status } = await send(url, {
      ...config,
      maxContentLength: maxResponseBytes,
      responseType: 'text',
    })
    return { body: typeof data === 'string' ? data : '', status }
  }

  const ocs = (url: string, method: 'DELETE' | 'GET', credentials: LoginCredentials) =>
    request(url, {
      headers: {
        Accept: 'application/json',
        Authorization: authorizationOf(credentials),
        'OCS-APIRequest': 'true',
      },
      method,
    })

  /** A WebDAV request one level deep; anything but a multistatus is an error. */
  const dav = async (
    connection: NextcloudConnection,
    url: string,
    method: 'PROPFIND' | 'REPORT',
    data: string,
    maxResponseBytes?: number,
  ): Promise<string> => {
    const headers = {
      Authorization: authorizationOf(connection),
      'Content-Type': 'application/xml; charset=utf-8',
      Depth: '1',
    }
    const { body, status } = await request(url, { data, headers, method }, maxResponseBytes)
    if (status !== 207) throw statusError(status)
    return body
  }

  return {
    startLogin: async (serverUrl: string): Promise<StartedLogin> => {
      const { body, status } = await request(`${serverUrl}/index.php/login/v2`, {
        headers: { Accept: 'application/json' },
        method: 'POST',
      })
      if (status !== 200) throw statusError(status)
      const answer = loginStartSchema.safeParse(parsedJson(body))
      if (!answer.success) throw new NextcloudApiError(NOT_NEXTCLOUD)
      const { login, poll } = answer.data
      if (!isSameOrigin(login, serverUrl) || !isSameOrigin(poll.endpoint, serverUrl)) {
        throw new NextcloudApiError('Nextcloud answered with a sign-in address on another host')
      }
      return { login_url: login, poll_endpoint: poll.endpoint, poll_token: poll.token }
    },

    /**
     * Null while the user has not finished. Nextcloud hands the credentials out once only. The address it
     * names beside them is left out: a self-hosted server often has a wrong one configured, and following
     * it would send the app password to an address the user did not enter.
     */
    pollLogin: async ({
      poll_endpoint,
      poll_token,
    }: Pick<StartedLogin, 'poll_endpoint' | 'poll_token'>): Promise<LoginCredentials | null> => {
      const { body, status } = await request(poll_endpoint, {
        data: new URLSearchParams({ token: poll_token }).toString(),
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        method: 'POST',
      })
      if (status === 404) return null
      if (status !== 200) throw statusError(status)
      const answer = loginResultSchema.safeParse(parsedJson(body))
      if (!answer.success) throw new NextcloudApiError(NOT_NEXTCLOUD)
      return { app_password: answer.data.appPassword, login_name: answer.data.loginName }
    },

    /** The user id the DAV paths carry; the login name when Nextcloud does not tell. */
    getUserId: async (serverUrl: string, credentials: LoginCredentials): Promise<string> => {
      try {
        const { body } = await ocs(`${serverUrl}/ocs/v2.php/cloud/user?format=json`, 'GET', credentials)
        return cloudUserSchema.parse(parsedJson(body)).ocs.data.id
      } catch {
        return credentials.login_name
      }
    },

    /** Whether the app password no longer works at Nextcloud: withdrawn now, or refused already. */
    revokeAppPassword: async (connection: NextcloudConnection): Promise<boolean> => {
      try {
        const url = `${connection.server_url}/ocs/v2.php/core/apppassword`
        const { status } = await ocs(url, 'DELETE', connection)
        return status === 200 || status === 401
      } catch {
        return false
      }
    },

    listCalendars: async (connection: NextcloudConnection): Promise<ListedCalendar[]> => {
      const url = calendarHomeUrl(connection)
      const body = await dav(connection, url, 'PROPFIND', PROPFIND_BODY)
      return parseCalendarHome(body, new URL(url).pathname)
    },

    listAddressBooks: async (connection: NextcloudConnection): Promise<ListedAddressBook[]> => {
      const url = addressbookHomeUrl(connection)
      const body = await dav(connection, url, 'PROPFIND', ADDRESSBOOK_HOME_PROPFIND)
      const books = parseAddressBookHome(body, new URL(url).pathname)
      if (!books) throw new NextcloudApiError('Nextcloud did not answer with a list of address books')
      return books
    },

    /** The contacts of an address book, by its `href` from `listAddressBooks`. */
    listContacts: async (connection: NextcloudConnection, href: string): Promise<Contact[]> => {
      const url = `${new URL(connection.server_url).origin}${href}`
      const body = await dav(connection, url, 'REPORT', ADDRESSBOOK_CARDS_REPORT, MAX_CONTACTS_BYTES)
      const cards = parseAddressBookCards(body, href)
      if (!cards) throw new NextcloudApiError('Nextcloud did not answer with a list of contacts')
      return cards.flatMap(parseVCards).flatMap((card) => contactOf(card) ?? [])
    },

    /** What is directly in a folder of the user's files. One that is a file fails with the status 207. */
    listFolder: async (connection: NextcloudConnection, path: string): Promise<FolderListing> => {
      const home = filesHomeUrl(connection)
      const url = folderUrl(home, asFolderPath(path))
      const body = await dav(connection, url, 'PROPFIND', FOLDER_PROPFIND, MAX_FOLDER_LISTING_BYTES)
      const listing = parseFolderListing(body, new URL(home).pathname, path)
      if (!listing) throw new NextcloudApiError('Nextcloud did not answer with a folder listing', 207)
      return listing
    },

    /**
     * The size is checked after the status, and the answer cut off no earlier than any other: the body of an
     * error can be longer than a small file, and must not pass for a file that outgrew its listed size.
     */
    downloadFile: async (
      connection: NextcloudConnection,
      path: string,
      maxBytes: number,
    ): Promise<Uint8Array> => {
      const { data, status } = await send(folderUrl(filesHomeUrl(connection), path), {
        headers: { Authorization: authorizationOf(connection) },
        maxContentLength: Math.max(maxBytes, MAX_RESPONSE_BYTES),
        method: 'GET',
        responseType: 'arraybuffer',
        timeout: DOWNLOAD_TIMEOUT_MS,
      })
      if (status !== 200) throw fileStatusError(status)
      if (!(data instanceof Uint8Array)) throw new NextcloudApiError('Nextcloud did not answer with a file')
      if (data.byteLength > maxBytes) throw oversizedAnswer()
      return data
    },
  }
}

export type NextcloudClient = ReturnType<typeof createNextcloudClient>
