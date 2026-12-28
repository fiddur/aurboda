import type { CalendarConfig, CalendarConfigInput } from '@aurboda/api-spec'

export interface SignInForm {
  username: string
  password: string
}

export interface NewCalendarForm extends SignInForm {
  name: string
  url: string
}

/** Sent without its URL and password, which keeps the stored ones. */
const unchanged = ({ name, ref, username }: CalendarConfig): CalendarConfigInput => ({ name, ref, username })

const withChange = (
  calendars: CalendarConfig[],
  index: number,
  change: Partial<CalendarConfigInput>,
): CalendarConfigInput[] =>
  calendars.map((calendar, i) => (i === index ? { ...unchanged(calendar), ...change } : unchanged(calendar)))

/** Why the name cannot be used for a new calendar, compared the way the server does. */
export const newCalendarNameError = (calendars: CalendarConfig[], name: string): string | null => {
  const trimmed = name.trim()
  return calendars.some((calendar) => calendar.name === trimmed)
    ? `A calendar named ${trimmed} exists already`
    : null
}

/** A blank user name is left out rather than sent empty, so that one in the URL is used. */
export const withCalendarAdded = (
  calendars: CalendarConfig[],
  { name, password, url, username }: NewCalendarForm,
): CalendarConfigInput[] => [
  ...calendars.map(unchanged),
  {
    name: name.trim(),
    url: url.trim(),
    ...(username.trim() && { username: username.trim() }),
    ...(password && { password }),
  },
]

export const withCalendarRemoved = (calendars: CalendarConfig[], index: number): CalendarConfigInput[] =>
  calendars.filter((_, i) => i !== index).map(unchanged)

export const withSignIn = (
  calendars: CalendarConfig[],
  index: number,
  { password, username }: SignInForm,
): CalendarConfigInput[] =>
  withChange(calendars, index, { username: username.trim(), ...(password && { password }) })

export const withSignInRemoved = (calendars: CalendarConfig[], index: number): CalendarConfigInput[] =>
  withChange(calendars, index, { password: null, username: null })

/** The stored password belongs to the stored user name: the server drops it when the name changes. */
export const keepsSavedPassword = (calendar: CalendarConfig, username: string): boolean =>
  calendar.password_set && username.trim() === calendar.username
