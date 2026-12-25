import type { CalendarConfig, CalendarConfigInput } from '@aurboda/api-spec'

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

export const toCalendarResponse = (stored: StoredCalendar): CalendarConfig => {
  const { password, ...calendar } = storedCalendarSignIn(stored)
  return { ...calendar, password_set: !!password }
}

/**
 * The calendars to store for a new list. A calendar that brings no password keeps the stored one only
 * for the same URL and user name: the password is write-only, so this keeps a hijacked session from
 * pointing it at a host it controls.
 */
export const calendarsToStore = (
  incoming: CalendarConfigInput[],
  storedBefore: StoredCalendar[],
): StoredCalendar[] => {
  const before = storedBefore.map(storedCalendarSignIn)
  return incoming.map(({ name, password, url, username }) => {
    const calendar = storedCalendarSignIn({
      name: name.trim(),
      password: password === null ? '' : password || undefined,
      url: url.trim(),
      username: username === null ? '' : username?.trim(),
    })
    if (!calendar.username || calendar.password || password === null) return calendar
    const kept = before.find(
      (other) => other.url === calendar.url && other.username === calendar.username && other.password,
    )
    return kept ? { ...calendar, password: kept.password } : calendar
  })
}

export const basicAuthorization = ({ password, username }: CalendarCredentials): string =>
  `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
