/**
 * Carries the dates of a contact to the person it is linked to, one way. What the person held when the
 * two last agreed is recorded per date, so a date the user changed, cleared or deleted is told from one
 * that follows the contact, and left alone.
 */
import {
  type ContactDate,
  type ContactSource,
  formatBirthDate,
  type KeptContactDate,
  type MonthDayYear,
  parseBirthDate,
  type PersonContactLink,
  type PersonDateKind,
} from '@aurboda/api-spec'

import {
  type ContactDateRow,
  deleteContactLink,
  deletePersonDate,
  getContactLink,
  getContactLinkByContact,
  getPerson,
  insertContactLink,
  insertPerson,
  insertPersonDate,
  listContactDates,
  listPersonDates,
  type PersonDateRecord,
  type PersonRecord,
  type Queryable,
  replaceContactDates,
  setContactLinkSeen,
  updatePerson,
  updatePersonDate,
  upsertContactAddressbook,
  withUserTransaction,
} from '../db/index.ts'
import { isUniqueViolation } from '../db/pg-errors.ts'
import { BIRTHDAY_KEY, type Contact } from '../integrations/carddav/vcard.ts'

export type OwnDate = Pick<PersonDateRecord, 'day' | 'id' | 'label' | 'month' | 'year'>

export interface ContactSyncInput {
  /** What the contact holds now. */
  contact: ContactDate[]
  /** What was recorded at the last sync. */
  recorded: ContactDateRow[]
  birthday: string | null
  birthday_notify_days_before: number | null
  dates: OwnDate[]
  /** The reminder for what this sync writes for the first time. */
  notify_days_before: number | null
}

export type ContactSyncOperation =
  | { type: 'set_birthday'; date: string | null; notify_days_before?: number }
  | {
      type: 'insert_date'
      contact_key: string
      date: string
      kind: PersonDateKind
      label: string
      notify_days_before: number | null
    }
  | { type: 'update_date'; id: string; date?: string; label?: string }
  | { type: 'delete_date'; id: string }

export interface ContactSyncPlan {
  operations: ContactSyncOperation[]
  /** The rows to record. That of an `insert_date` has no `date_id` yet. */
  recorded: ContactDateRow[]
}

interface Own {
  value: string | null
  /** Null for the birthday, which has none of its own. */
  label: string | null
}

const ownOf = ({ birthday, dates }: Pick<ContactSyncInput, 'birthday' | 'dates'>) => {
  const byId = new Map(dates.map((date) => [date.id, date]))
  return ({ contact_key, date_id }: Pick<ContactDateRow, 'contact_key' | 'date_id'>): Own => {
    if (contact_key === BIRTHDAY_KEY) return { label: null, value: birthday }
    const date = date_id === null ? undefined : byId.get(date_id)
    return date ? { label: date.label, value: formatBirthDate(date) } : { label: null, value: null }
  }
}

const isSameDay = (own: OwnDate, contact: MonthDayYear): boolean =>
  own.month === contact.month &&
  own.day === contact.day &&
  (own.year === null || contact.year === null || own.year === contact.year)

/** The person's own dates that new contact dates already are, by contact key: equal ones first. */
const adopted = (fresh: ContactDate[], candidates: OwnDate[]): Map<string, OwnDate> => {
  const found = new Map<string, OwnDate>()
  const taken = new Set<string>()
  const claim = (matches: (own: OwnDate, contact: ContactDate) => boolean) => {
    for (const contact of fresh) {
      if (found.has(contact.key)) continue
      const own = candidates.find((candidate) => !taken.has(candidate.id) && matches(candidate, contact))
      if (!own) continue
      found.set(contact.key, own)
      taken.add(own.id)
    }
  }
  claim((own, { date }) => formatBirthDate(own) === date)
  claim((own, { date }) => {
    const parsed = parseBirthDate(date)
    return parsed !== null && isSameDay(own, parsed)
  })
  return found
}

type Step = { operation?: ContactSyncOperation; row?: ContactDateRow }

const newBirthday = ({ date, key, label }: ContactDate, input: ContactSyncInput): Step => {
  const row = { contact_key: key, contact_value: date, date_id: null, label }
  if (input.birthday !== null) {
    return { row: { ...row, synced_value: input.birthday === date ? date : null } }
  }
  const reminder =
    input.birthday_notify_days_before === null && input.notify_days_before !== null
      ? { notify_days_before: input.notify_days_before }
      : {}
  return { operation: { date, type: 'set_birthday', ...reminder }, row: { ...row, synced_value: date } }
}

const newDate = (
  { date, key, kind, label }: ContactDate,
  own: OwnDate | undefined,
  notify_days_before: number | null,
): Step => {
  const row = { contact_key: key, contact_value: date, label }
  if (own) {
    // One that differs in the year only is the same date, but the user's value of it.
    return { row: { ...row, date_id: own.id, synced_value: formatBirthDate(own) === date ? date : null } }
  }
  return {
    operation: { contact_key: key, date, kind, label, notify_days_before, type: 'insert_date' },
    row: { ...row, date_id: null, synced_value: date },
  }
}

const removalOf = (row: ContactDateRow): ContactSyncOperation | undefined => {
  if (row.contact_key === BIRTHDAY_KEY) return { date: null, type: 'set_birthday' }
  return row.date_id === null ? undefined : { id: row.date_id, type: 'delete_date' }
}

const changeOf = (
  row: ContactDateRow,
  change: { date?: string; label?: string },
): ContactSyncOperation | undefined => {
  if (row.contact_key === BIRTHDAY_KEY) {
    return change.date === undefined ? undefined : { date: change.date, type: 'set_birthday' }
  }
  if (row.date_id === null || Object.keys(change).length === 0) return undefined
  return { ...change, id: row.date_id, type: 'update_date' }
}

/**
 * A date the user set to what the contact last held agrees with it as well, also while an unchanged
 * address book kept the sync from recording that.
 */
const followsContact = (row: ContactDateRow, own: string | null): boolean =>
  own !== null && (own === row.synced_value || own === row.contact_value)

const knownDate = (row: ContactDateRow, own: Own, contact: ContactDate | undefined): Step => {
  const follows = followsContact(row, own.value)
  if (!contact) return follows ? { operation: removalOf(row) } : {}
  const { date, key, label } = contact
  const seen = { ...row, contact_key: key, contact_value: date, label }
  const agrees = follows || own.value === date
  return {
    operation: changeOf(row, {
      ...(agrees && own.value !== date && { date }),
      // A label the user gave the date is theirs; one that is still the contact's follows a rename.
      ...(own.label !== null && own.label === row.label && label !== row.label && { label }),
    }),
    row: agrees ? { ...seen, synced_value: date } : seen,
  }
}

/** `date:met#2` is the second date under the label of `date:met`. */
const labelOfKey = (key: string): string => key.replace(/#\d+$/, '')

/**
 * Which contact date each recorded one is now. By its value before its key, so that a date whose label
 * was renamed, or that another date under its label moved to another number, stays the person's same
 * date, reminder included, rather than being deleted and added anew.
 */
const paired = (recorded: ContactDateRow[], contact: ContactDate[]): Map<ContactDateRow, ContactDate> => {
  const pairs = new Map<ContactDateRow, ContactDate>()
  const taken = new Set<ContactDate>()
  const claim = (matches: (row: ContactDateRow, date: ContactDate) => boolean) => {
    for (const row of recorded) {
      if (pairs.has(row)) continue
      const date = contact.find((candidate) => !taken.has(candidate) && matches(row, candidate))
      if (!date) continue
      pairs.set(row, date)
      taken.add(date)
    }
  }
  const labelled = (row: ContactDateRow, date: ContactDate) =>
    row.contact_key !== BIRTHDAY_KEY && date.key !== BIRTHDAY_KEY
  claim((row, date) => row.contact_key === date.key && row.contact_value === date.date)
  claim((row, date) => labelled(row, date) && row.contact_value === date.date)
  claim((row, date) => row.contact_key === date.key)
  claim((row, date) => labelled(row, date) && labelOfKey(row.contact_key) === labelOfKey(date.key))
  return pairs
}

export const planContactSync = (input: ContactSyncInput): ContactSyncPlan => {
  const { contact, dates, notify_days_before, recorded } = input
  const own = ownOf(input)
  const pairs = paired(recorded, contact)
  const known = new Set(pairs.values())
  const linkedDates = new Set(recorded.map(({ date_id }) => date_id))
  const fresh = contact.filter((date) => !known.has(date))
  const existing = adopted(
    fresh.filter(({ key }) => key !== BIRTHDAY_KEY),
    dates.filter(({ id }) => !linkedDates.has(id)),
  )
  const steps = [
    ...recorded.map((row) => knownDate(row, own(row), pairs.get(row))),
    ...fresh.map((date) =>
      date.key === BIRTHDAY_KEY
        ? newBirthday(date, input)
        : newDate(date, existing.get(date.key), notify_days_before),
    ),
  ]
  return {
    operations: steps.flatMap(({ operation }) => operation ?? []),
    recorded: steps.flatMap(({ row }) => row ?? []),
  }
}

/** The dates where the person's own value stands against a different one in the contact. */
export const keptDates = ({
  birthday,
  dates,
  recorded,
}: Pick<ContactSyncInput, 'birthday' | 'dates' | 'recorded'>): KeptContactDate[] => {
  const own = ownOf({ birthday, dates })
  return recorded.flatMap((row) => {
    const own_date = own(row).value
    return row.contact_value === null || own_date === row.contact_value
      ? []
      : [{ contact_date: row.contact_value, label: row.label ?? 'Date', own_date }]
  })
}

export const birthdayOf = ({
  birth_day,
  birth_month,
  birth_year,
}: Pick<PersonRecord, 'birth_day' | 'birth_month' | 'birth_year'>): string | null =>
  birth_month === null || birth_day === null
    ? null
    : formatBirthDate({ day: birth_day, month: birth_month, year: birth_year })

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

const partsOf = (date: string): MonthDayYear => {
  const parts = parseBirthDate(date)
  if (!parts) throw new Error('A contact date is not a real date')
  return parts
}

/** Applies one operation; the id of the date when it made one. */
const applyOperation = async (
  tx: Queryable,
  personId: string,
  operation: ContactSyncOperation,
): Promise<string | null> => {
  switch (operation.type) {
    case 'set_birthday': {
      const parts = operation.date === null ? null : partsOf(operation.date)
      await updatePerson(tx, personId, {
        birth_day: parts?.day ?? null,
        birth_month: parts?.month ?? null,
        birth_year: parts?.year ?? null,
        birthday_notify_days_before: operation.notify_days_before,
      })
      return null
    }
    case 'insert_date': {
      const { date, kind, label, notify_days_before } = operation
      return (await insertPersonDate(tx, personId, { ...partsOf(date), kind, label, notify_days_before })).id
    }
    case 'update_date':
      await updatePersonDate(tx, personId, operation.id, {
        ...(operation.date !== undefined && partsOf(operation.date)),
        label: operation.label,
      })
      return null
    case 'delete_date':
      await deletePersonDate(tx, personId, operation.id)
      return null
  }
}

/** Brings a linked person, locked by the caller, up to the contact. */
const applyContact = async (
  tx: Queryable,
  person: PersonRecord,
  contact: Contact,
  { notify_days_before, now }: { notify_days_before: number | null; now: Date },
): Promise<void> => {
  const dates = await listPersonDates(tx, person.id, { for_update: true })
  const plan = planContactSync({
    birthday: birthdayOf(person),
    birthday_notify_days_before: person.birthday_notify_days_before,
    contact: contact.dates,
    dates,
    notify_days_before,
    recorded: await listContactDates(tx, person.id),
  })
  const inserted = new Map<string, string | null>()
  for (const operation of plan.operations) {
    const id = await applyOperation(tx, person.id, operation)
    if (operation.type === 'insert_date') inserted.set(operation.contact_key, id)
  }
  await replaceContactDates(
    tx,
    person.id,
    plan.recorded.map((row) => ({ ...row, date_id: inserted.get(row.contact_key) ?? row.date_id })),
  )
  await setContactLinkSeen(tx, person.id, { contact_name: contact.name, synced_at: now })
}

/** Does nothing for a person who was deleted or unlinked meanwhile. */
export const syncLinkedPerson = (
  user: string,
  personId: string,
  contact: Contact,
  now: Date,
): Promise<void> =>
  withUserTransaction(user, async (tx) => {
    const person = await getPerson(tx, personId, { for_update: true })
    if (!person || !(await getContactLink(tx, personId, { for_update: true }))) return
    await applyContact(tx, person, contact, { notify_days_before: null, now })
  })

export interface LinkContactInput {
  addressbook: { source: ContactSource; href: string; display_name: string }
  contact: Contact
  /** Absent for a new person with the contact's name. */
  person_id?: string
  notify_days_before: number | null
  now: Date
}

export type LinkContactResult =
  | { ok: true; person: { id: string; name: string }; created: boolean }
  | { ok: false; error: string }

const linkIn = async (
  tx: Queryable,
  { addressbook, contact, notify_days_before, now, person_id }: LinkContactInput,
): Promise<LinkContactResult> => {
  const chosen = person_id ? await getPerson(tx, person_id, { for_update: true }) : null
  if (person_id && !chosen) return { error: 'Person not found', ok: false }
  const { display_name: _name, ...book } = addressbook
  const holder = await getContactLinkByContact(tx, { ...book, uid: contact.uid })
  if (holder && !holder.person_deleted) {
    return { error: `The contact is already linked to ${holder.person_name}`, ok: false }
  }
  const other = chosen && (await getContactLink(tx, chosen.id))
  if (other) {
    return { error: `${chosen.name} is already linked to the contact ${other.contact_name}`, ok: false }
  }
  if (holder) await deleteContactLink(tx, holder.person_id)
  const person = chosen ?? (await insertPerson(tx, { name: contact.name }))
  await insertContactLink(tx, {
    addressbook_id: await upsertContactAddressbook(tx, addressbook),
    contact_name: contact.name,
    person_id: person.id,
    uid: contact.uid,
  })
  await applyContact(tx, person, contact, { notify_days_before, now })
  return { created: chosen === null, ok: true, person: { id: person.id, name: person.name } }
}

/**
 * Links a contact to a person, or to a new one, and brings the contact's dates over. A link held by a
 * deleted person is taken over; one of a live person, or a person with a link, is refused.
 */
export const linkContact = async (user: string, input: LinkContactInput): Promise<LinkContactResult> => {
  try {
    return await withUserTransaction(user, (tx) => linkIn(tx, input))
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    return { error: 'The contact or the person was linked meanwhile', ok: false }
  }
}
