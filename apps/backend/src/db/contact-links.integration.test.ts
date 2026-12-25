import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { withUserTransaction } from './connection.ts'
import {
  type ContactDateRow,
  deleteContactAddressbooks,
  deleteContactLink,
  getContactLink,
  getContactLinkByContact,
  insertContactLink,
  listContactAddressbooks,
  listContactDates,
  listContactLinks,
  replaceContactDates,
  resetContactAddressbookSync,
  setContactAddressbookError,
  setContactAddressbookSynced,
  setContactLinkMissing,
  setContactLinkSeen,
  upsertContactAddressbook,
} from './contact-links.ts'
import {
  deletePersonDate,
  getPerson,
  insertPerson,
  insertPersonDate,
  listPersonDates,
  purgePerson,
  softDeletePerson,
} from './people.ts'

const CONTAINER_TIMEOUT = 120_000
const HREF = '/dav/addressbooks/users/alice/contacts/'
const syncedAt = new Date('2026-06-01T07:00:00Z')

const book = { display_name: 'Contacts', href: HREF, source: 'nextcloud' as const }

const linkAnna = async (user: string) => {
  const person = await insertPerson(user, { name: 'Anna' })
  const addressbook_id = await upsertContactAddressbook(user, book)
  await insertContactLink(user, {
    addressbook_id,
    contact_name: 'Anna Lind',
    person_id: person.id,
    uid: 'u1',
  })
  return { addressbook_id, person }
}

describe('contact links integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('an address book is stored once, under its latest name', async () => {
    const user = getTestUser()
    const id = await upsertContactAddressbook(user, book)
    expect(await upsertContactAddressbook(user, { ...book, display_name: 'Friends' })).toBe(id)
    expect(await listContactAddressbooks(user, 'nextcloud')).toEqual([
      { ctag: null, display_name: 'Friends', error: null, href: HREF, id, last_synced_at: null },
    ])
  })

  test('an error keeps what was read, the next read clears it, and a reset forgets it', async () => {
    const user = getTestUser()
    const id = await upsertContactAddressbook(user, book)
    const stored = async () => (await listContactAddressbooks(user, 'nextcloud'))[0]
    await setContactAddressbookSynced(user, id, { ctag: '6', synced_at: syncedAt })
    await setContactAddressbookError(user, id, 'It failed')
    expect(await stored()).toMatchObject({
      ctag: '6',
      display_name: 'Contacts',
      error: 'It failed',
      last_synced_at: syncedAt,
    })
    await setContactAddressbookSynced(user, id, { display_name: 'Friends', synced_at: syncedAt })
    expect(await stored()).toMatchObject({ ctag: null, display_name: 'Friends', error: null })
    await resetContactAddressbookSync(user, 'nextcloud')
    expect(await stored()).toMatchObject({ ctag: null, last_synced_at: null })
  })

  test('a link is found by person and by contact, and tells when the person is deleted', async () => {
    const user = getTestUser()
    const { addressbook_id, person } = await linkAnna(user)
    const link = await getContactLink(user, person.id)
    expect(link).toEqual({
      addressbook_href: HREF,
      addressbook_id,
      addressbook_name: 'Contacts',
      contact_name: 'Anna Lind',
      last_synced_at: null,
      linked_at: expect.any(Date),
      missing: false,
      person_deleted: false,
      person_id: person.id,
      person_name: 'Anna',
      source: 'nextcloud',
      uid: 'u1',
    })
    const contact = { href: HREF, source: 'nextcloud' as const, uid: 'u1' }
    expect(await getContactLinkByContact(user, contact)).toEqual(link)
    expect(await getContactLinkByContact(user, { ...contact, uid: 'u2' })).toBeNull()
    expect(
      await withUserTransaction(user, (tx) => getContactLink(tx, person.id, { for_update: true })),
    ).toEqual(link)

    await softDeletePerson(user, person.id)
    expect(await listContactLinks(user, 'nextcloud')).toEqual([{ ...link, person_deleted: true }])
  })

  test('a contact and a person are linked once', async () => {
    const user = getTestUser()
    const { addressbook_id, person } = await linkAnna(user)
    const bo = await insertPerson(user, { name: 'Bo' })
    const link = { addressbook_id, contact_name: 'x' }
    await expect(insertContactLink(user, { ...link, person_id: bo.id, uid: 'u1' })).rejects.toThrow()
    await expect(insertContactLink(user, { ...link, person_id: person.id, uid: 'u2' })).rejects.toThrow()
  })

  test('is marked missing until the contact is seen again', async () => {
    const user = getTestUser()
    const { person } = await linkAnna(user)
    await setContactLinkMissing(user, person.id)
    expect(await getContactLink(user, person.id)).toMatchObject({
      contact_name: 'Anna Lind',
      last_synced_at: null,
      missing: true,
    })
    await setContactLinkSeen(user, person.id, { contact_name: 'Anna Berg', synced_at: syncedAt })
    expect(await getContactLink(user, person.id)).toMatchObject({
      contact_name: 'Anna Berg',
      last_synced_at: syncedAt,
      missing: false,
    })
  })

  test('the recorded dates are replaced as a whole, and a deleted date leaves its row', async () => {
    const user = getTestUser()
    const { person } = await linkAnna(user)
    const date = await insertPersonDate(user, person.id, {
      day: 20,
      kind: 'anniversary',
      label: 'Anniversary',
      month: 6,
    })
    const rows: ContactDateRow[] = [
      {
        contact_key: 'birthday',
        contact_value: '1990-04-12',
        date_id: null,
        label: 'Birthday',
        synced_value: null,
      },
      {
        contact_key: 'date:anniversary',
        contact_value: '--06-20',
        date_id: date.id,
        label: 'Anniversary',
        synced_value: '--06-20',
      },
    ]
    const replace = (next: ContactDateRow[]) =>
      withUserTransaction(user, (tx) => replaceContactDates(tx, person.id, next))
    await replace(rows)
    expect(await listContactDates(user, person.id)).toEqual(rows)
    await deletePersonDate(user, person.id, date.id)
    expect(await listContactDates(user, person.id)).toEqual([rows[0], { ...rows[1], date_id: null }])
    await replace([])
    expect(await listContactDates(user, person.id)).toEqual([])
  })

  test('unlinking and dropping the address books keep the people and their dates', async () => {
    const user = getTestUser()
    const { person } = await linkAnna(user)
    await insertPersonDate(user, person.id, { day: 1, kind: 'other', label: 'Met', month: 2 })
    expect(await deleteContactLink(user, person.id)).toBe(true)
    expect(await deleteContactLink(user, person.id)).toBe(false)

    const addressbook_id = await upsertContactAddressbook(user, book)
    await insertContactLink(user, { addressbook_id, contact_name: 'x', person_id: person.id, uid: 'u1' })
    await deleteContactAddressbooks(user, 'nextcloud')
    expect(await listContactAddressbooks(user, 'nextcloud')).toEqual([])
    expect(await getContactLink(user, person.id)).toBeNull()
    expect(await getPerson(user, person.id)).toMatchObject({ name: 'Anna' })
    expect(await listPersonDates(user, person.id)).toHaveLength(1)
  })

  test('a purge takes the link along', async () => {
    const user = getTestUser()
    const { person } = await linkAnna(user)
    await purgePerson(user, person.id)
    expect(await listContactLinks(user, 'nextcloud')).toEqual([])
  })
})
