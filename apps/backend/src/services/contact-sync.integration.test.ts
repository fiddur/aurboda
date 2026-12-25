import type { ContactDate } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { Contact } from '../integrations/carddav/vcard.ts'

import {
  deletePersonDate,
  getContactLink,
  getPerson,
  insertPerson,
  insertPersonDate,
  listContactAddressbooks,
  listContactDates,
  listPeople,
  listPersonDates,
  mergePeople,
  restorePerson,
  softDeletePerson,
  updatePerson,
} from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { contactLinkOf, linkContact, type LinkContactInput, syncLinkedPerson } from './contact-sync.ts'

const CONTAINER_TIMEOUT = 120_000
const NOW = new Date('2026-06-01T07:00:00Z')
const LATER = new Date('2026-06-02T07:00:00Z')
const MISSING = '99999999-9999-4999-8999-999999999999'

const birthday = (date: string): ContactDate => ({
  date,
  key: 'birthday',
  kind: 'birthday',
  label: 'Birthday',
})
const anniversary = (date: string): ContactDate => ({
  date,
  key: 'date:anniversary',
  kind: 'anniversary',
  label: 'Anniversary',
})

const anna = (dates: ContactDate[], uid = 'u1'): Contact => ({ dates, name: 'Anna Lind', uid })

const input = (contact: Contact, overrides: Partial<LinkContactInput> = {}): LinkContactInput => ({
  addressbook: { display_name: 'Contacts', href: '/dav/contacts/', source: 'nextcloud' },
  contact,
  notify_days_before: null,
  now: NOW,
  ...overrides,
})

const linked = async (user: string, linkInput: LinkContactInput) => {
  const result = await linkContact(user, linkInput)
  if (!result.ok) throw new Error(result.error)
  return result
}

const datesOf = async (user: string, id: string) =>
  (await listPersonDates(user, id)).map(({ day, label, month, notify_days_before, year }) => ({
    date: [year, month, day],
    label,
    notify_days_before,
  }))

describe('contact sync integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a new person gets the name, the dates and the reminders', async () => {
    const user = getTestUser()
    const contact = anna([birthday('1990-04-12'), anniversary('2015-06-20')])
    const { created, person } = await linked(user, input(contact, { notify_days_before: 3 }))
    expect(created).toBe(true)
    expect(await getPerson(user, person.id)).toMatchObject({
      birth_day: 12,
      birth_month: 4,
      birth_year: 1990,
      birthday_notify_days_before: 3,
      name: 'Anna Lind',
    })
    expect(await datesOf(user, person.id)).toEqual([
      { date: [2015, 6, 20], label: 'Anniversary', notify_days_before: 3 },
    ])
    expect(await contactLinkOf(user, person.id)).toEqual({
      addressbook_name: 'Contacts',
      kept: [],
      last_synced_at: NOW.toISOString(),
      linked_at: expect.any(String),
      missing: false,
      name: 'Anna Lind',
      source: 'nextcloud',
    })
  })

  test('a label renamed in the contact keeps the date and its reminder', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([anniversary('2015-06-20')]), { notify_days_before: 3 }))
    const renamed: ContactDate = { date: '2015-06-20', key: 'date:wedding', kind: 'other', label: 'Wedding' }
    await syncLinkedPerson(user, person.id, anna([renamed]), LATER)
    expect(await datesOf(user, person.id)).toEqual([
      { date: [2015, 6, 20], label: 'Wedding', notify_days_before: 3 },
    ])
    expect(await listContactDates(user, person.id)).toMatchObject([
      { contact_key: 'date:wedding', contact_value: '2015-06-20', label: 'Wedding' },
    ])
  })

  test('an existing person keeps what they have, and tells what is kept', async () => {
    const user = getTestUser()
    const person = await insertPerson(user, {
      birth_day: 1,
      birth_month: 5,
      birthday_notify_days_before: 7,
      name: 'Annie',
    })
    await insertPersonDate(user, person.id, {
      day: 20,
      kind: 'other',
      label: 'Wedding',
      month: 6,
      year: 2015,
    })
    const contact = anna([birthday('1990-04-12'), anniversary('2015-06-20')])
    const result = await linked(user, input(contact, { notify_days_before: 3, person_id: person.id }))
    expect(result).toMatchObject({ created: false, person: { id: person.id, name: 'Annie' } })
    expect(await getPerson(user, person.id)).toMatchObject({
      birth_month: 5,
      birthday_notify_days_before: 7,
      name: 'Annie',
    })
    expect(await datesOf(user, person.id)).toEqual([
      { date: [2015, 6, 20], label: 'Wedding', notify_days_before: null },
    ])
    expect((await contactLinkOf(user, person.id))?.kept).toEqual([
      { contact_date: '1990-04-12', label: 'Birthday', own_date: '--05-01' },
    ])
  })

  test('changes follow the contact, what the user changed or deleted does not', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([birthday('1990-04-12'), anniversary('2015-06-20')])))

    await syncLinkedPerson(user, person.id, anna([birthday('1990-04-13'), anniversary('2016-06-20')]), LATER)
    expect(await getPerson(user, person.id)).toMatchObject({ birth_day: 13 })
    expect(await datesOf(user, person.id)).toMatchObject([{ date: [2016, 6, 20] }])
    expect((await getContactLink(user, person.id))?.last_synced_at).toEqual(LATER)

    await updatePerson(user, person.id, { birth_day: 30 })
    const [date] = await listPersonDates(user, person.id)
    await deletePersonDate(user, person.id, date!.id)
    await syncLinkedPerson(user, person.id, anna([birthday('1990-04-14'), anniversary('2017-06-20')]), LATER)
    expect(await getPerson(user, person.id)).toMatchObject({ birth_day: 30 })
    expect(await datesOf(user, person.id)).toEqual([])
    expect((await contactLinkOf(user, person.id))?.kept).toEqual([
      { contact_date: '1990-04-14', label: 'Birthday', own_date: '1990-04-30' },
      { contact_date: '2017-06-20', label: 'Anniversary', own_date: null },
    ])

    await syncLinkedPerson(user, person.id, anna([]), LATER)
    expect(await getPerson(user, person.id)).toMatchObject({ birth_day: 30 })
    expect(await listContactDates(user, person.id)).toEqual([])
  })

  test('a contact without its dates any more takes the untouched ones along', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([birthday('1990-04-12'), anniversary('2015-06-20')])))
    await syncLinkedPerson(user, person.id, anna([]), LATER)
    expect(await getPerson(user, person.id)).toMatchObject({ birth_day: null, birth_month: null })
    expect(await datesOf(user, person.id)).toEqual([])
  })

  test('a second link of a contact or a person is refused, naming the other side', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([])))
    expect(await linkContact(user, input(anna([])))).toEqual({
      error: 'The contact is already linked to Anna Lind',
      ok: false,
    })
    expect(await linkContact(user, input(anna([], 'u2'), { person_id: person.id }))).toEqual({
      error: 'Anna Lind is already linked to the contact Anna Lind',
      ok: false,
    })
    expect(await linkContact(user, input(anna([], 'u2'), { person_id: MISSING }))).toEqual({
      error: 'Person not found',
      ok: false,
    })
    expect(await listPeople(user)).toHaveLength(1)
  })

  test('two links of one contact at once make one person', async () => {
    const user = getTestUser()
    const results = await Promise.all([
      linkContact(user, input(anna([]))),
      linkContact(user, input(anna([]))),
    ])
    expect(results.filter(({ ok }) => ok)).toHaveLength(1)
    expect(await listPeople(user)).toHaveLength(1)
  })

  test('a deleted person is not synced, and gives the contact up to a new link', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([birthday('1990-04-12')])))
    await softDeletePerson(user, person.id)
    await syncLinkedPerson(user, person.id, anna([birthday('1990-04-13')]), LATER)
    expect(await getPerson(user, person.id, { include_deleted: true })).toMatchObject({ birth_day: 12 })
    expect(await contactLinkOf(user, person.id)).toBeNull()

    const second = await linked(user, input(anna([])))
    expect(second.person.id).not.toBe(person.id)
    expect(await getContactLink(user, person.id)).toBeNull()
    expect(await listContactAddressbooks(user, 'nextcloud')).toHaveLength(1)
  })

  test('a merge leaves the link behind, and undoing it resumes the sync', async () => {
    const user = getTestUser()
    const { person } = await linked(user, input(anna([anniversary('2015-06-20')])))
    const bo = await insertPerson(user, { name: 'Bo' })
    await mergePeople(user, person.id, bo.id)
    expect(await getContactLink(user, bo.id)).toBeNull()
    expect(await datesOf(user, bo.id)).toHaveLength(1)

    await restorePerson(user, person.id)
    await syncLinkedPerson(user, person.id, anna([anniversary('2016-06-20')]), LATER)
    expect(await datesOf(user, person.id)).toMatchObject([{ date: [2016, 6, 20] }])
  })
})
