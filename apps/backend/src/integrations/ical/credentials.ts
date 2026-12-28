import type { CalendarConfig, CalendarConfigInput } from '@aurboda/api-spec'

import { createHash } from 'node:crypto'

import type { CalendarConfig as StoredCalendar } from '../../db/types.ts'

export interface CalendarCredentials {
  username: string
  password: string
}

const percentDecoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const MAX_USERNAME_LENGTH = 255

/**
 * Takes the `user:pass@` part out of a URL; one without it, or that does not parse, comes back as it is.
 * A user name the settings refuse (a colon, which Basic Auth cannot carry, or too long) is no sign-in:
 * the settings page sends every listed calendar back, and one it cannot send would block every save.
 */
export const splitUserinfo = (raw: string): { url: string; username?: string; password?: string } => {
  const url = URL.parse(raw)
  if (!url || (url.username === '' && url.password === '')) return { url: raw }
  const username = percentDecoded(url.username)
  const password = percentDecoded(url.password)
  url.username = ''
  url.password = ''
  const usable = username !== '' && !username.includes(':') && username.length <= MAX_USERNAME_LENGTH
  return {
    url: url.toString(),
    ...(usable && { username }),
    ...(usable && password && { password }),
  }
}

/**
 * The one reading of a stored calendar's sign-in. Calendars saved before the sign-in had fields of its
 * own may carry it in the URL. A password in the URL belongs to the user name there, and to no other.
 */
export const storedCalendarSignIn = (stored: StoredCalendar): StoredCalendar => {
  const { url, ...userinfo } = splitUserinfo(stored.url)
  const username = stored.username ?? userinfo.username
  const password = stored.password ?? (username === userinfo.username ? userinfo.password : undefined)
  return { name: stored.name, url, ...(username && { username }), ...(username && password && { password }) }
}

/** Names a stored calendar without revealing its address; `url` is the one without userinfo. */
export const calendarRef = (url: string): string =>
  createHash('sha256').update(url).digest('hex').slice(0, 16)

export const toCalendarResponse = (stored: StoredCalendar): CalendarConfig => {
  const { name, password, url, username } = storedCalendarSignIn(stored)
  return {
    name,
    ref: calendarRef(url),
    host: URL.parse(url)?.host ?? '',
    ...(username && { username }),
    password_set: !!password,
  }
}

const withKeptPassword = (calendar: StoredCalendar, before: StoredCalendar[]): StoredCalendar => {
  if (!calendar.username || calendar.password) return calendar
  const kept = before.find(
    (other) => other.url === calendar.url && other.username === calendar.username && other.password,
  )
  return kept ? { ...calendar, password: kept.password } : calendar
}

type StoredUrl = { url: string } | { refusal: string }

/**
 * With a `ref` only that calendar will do. Without one, two calendars stored before names had to be unique
 * may share a name, and guessing could keep the wrong address.
 */
const storedUrlOf = (name: string, ref: string | undefined, before: StoredCalendar[]): StoredUrl => {
  const urls = new Set(before.filter((stored) => stored.name.trim() === name).map(({ url }) => url))
  if (ref !== undefined) {
    const url = [...urls].find((candidate) => calendarRef(candidate) === ref)
    return url === undefined
      ? { refusal: `The calendar ${name} is not saved as it was listed, so reload the list or send its URL` }
      : { url }
  }
  const [url] = urls
  if (url === undefined) return { refusal: `The calendar ${name} is not saved yet, so it needs its URL` }
  if (urls.size > 1) {
    return { refusal: `More than one saved calendar is named ${name}, so send the URL of the one to keep` }
  }
  return { url }
}

/**
 * The calendars to store for a new list, or why it is refused. The URL is write-only, so a calendar that
 * brings none keeps the one stored under its name and `ref`, or its name alone. A calendar that brings no
 * password keeps the stored one only for the same URL and user name: the password is write-only too, so
 * this keeps a hijacked session from pointing it at a host it controls.
 */
export const calendarsToStore = (
  incoming: CalendarConfigInput[],
  storedBefore: StoredCalendar[],
): { calendars: StoredCalendar[] } | { refusal: string } => {
  const before = storedBefore.map(storedCalendarSignIn)
  const calendars: StoredCalendar[] = []
  for (const { name: rawName, password, ref, url: givenUrl, username } of incoming) {
    const name = rawName.trim()
    const address = givenUrl === undefined ? storedUrlOf(name, ref, before) : { url: givenUrl.trim() }
    if ('refusal' in address) return address
    const calendar = storedCalendarSignIn({
      name,
      password: password === null ? '' : password || undefined,
      url: address.url,
      username: username === null ? '' : username?.trim(),
    })
    calendars.push(password === null ? calendar : withKeptPassword(calendar, before))
  }
  return { calendars }
}

export const basicAuthorization = ({ password, username }: CalendarCredentials): string =>
  `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
