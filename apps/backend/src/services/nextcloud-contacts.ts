import type {
  LinkNextcloudContactsBody,
  LinkNextcloudContactsResponse,
  NextcloudAddressbook,
  NextcloudContact,
  NextcloudContactsResponse,
  PersonContactLink,
} from '@aurboda/api-spec'

import { searchFold } from '@aurboda/api-spec'

import type { ListedAddressBook } from '../integrations/carddav/addressbook.ts'
import type { Contact } from '../integrations/carddav/vcard.ts'
import type { NextcloudClient } from '../integrations/nextcloud/client.ts'
import type { auditWarn } from './audit-log.ts'

import {
  type ContactAddressbookRow,
  type ContactLinkRow,
  getContactLink,
  getPerson,
  listContactDates,
  listPersonDates,
  type NextcloudConnection,
  type PersonRecord,
  type SyncState,
} from '../db/index.ts'
import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { NEXTCLOUD_PROVIDER } from '../integrations/nextcloud/sync.ts'
import { birthdayOf, keptDates, type LinkContactInput, type LinkContactResult } from './contact-sync.ts'

export const NEXTCLOUD_CONTACTS_DATA_TYPE = 'contacts'

export const CONTACT_LINK_NOT_FOUND = 'This person is not linked to a contact'

export interface NextcloudContactsDeps {
  client: Pick<NextcloudClient, 'listAddressBooks' | 'listContacts'>
  getConnection: (user: string) => Promise<NextcloudConnection | null>
  /** The live people who are not archived. */
  listPeople: (user: string) => Promise<Pick<PersonRecord, 'id' | 'name'>[]>
  /** Every link to a Nextcloud contact, those of deleted people included. */
  listLinks: (user: string) => Promise<ContactLinkRow[]>
  listAddressbooks: (user: string) => Promise<ContactAddressbookRow[]>
  link: (user: string, input: LinkContactInput) => Promise<LinkContactResult>
  unlink: (user: string, personId: string) => Promise<boolean>
  syncPerson: (user: string, personId: string, contact: Contact, now: Date) => Promise<void>
  setLinkMissing: (user: string, personId: string) => Promise<void>
  setAddressbookSynced: (
    user: string,
    id: string,
    read: { ctag?: string; display_name?: string; synced_at: Date },
  ) => Promise<void>
  setAddressbookError: (user: string, id: string, error: string) => Promise<void>
  /** Deletes the address books and with them every link. */
  clear: (user: string) => Promise<void>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface NextcloudContactsSyncResult {
  addressbooks_synced: number
  addressbooks_unchanged: number
  addressbooks_failed: number
}

type ReadAddressBook = { book: ListedAddressBook; contacts: Contact[]; error?: string }

type PersonRef = { id: string; name: string }

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error')

const isRefusedSignIn = (error: unknown): boolean =>
  error instanceof NextcloudApiError && error.status === 401

const contactId = (href: string, uid: string): string => JSON.stringify([href, uid])

/** By UID, the first of each: a server should hold one only. */
const byUid = (contacts: Contact[]): Map<string, Contact> =>
  new Map(contacts.toReversed().map((contact) => [contact.uid, contact]))

const nameKey = (name: string): string => searchFold(name.trim())

/** The person of each folded name that exactly one of `people` has. */
const uniqueByName = (people: PersonRef[]): Map<string, PersonRef> => {
  const groups = Map.groupBy(people, ({ name }) => nameKey(name))
  return new Map(
    [...groups].flatMap(([key, [first, ...others]]): [string, PersonRef][] =>
      first && others.length === 0 ? [[key, first]] : [],
    ),
  )
}

export const describeContacts = (
  read: ReadAddressBook[],
  links: ContactLinkRow[],
  people: PersonRef[],
): NextcloudContact[] => {
  const live = links.filter(({ person_deleted }) => !person_deleted)
  const linked = new Map(
    live.map((link): [string, PersonRef] => [
      contactId(link.addressbook_href, link.uid),
      { id: link.person_id, name: link.person_name },
    ]),
  )
  const linkedPeople = new Set(live.map(({ person_id }) => person_id))
  const suggestions = uniqueByName(people.filter(({ id }) => !linkedPeople.has(id)))
  return read
    .flatMap(({ book, contacts }) =>
      [...byUid(contacts).values()].map(({ dates, name, uid }): NextcloudContact => {
        const person = linked.get(contactId(book.href, uid))
        const suggested = person ? undefined : suggestions.get(nameKey(name))
        return {
          addressbook_href: book.href,
          addressbook_name: book.display_name,
          dates,
          name,
          ...(person && { person }),
          ...(suggested && { suggested_person: { id: suggested.id, name: suggested.name } }),
          uid,
        }
      }),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid))
}

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: NEXTCLOUD_CONTACTS_DATA_TYPE,
  provider: NEXTCLOUD_PROVIDER,
  status,
  ...extra,
})

/** One of a person who was deleted while the address book was read, and has been restored since. */
const isBehind = (link: ContactLinkRow, book: ContactAddressbookRow): boolean =>
  !link.missing &&
  book.last_synced_at !== null &&
  (link.last_synced_at === null || link.last_synced_at < book.last_synced_at)

const isUnchanged = (
  stored: ContactAddressbookRow,
  listed: ListedAddressBook,
  links: ContactLinkRow[],
): boolean =>
  listed.ctag !== undefined &&
  listed.ctag === stored.ctag &&
  stored.error === null &&
  stored.last_synced_at !== null &&
  !links.some((link) => isBehind(link, stored))

type Outcome =
  | { status: 'synced' | 'unchanged' }
  | { status: 'failed'; name: string; message: string; refused: boolean }

const countOf = (outcomes: Outcome[], status: Outcome['status']): number =>
  outcomes.filter((outcome) => outcome.status === status).length

export const createNextcloudContactsService = (deps: NextcloudContactsDeps) => {
  const connectionOf = async (user: string): Promise<NextcloudConnection> => {
    const connection = await deps.getConnection(user)
    if (!connection) throw new NextcloudInputError('Nextcloud is not connected')
    return connection
  }

  const readBook = async (
    connection: NextcloudConnection,
    book: ListedAddressBook,
  ): Promise<ReadAddressBook> => {
    try {
      return { book, contacts: await deps.client.listContacts(connection, book.href) }
    } catch (error) {
      if (!(error instanceof NextcloudApiError)) throw error
      return { book, contacts: [], error: error.message }
    }
  }

  const syncBook = async (
    user: string,
    connection: NextcloudConnection,
    stored: ContactAddressbookRow,
    listed: ListedAddressBook | undefined,
    links: ContactLinkRow[],
  ): Promise<Outcome> => {
    try {
      if (listed && isUnchanged(stored, listed, links)) return { status: 'unchanged' }
      const synced_at = deps.now()
      const contacts = byUid(listed ? await deps.client.listContacts(connection, listed.href) : [])
      for (const { person_id, uid } of links) {
        const contact = contacts.get(uid)
        if (contact) await deps.syncPerson(user, person_id, contact, synced_at)
        else await deps.setLinkMissing(user, person_id)
      }
      await deps.setAddressbookSynced(user, stored.id, {
        ctag: listed?.ctag,
        display_name: listed?.display_name,
        synced_at,
      })
      return { status: 'synced' }
    } catch (error) {
      const message = errorText(error)
      await deps.setAddressbookError(user, stored.id, message)
      return {
        message,
        name: stored.display_name ?? stored.href,
        refused: isRefusedSignIn(error),
        status: 'failed',
      }
    }
  }

  return {
    async listContacts(user: string): Promise<NextcloudContactsResponse> {
      const connection = await connectionOf(user)
      const books = await deps.client.listAddressBooks(connection)
      const [read, links, people] = await Promise.all([
        Promise.all(books.map((book) => readBook(connection, book))),
        deps.listLinks(user),
        deps.listPeople(user),
      ])
      return {
        addressbooks: read.map(
          ({ book: { display_name, href }, error }): NextcloudAddressbook => ({
            display_name,
            href,
            ...(error !== undefined && { error }),
          }),
        ),
        data: describeContacts(read, links, people),
        success: true,
      }
    },

    async linkContacts(
      user: string,
      { contacts, notify_days_before = null }: LinkNextcloudContactsBody,
    ): Promise<LinkNextcloudContactsResponse> {
      const connection = await connectionOf(user)
      const wanted = new Set(contacts.map(({ addressbook_href }) => addressbook_href))
      const books = (await deps.client.listAddressBooks(connection)).filter(({ href }) => wanted.has(href))
      const read = new Map(
        (await Promise.all(books.map((book) => readBook(connection, book)))).map((answer) => [
          answer.book.href,
          { ...answer, contacts: byUid(answer.contacts) },
        ]),
      )
      const response: LinkNextcloudContactsResponse = { data: [], failed: [], success: true }
      const linkOne = async (href: string, uid: string, person_id?: string): Promise<LinkContactResult> => {
        const answer = read.get(href)
        if (!answer) return { error: 'Not one of your Nextcloud address books', ok: false }
        if (answer.error !== undefined) return { error: answer.error, ok: false }
        const contact = answer.contacts.get(uid)
        if (!contact) return { error: 'The contact is not in the address book', ok: false }
        const { display_name } = answer.book
        return deps.link(user, {
          addressbook: { display_name, href, source: 'nextcloud' },
          contact,
          notify_days_before,
          now: deps.now(),
          person_id,
        })
      }
      for (const { addressbook_href, person_id, uid } of contacts) {
        const result = await linkOne(addressbook_href, uid, person_id)
        if (result.ok) {
          response.data.push({ addressbook_href, created: result.created, person: result.person, uid })
        } else response.failed.push({ addressbook_href, error: result.error, uid })
      }
      return response
    },

    /** False when the person has no link. */
    unlinkContact: (user: string, personId: string): Promise<boolean> => deps.unlink(user, personId),

    clearContacts: (user: string): Promise<void> => deps.clear(user),

    /** One pass over the address books that live people are linked to contacts in. */
    async syncContacts(user: string): Promise<NextcloudContactsSyncResult> {
      const nothing = { addressbooks_failed: 0, addressbooks_synced: 0, addressbooks_unchanged: 0 }
      const connection = await deps.getConnection(user)
      if (!connection) return nothing

      const fail = async (message: string, refused: boolean, readBooks: boolean): Promise<void> => {
        await deps.upsertSyncState(
          user,
          syncState('error', {
            auth_failed_at: refused ? deps.now() : undefined,
            error_message: message,
            ...(readBooks && { last_sync_time: deps.now() }),
          }),
        )
        deps.auditWarn(user, 'sync', 'Nextcloud contacts sync failed', { error: message })
      }

      const live = (await deps.listLinks(user)).filter(({ person_deleted }) => !person_deleted)
      const linksByBook = Map.groupBy(live, ({ addressbook_id }) => addressbook_id)
      const stored = (await deps.listAddressbooks(user)).filter(({ id }) => linksByBook.has(id))
      if (stored.length === 0) {
        await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
        return nothing
      }

      await deps.upsertSyncState(user, syncState('syncing'))
      let listed: Map<string, ListedAddressBook>
      try {
        listed = new Map((await deps.client.listAddressBooks(connection)).map((book) => [book.href, book]))
      } catch (error) {
        await fail(errorText(error), isRefusedSignIn(error), false)
        return { ...nothing, addressbooks_failed: stored.length }
      }

      const outcomes: Outcome[] = []
      for (const book of stored) {
        const links = linksByBook.get(book.id) ?? []
        outcomes.push(await syncBook(user, connection, book, listed.get(book.href), links))
      }

      const failures = outcomes.filter((outcome) => outcome.status === 'failed')
      const [first] = failures
      if (first) {
        await fail(
          `${failures.length} of ${stored.length} Nextcloud address books failed: ${first.name}: ${first.message}`,
          failures.some(({ refused }) => refused),
          true,
        )
      } else {
        await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
      }
      return {
        addressbooks_failed: failures.length,
        addressbooks_synced: countOf(outcomes, 'synced'),
        addressbooks_unchanged: countOf(outcomes, 'unchanged'),
      }
    },
  }
}

export type NextcloudContactsService = ReturnType<typeof createNextcloudContactsService>

/** The contact a live person is linked to, with the dates of theirs that stand against it. */
export const contactLinkOf = async (user: string, personId: string): Promise<PersonContactLink | null> => {
  const link = await getContactLink(user, personId)
  if (!link) return null
  const [person, dates, recorded] = await Promise.all([
    getPerson(user, personId),
    listPersonDates(user, personId),
    listContactDates(user, personId),
  ])
  if (!person) return null
  return {
    addressbook_name: link.addressbook_name,
    kept: keptDates({ birthday: birthdayOf(person), dates, recorded }),
    last_synced_at: link.last_synced_at?.toISOString() ?? null,
    linked_at: link.linked_at.toISOString(),
    missing: link.missing,
    name: link.contact_name,
    source: link.source,
  }
}
