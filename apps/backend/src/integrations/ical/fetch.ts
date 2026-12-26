/**
 * Unless private addresses are allowed, every redirect hop is checked like the
 * first URL and the connection is pinned to the address that was checked.
 */

import type { AxiosRequestConfig } from 'axios'

import axios, { isAxiosError } from 'axios'

import { assertPublicUrl, publicOnlyAgents, SafeFetchError } from '../../services/safe-fetch.ts'
import { basicAuthorization, type CalendarCredentials, splitUserinfo } from './credentials.ts'

export type IcsHttp = (
  url: string,
  config: AxiosRequestConfig,
) => Promise<{ data: unknown; headers: Record<string, unknown>; status: number }>

export interface FetchIcsDeps {
  allowPrivate: boolean
  http?: IcsHttp
  assertPublic?: (url: string) => Promise<void>
}

const REQUEST_TIMEOUT_MS = 20_000
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024
const MAX_REDIRECTS = 5

export const PRIVATE_CALENDAR_ADDRESS_MESSAGE =
  'The calendar address is private (local network or loopback); the server admin can allow it with CALENDAR_ALLOW_PRIVATE_ADDRESSES=true'

export const INSECURE_CREDENTIALS_MESSAGE = 'The calendar has a sign-in, which is only sent over https'

/** `webcal:` only says "open this in a calendar app": the feed is served over HTTP, and https is the safe reading. */
export const webcalAsHttps = (raw: string): string => raw.trim().replace(/^webcals?:/i, 'https:')

const httpUrl = (raw: string): URL => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('The calendar URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The calendar URL must use http or https')
  }
  return url
}

/** A failed fetch; `status` is the HTTP status when the server answered, so a refusal (401/403) can be told apart. */
export class IcsFetchError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'IcsFetchError'
    this.status = status
  }
}

const SIGNED_IN_REFUSAL_HINT = 'Check its user name and password; Nextcloud wants an app password.'
const REFUSAL_HINT = 'It wants a user name and password, or its address is no longer valid.'

const isRefusal = (status: number | undefined): boolean => status === 401 || status === 403

/** The calendar's server answered that it will not serve this request (401 or 403). */
export const isCalendarRefusal = (error: unknown): boolean =>
  error instanceof IcsFetchError && isRefusal(error.status)

/**
 * Messages come from the status or the error code only: an ICS URL usually
 * carries the calendar's secret token, an axios error carries the URL and the
 * `Authorization` header, and these messages are stored as the calendar's sync error.
 */
const toFetchError = (error: unknown, signedIn: boolean): Error => {
  if (error instanceof SafeFetchError) {
    if (error.code === 'private_address') return new Error(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
    if (error.code === 'dns') return new Error('Could not resolve the calendar host')
    return new Error('The calendar URL is not a valid http(s) URL')
  }
  if (isAxiosError(error)) {
    if (error.code === 'private_address') return new Error(PRIVATE_CALENDAR_ADDRESS_MESSAGE)
    const response = error.response
    if (response) {
      const status = `${response.status} ${response.statusText}`.trim()
      const message = isRefusal(response.status)
        ? `The calendar refused the request (${status}). ${signedIn ? SIGNED_IN_REFUSAL_HINT : REFUSAL_HINT}`
        : `Failed to fetch ICS: ${status}`
      return new IcsFetchError(message, response.status)
    }
    return new Error(`Failed to fetch ICS (${error.code ?? 'no response'})`)
  }
  return error instanceof Error ? error : new Error('Failed to fetch ICS')
}

const redirectTarget = (response: { headers: Record<string, unknown>; status: number }, from: URL) => {
  if (response.status < 300 || response.status >= 400) return null
  const location = response.headers.location
  if (typeof location !== 'string' || location === '') {
    throw new Error(`Failed to fetch ICS: ${response.status} without a Location`)
  }
  const target = URL.parse(location, from)
  if (!target) throw new Error(`Failed to fetch ICS: ${response.status} with an invalid Location`)
  return target.toString()
}

export const createFetchIcs = (deps: FetchIcsDeps) => {
  const request: IcsHttp = deps.http ?? ((url, config) => axios.get(url, config))
  const assertPublic = deps.assertPublic ?? assertPublicUrl

  const fetchHop = async (
    raw: string,
    signIn: { authorization: string; origin: string } | undefined,
  ): Promise<{ body: string } | { redirect: string }> => {
    const url = httpUrl(splitUserinfo(raw).url)
    if (!deps.allowPrivate) await assertPublic(url.toString())
    const response = await request(url.toString(), {
      ...(deps.allowPrivate ? {} : { ...publicOnlyAgents, proxy: false }),
      headers: {
        Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.5',
        ...(signIn?.origin === url.origin && { Authorization: signIn.authorization }),
      },
      maxBodyLength: MAX_RESPONSE_BYTES,
      maxContentLength: MAX_RESPONSE_BYTES,
      maxRedirects: 0,
      responseType: 'text',
      timeout: REQUEST_TIMEOUT_MS,
      transformResponse: (data: unknown) => data,
      validateStatus: (status) => status >= 200 && status < 400,
    })
    const redirect = redirectTarget(response, url)
    if (redirect) return { redirect }
    return { body: typeof response.data === 'string' ? response.data : String(response.data ?? '') }
  }

  const signInFor = (first: URL, credentials: CalendarCredentials | undefined) => {
    if (!credentials) return undefined
    if (first.protocol !== 'https:' && !deps.allowPrivate) throw new Error(INSECURE_CREDENTIALS_MESSAGE)
    return { authorization: basicAuthorization(credentials), origin: first.origin }
  }

  /**
   * The credentials go only to the origin they were given for, so never to another host, port or scheme a
   * redirect leads to. Without the argument, a user name and password in the URL are the credentials.
   */
  return async (rawUrl: string, given?: CalendarCredentials): Promise<string> => {
    const { url, username, password = '' } = splitUserinfo(webcalAsHttps(rawUrl))
    const credentials = given ?? (username ? { password, username } : undefined)
    try {
      const signIn = signInFor(httpUrl(url), credentials)
      let next = url
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const result = await fetchHop(next, signIn)
        if ('body' in result) return result.body
        next = result.redirect
      }
      throw new Error(`Failed to fetch ICS: more than ${MAX_REDIRECTS} redirects`)
    } catch (error) {
      throw toFetchError(error, credentials !== undefined)
    }
  }
}

export const calendarAllowsPrivateAddresses = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.CALENDAR_ALLOW_PRIVATE_ADDRESSES === 'true'
