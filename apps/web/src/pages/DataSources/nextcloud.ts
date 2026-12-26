import type {
  FailedNextcloudContact,
  LinkNextcloudContactsBody,
  LinkNextcloudContactsResponse,
  NextcloudCalendar,
  NextcloudContact,
  NextcloudLoginPollResponse,
  NextcloudPendingLogin,
} from '@aurboda/api-spec'

import { foldedIncludes, searchFold } from '@aurboda/api-spec'

import { birthdayLabel } from '../People/people-view'

export const NEXTCLOUD_CONNECTION_KEY = ['nextcloudConnection'] as const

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

type ContactRef = Pick<NextcloudContact, 'addressbook_href' | 'uid'>

export const contactKey = ({ addressbook_href, uid }: ContactRef): string =>
  JSON.stringify([addressbook_href, uid])

/** The contacts to list: those the search finds in their name, and maybe only those with a date to bring. */
export const shownContacts = (
  contacts: readonly NextcloudContact[],
  { onlyWithDates, query }: { onlyWithDates: boolean; query: string },
): NextcloudContact[] => {
  const needle = searchFold(query.trim())
  return contacts.filter(
    ({ dates, name }) => (!onlyWithDates || dates.length > 0) && foldedIncludes(name, needle),
  )
}

/** "Birthday 12 April 1990 · Anniversary 20 June 2015". */
export const contactDatesText = ({ dates }: Pick<NextcloudContact, 'dates'>): string =>
  dates.map(({ date, label }) => `${label} ${birthdayLabel(date)}`).join(' · ')

/** Whom each contact goes to where the user chose: a person's id, or null for a new person. */
export type ContactTargets = Readonly<Record<string, string | null>>

/** The person the contact would be linked to, null for a new one. */
export const contactTarget = (contact: NextcloudContact, targets: ContactTargets): string | null => {
  const chosen = targets[contactKey(contact)]
  return chosen === undefined ? (contact.suggested_person?.id ?? null) : chosen
}

const MAX_CONTACTS_PER_REQUEST = 200

/** What to send to link the ticked contacts, in as many requests as the server's limit takes. */
export const linkBodies = (
  contacts: readonly NextcloudContact[],
  ticked: readonly string[],
  targets: ContactTargets,
  notify_days_before: number | null,
): LinkNextcloudContactsBody[] => {
  const chosen = contacts
    .filter((contact) => !contact.person && ticked.includes(contactKey(contact)))
    .map((contact) => {
      const person_id = contactTarget(contact, targets)
      const { addressbook_href, uid } = contact
      return { addressbook_href, uid, ...(person_id !== null && { person_id }) }
    })
  return Array.from({ length: Math.ceil(chosen.length / MAX_CONTACTS_PER_REQUEST) }, (_, page) => ({
    contacts: chosen.slice(page * MAX_CONTACTS_PER_REQUEST, (page + 1) * MAX_CONTACTS_PER_REQUEST),
    notify_days_before,
  }))
}

/** "2 people added, 1 linked to a person you had." */
export const linkedText = (linked: LinkNextcloudContactsResponse['data']): string => {
  const added = linked.filter(({ created }) => created).length
  const existing = linked.length - added
  const parts = [
    added > 0 ? `${added} ${added === 1 ? 'person' : 'people'} added` : null,
    existing > 0 ? `${existing} linked to ${existing === 1 ? 'a person' : 'people'} you had` : null,
  ].filter((part) => part !== null)
  return parts.length === 0 ? 'No contacts were linked.' : `${parts.join(', ')}.`
}

/** "Anna Lind: the reason", by the name the contact was listed with. */
export const failureText = (
  failure: FailedNextcloudContact,
  contacts: readonly Pick<NextcloudContact, 'addressbook_href' | 'name' | 'uid'>[],
): string => {
  const key = contactKey(failure)
  const name = contacts.find((contact) => contactKey(contact) === key)?.name ?? failure.uid
  return `${name}: ${failure.error}`
}

/** "All files" for the top, else the path. */
export const folderLabel = (path: string): string => (path === '/' ? 'All files' : path)

export const parentFolder = (path: string): string => path.slice(0, path.lastIndexOf('/')) || '/'

/** The folders on the way from the top to `path`, itself last. */
export const folderBreadcrumbs = (path: string): { name: string; path: string }[] => [
  { name: folderLabel('/'), path: '/' },
  ...path
    .split('/')
    .filter((name) => name !== '')
    .map((name, index, names) => ({ name, path: `/${names.slice(0, index + 1).join('/')}` })),
]
