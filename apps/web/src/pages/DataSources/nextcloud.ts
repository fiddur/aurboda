import type { NextcloudCalendar, NextcloudLoginPollResponse, NextcloudPendingLogin } from '@aurboda/api-spec'

export const LOGIN_POLL_INTERVAL_MS = 2000

/** `refetchInterval` for the sign-in poll: until Nextcloud has an answer other than "not yet". */
export const loginPollInterval = (poll: NextcloudLoginPollResponse | undefined): number | false =>
  !poll || poll.status === 'pending' ? LOGIN_POLL_INTERVAL_MS : false

/** The sign-in to wait for: the one started here, or one found on load that was not cancelled here. */
export const waitingLogin = ({
  cancelled,
  pending,
  started,
}: {
  cancelled: string | null
  pending: NextcloudPendingLogin | undefined
  started: NextcloudPendingLogin | null
}): NextcloudPendingLogin | null => {
  const login = started ?? pending
  return login && login.login_url !== cancelled ? login : null
}

/** What is ticked before the user changes anything. One that is gone from Nextcloud cannot be saved again. */
export const storedSelection = (calendars: NextcloudCalendar[]): string[] =>
  calendars.filter(({ missing, selected }) => selected && !missing).map(({ href }) => href)

export const withToggled = (hrefs: string[], href: string): string[] =>
  hrefs.includes(href) ? hrefs.filter((other) => other !== href) : [...hrefs, href]

/** Whether saving the ticked calendars changes what is synced, also when it only drops one that is gone. */
export const selectionChanged = (calendars: NextcloudCalendar[], hrefs: string[]): boolean => {
  const stored = calendars.filter(({ selected }) => selected).map(({ href }) => href)
  return stored.length !== hrefs.length || stored.some((href) => !hrefs.includes(href))
}

/** The name its events carry in Aurboda, when that is not the one shown. */
export const differingName = ({ display_name, name }: NextcloudCalendar): string | null =>
  name !== undefined && name !== display_name ? name : null
