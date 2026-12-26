import { describe, expect, test, vi } from 'vitest'

import type { ContactAddressbookRow, ContactLinkRow, NextcloudConnection, SyncState } from '../db/index.ts'
import type { ListedAddressBook } from '../integrations/carddav/addressbook.ts'
import type { Contact } from '../integrations/carddav/vcard.ts'
import type { LinkContactInput, LinkContactResult } from './contact-sync.ts'

import { NextcloudApiError } from '../integrations/nextcloud/errors.ts'
import { createNextcloudContactsService, type NextcloudContactsDeps } from './nextcloud-contacts.ts'

const NOW = new Date('2026-06-01T06:00:00Z')
const EARLIER = new Date('2026-06-01T05:00:00Z')
const BEFORE_THAT = new Date('2026-06-01T04:00:00Z')

const connection: NextcloudConnection = {
  app_password: 'secret',
  login_name: 'alice',
  server_url: 'https://cloud.example.org',
  user_id: 'alice',
}

const HOME = '/dav/contacts/'
const WORK = '/dav/work/'
const home: ListedAddressBook = { ctag: '6', display_name: 'Contacts', href: HOME }
const work: ListedAddressBook = { ctag: '1', display_name: 'Work', href: WORK }

const contact = (uid: string, name: string): Contact => ({ dates: [], name, uid })

const stored = (overrides: Partial<ContactAddressbookRow> = {}): ContactAddressbookRow => ({
  ctag: '6',
  display_name: 'Contacts',
  error: null,
  href: HOME,
  id: 'book-home',
  last_synced_at: EARLIER,
  ...overrides,
})

const link = (uid: string, person_name: string, overrides: Partial<ContactLinkRow> = {}): ContactLinkRow => ({
  addressbook_href: HOME,
  addressbook_id: 'book-home',
  addressbook_name: 'Contacts',
  contact_name: person_name,
  last_synced_at: EARLIER,
  linked_at: EARLIER,
  missing: false,
  person_deleted: false,
  person_id: `p-${person_name}`,
  person_name,
  source: 'nextcloud',
  uid,
  ...overrides,
})

const workBook = stored({ ctag: '0', display_name: 'Work', href: WORK, id: 'book-work' })
const workLink = link('w1', 'Wim', { addressbook_href: WORK, addressbook_id: 'book-work' })

const setup = ({
  books = [home] as ListedAddressBook[] | Error,
  connected = true,
  contacts = {} as Record<string, Contact[] | Error>,
  links = [] as ContactLinkRow[],
  people = [] as { id: string; name: string }[],
  rows = [stored()],
} = {}) => {
  const states: SyncState[] = []
  const deps = {
    auditWarn: vi.fn(),
    clear: vi.fn(async () => {}),
    client: {
      listAddressBooks: vi.fn(async () => {
        if (books instanceof Error) throw books
        return books
      }),
      listContacts: vi.fn(async (_connection: NextcloudConnection, href: string) => {
        const answer = contacts[href] ?? []
        if (answer instanceof Error) throw answer
        return answer
      }),
    },
    getConnection: async () => (connected ? connection : null),
    link: vi.fn(
      async (_user: string, input: LinkContactInput): Promise<LinkContactResult> => ({
        created: input.person_id === undefined,
        ok: true,
        person: { id: input.person_id ?? 'p-new', name: input.contact.name },
      }),
    ),
    listAddressbooks: async () => rows,
    listLinks: async () => links,
    listPeople: async () => people,
    now: () => NOW,
    setAddressbookError: vi.fn(async () => {}),
    setAddressbookSynced: vi.fn(async () => {}),
    setLinkMissing: vi.fn(async () => {}),
    syncPerson: vi.fn(async () => {}),
    unlink: vi.fn(async () => true),
    upsertSyncState: vi.fn(async (_user: string, state: SyncState) => void states.push(state)),
  } satisfies NextcloudContactsDeps
  return { deps, service: createNextcloudContactsService(deps), states }
}

test('listing and linking need a connection', async () => {
  const { service } = setup({ connected: false })
  await expect(service.listContacts('alice')).rejects.toThrow('Nextcloud is not connected')
  await expect(
    service.linkContacts('alice', { contacts: [{ addressbook_href: HOME, uid: 'u1' }] }),
  ).rejects.toThrow('Nextcloud is not connected')
})

describe('listContacts', () => {
  test('sorts by name, and marks the linked and the ones to suggest a person for', async () => {
    const { service } = setup({
      books: [home, work],
      contacts: {
        [HOME]: [contact('u2', 'Bo'), contact('u1', 'Érik'), contact('u3', 'Cy')],
        [WORK]: [contact('u1', 'Dan')],
      },
      links: [link('u2', 'Bosse'), link('u3', 'Gone', { person_deleted: true })],
      people: [
        { id: 'p-Bosse', name: 'Bosse' },
        { id: 'p-erik', name: ' erik ' },
        { id: 'p-dan1', name: 'Dan' },
        { id: 'p-dan2', name: 'dan' },
      ],
    })
    const { addressbooks, data } = await service.listContacts('alice')
    expect(addressbooks).toEqual([
      { display_name: 'Contacts', href: HOME },
      { display_name: 'Work', href: WORK },
    ])
    expect(
      data.map(({ addressbook_name, name, person, suggested_person }) => [
        name,
        addressbook_name,
        person?.name,
        suggested_person?.id,
      ]),
    ).toEqual([
      ['Bo', 'Contacts', 'Bosse', undefined],
      ['Cy', 'Contacts', undefined, undefined],
      ['Dan', 'Work', undefined, undefined],
      ['Érik', 'Contacts', undefined, 'p-erik'],
    ])
  })

  test('does not suggest a person who has a link', async () => {
    const { service } = setup({
      contacts: { [HOME]: [contact('u1', 'Anna'), contact('u2', 'Anna')] },
      links: [link('u1', 'Anna')],
      people: [{ id: 'p-Anna', name: 'Anna' }],
    })
    const { data } = await service.listContacts('alice')
    expect(data[1]).not.toHaveProperty('suggested_person')
  })

  test('an address book that fails says why and the others are listed', async () => {
    const { service } = setup({
      books: [home, work],
      contacts: {
        [HOME]: [contact('u1', 'Anna')],
        [WORK]: new NextcloudApiError('Nextcloud answered 500', 500),
      },
    })
    const { addressbooks, data } = await service.listContacts('alice')
    expect(addressbooks[1]).toEqual({ display_name: 'Work', error: 'Nextcloud answered 500', href: WORK })
    expect(data).toHaveLength(1)
  })
})

describe('linkContacts', () => {
  test('reads the address books named, and each contact stands alone', async () => {
    const { deps, service } = setup({
      books: [home, work],
      contacts: { [HOME]: [contact('u1', 'Anna'), contact('u2', 'Bo')] },
    })
    deps.link.mockResolvedValueOnce({ error: 'The contact is already linked to Anna', ok: false })
    const answer = await service.linkContacts('alice', {
      contacts: [
        { addressbook_href: HOME, uid: 'u1' },
        { addressbook_href: HOME, person_id: 'p-bo', uid: 'u2' },
        { addressbook_href: HOME, uid: 'u9' },
        { addressbook_href: '/dav/other/', uid: 'u1' },
      ],
      notify_days_before: 3,
    })
    expect(answer).toEqual({
      data: [{ addressbook_href: HOME, created: false, person: { id: 'p-bo', name: 'Bo' }, uid: 'u2' }],
      failed: [
        { addressbook_href: HOME, error: 'The contact is already linked to Anna', uid: 'u1' },
        { addressbook_href: HOME, error: 'The contact is not in the address book', uid: 'u9' },
        { addressbook_href: '/dav/other/', error: 'Not one of your Nextcloud address books', uid: 'u1' },
      ],
      success: true,
    })
    expect(deps.client.listContacts).toHaveBeenCalledExactlyOnceWith(connection, HOME)
    expect(deps.link).toHaveBeenLastCalledWith('alice', {
      addressbook: { display_name: 'Contacts', href: HOME, source: 'nextcloud' },
      contact: contact('u2', 'Bo'),
      notify_days_before: 3,
      now: NOW,
      person_id: 'p-bo',
    })
  })

  test('an address book that cannot be read fails its contacts', async () => {
    const { service } = setup({ contacts: { [HOME]: new NextcloudApiError('Nextcloud answered 500', 500) } })
    const { data, failed } = await service.linkContacts('alice', {
      contacts: [{ addressbook_href: HOME, uid: 'u1' }],
    })
    expect(data).toEqual([])
    expect(failed).toMatchObject([{ error: 'Nextcloud answered 500' }])
  })
})

describe('syncContacts', () => {
  const lastState = (states: SyncState[]) => states.at(-1)

  test('without a connection does nothing, and without links asks nothing of Nextcloud', async () => {
    const off = setup({ connected: false })
    await off.service.syncContacts('alice')
    expect(off.states).toEqual([])

    const { deps, service, states } = setup({ links: [link('u1', 'Gone', { person_deleted: true })] })
    await service.syncContacts('alice')
    expect(deps.client.listAddressBooks).not.toHaveBeenCalled()
    expect(states).toEqual([
      { data_type: 'contacts', last_sync_time: NOW, provider: 'nextcloud', status: 'idle' },
    ])
  })

  test('skips an unchanged address book and reads a changed one', async () => {
    const { deps, service, states } = setup({
      books: [home, work],
      contacts: { [WORK]: [contact('w1', 'Wim')] },
      links: [link('u1', 'Anna'), workLink],
      rows: [stored(), workBook],
    })
    expect(await service.syncContacts('alice')).toEqual({
      addressbooks_failed: 0,
      addressbooks_synced: 1,
      addressbooks_unchanged: 1,
    })
    expect(deps.syncPerson).toHaveBeenCalledExactlyOnceWith('alice', 'p-Wim', contact('w1', 'Wim'), NOW)
    expect(deps.setAddressbookSynced).toHaveBeenCalledExactlyOnceWith('alice', 'book-work', {
      ctag: '1',
      display_name: 'Work',
      synced_at: NOW,
    })
    expect(states.map(({ status }) => status)).toEqual(['syncing', 'idle'])
  })

  test.each([
    ['its last read failed', { rows: [stored({ error: 'x' })] }],
    ['it was reset', { rows: [stored({ ctag: null, last_synced_at: null })] }],
    ['a person came back since', { links: [link('u1', 'Anna', { last_synced_at: BEFORE_THAT })] }],
  ])('reads an address book with the same tag when %s', async (_why, given) => {
    const { deps, service } = setup({
      contacts: { [HOME]: [contact('u1', 'Anna')] },
      links: [link('u1', 'Anna')],
      ...given,
    })
    await service.syncContacts('alice')
    expect(deps.syncPerson).toHaveBeenCalledTimes(1)
  })

  test('a missing contact alone is no reason to read again', async () => {
    const { deps, service } = setup({
      links: [link('u1', 'Anna', { last_synced_at: BEFORE_THAT, missing: true })],
    })
    await service.syncContacts('alice')
    expect(deps.client.listContacts).not.toHaveBeenCalled()
  })

  test('marks a contact that is gone, alone or with its address book', async () => {
    const gone = setup({ links: [link('u1', 'Anna')], rows: [stored({ ctag: '5' })] })
    await gone.service.syncContacts('alice')
    expect(gone.deps.setLinkMissing).toHaveBeenCalledExactlyOnceWith('alice', 'p-Anna')
    expect(gone.deps.syncPerson).not.toHaveBeenCalled()

    const noBook = setup({ books: [], links: [link('u1', 'Anna')] })
    await noBook.service.syncContacts('alice')
    expect(noBook.deps.client.listContacts).not.toHaveBeenCalled()
    expect(noBook.deps.setLinkMissing).toHaveBeenCalledExactlyOnceWith('alice', 'p-Anna')
    expect(lastState(noBook.states)).toMatchObject({ status: 'idle' })
  })

  test('one failing address book does not stop the others', async () => {
    const { deps, service, states } = setup({
      books: [{ ...home, ctag: '7' }, work],
      contacts: {
        [HOME]: new NextcloudApiError('Nextcloud answered 500', 500),
        [WORK]: [contact('w1', 'Wim')],
      },
      links: [link('u1', 'Anna'), workLink],
      rows: [stored(), workBook],
    })
    expect(await service.syncContacts('alice')).toMatchObject({
      addressbooks_failed: 1,
      addressbooks_synced: 1,
    })
    expect(deps.setAddressbookError).toHaveBeenCalledWith('alice', 'book-home', 'Nextcloud answered 500')
    expect(deps.syncPerson).toHaveBeenCalledTimes(1)
    expect(lastState(states)).toMatchObject({
      error_message: '1 of 2 Nextcloud address books failed: Contacts: Nextcloud answered 500',
      last_sync_time: NOW,
      status: 'error',
    })
    expect(lastState(states)?.auth_failed_at).toBeUndefined()
  })

  test('a refused sign-in is recorded as one', async () => {
    const refused = new NextcloudApiError('Nextcloud refused the sign-in (401): sign in again', 401)
    const { service, states } = setup({ books: refused, links: [link('u1', 'Anna')] })
    expect(await service.syncContacts('alice')).toMatchObject({ addressbooks_failed: 1 })
    expect(lastState(states)).toMatchObject({ auth_failed_at: NOW, status: 'error' })
    expect(lastState(states)).not.toHaveProperty('last_sync_time')
  })
})

test('unlinking and clearing are passed on', async () => {
  const { deps, service } = setup()
  expect(await service.unlinkContact('alice', 'p1')).toBe(true)
  await service.clearContacts('alice')
  expect(deps.unlink).toHaveBeenCalledWith('alice', 'p1')
  expect(deps.clear).toHaveBeenCalledWith('alice')
})
