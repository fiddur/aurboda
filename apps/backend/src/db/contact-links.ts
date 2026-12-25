import type { ContactSource } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface ContactAddressbookRow {
  id: string
  /** The collection's path as the server gave it, percent-encoding included. */
  href: string
  display_name: string | null
  ctag: string | null
  last_synced_at: Date | null
  error: string | null
}

export interface ContactLinkRow {
  person_id: string
  person_name: string
  person_deleted: boolean
  source: ContactSource
  addressbook_id: string
  addressbook_href: string
  addressbook_name: string | null
  uid: string
  contact_name: string
  missing: boolean
  linked_at: Date
  last_synced_at: Date | null
}

export interface ContactDateRow {
  /** `birthday`, or `date:` and the folded label. */
  contact_key: string
  /** Null for the birthday, and for a date the user deleted. */
  date_id: string | null
  label: string | null
  /** What the contact held when it was last read. */
  contact_value: string | null
  /** What the person held when it last agreed with the contact; null when it never did. */
  synced_value: string | null
}

const LINK_SELECT = `
  SELECT l.person_id, p.name AS person_name, p.deleted_at IS NOT NULL AS person_deleted,
         b.source, l.addressbook_id, b.href AS addressbook_href, b.display_name AS addressbook_name,
         l.uid, l.contact_name, l.missing, l.linked_at, l.last_synced_at
    FROM person_contact_links l
    JOIN people p ON p.id = l.person_id
    JOIN contact_addressbooks b ON b.id = l.addressbook_id`

/** The address book's id, stored on the first link into it. */
export const upsertContactAddressbook = async (
  user: string | Queryable,
  { display_name, href, source }: { source: ContactSource; href: string; display_name: string },
): Promise<string> => {
  const result = await query<{ id: string }>(
    user,
    `INSERT INTO contact_addressbooks (source, href, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (source, href) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
    [source, href, display_name],
  )
  return result.rows[0]!.id
}

export const listContactAddressbooks = async (
  user: string,
  source: ContactSource,
): Promise<ContactAddressbookRow[]> => {
  const result = await query<ContactAddressbookRow>(
    user,
    `SELECT id, href, display_name, ctag, last_synced_at, error FROM contact_addressbooks
      WHERE source = $1 ORDER BY href`,
    [source],
  )
  return result.rows
}

/** Without a `display_name` the one stored stays. */
export const setContactAddressbookSynced = async (
  user: string,
  id: string,
  { ctag, display_name, synced_at }: { ctag?: string; display_name?: string; synced_at: Date },
): Promise<void> => {
  await query(
    user,
    `UPDATE contact_addressbooks
        SET ctag = $2, display_name = COALESCE($3, display_name), last_synced_at = $4, error = NULL
      WHERE id = $1`,
    [id, ctag ?? null, display_name ?? null, synced_at],
  )
}

export const setContactAddressbookError = async (user: string, id: string, error: string): Promise<void> => {
  await query(user, `UPDATE contact_addressbooks SET error = $2 WHERE id = $1`, [id, error])
}

/** Forgets what was read of each address book, so the next sync reads them all. */
export const resetContactAddressbookSync = async (user: string, source: ContactSource): Promise<void> => {
  await query(user, `UPDATE contact_addressbooks SET ctag = NULL, last_synced_at = NULL WHERE source = $1`, [
    source,
  ])
}

/** Deletes the address books of a source and every link into them; people and their dates stay. */
export const deleteContactAddressbooks = async (user: string, source: ContactSource): Promise<void> => {
  await query(user, `DELETE FROM contact_addressbooks WHERE source = $1`, [source])
}

/** Every link of a source, those of deleted people included. */
export const listContactLinks = async (user: string, source: ContactSource): Promise<ContactLinkRow[]> => {
  const result = await query<ContactLinkRow>(
    user,
    `${LINK_SELECT} WHERE b.source = $1 ORDER BY b.href, l.uid`,
    [source],
  )
  return result.rows
}

/** `for_update` locks the link until the end of the transaction. */
export const getContactLink = async (
  user: string | Queryable,
  personId: string,
  options: { for_update?: boolean } = {},
): Promise<ContactLinkRow | null> => {
  const result = await query<ContactLinkRow>(
    user,
    `${LINK_SELECT} WHERE l.person_id = $1 ${options.for_update ? 'FOR UPDATE OF l' : ''}`,
    [personId],
  )
  return result.rows[0] ?? null
}

export const getContactLinkByContact = async (
  user: string | Queryable,
  { href, source, uid }: { source: ContactSource; href: string; uid: string },
): Promise<ContactLinkRow | null> => {
  const result = await query<ContactLinkRow>(
    user,
    `${LINK_SELECT} WHERE b.source = $1 AND b.href = $2 AND l.uid = $3`,
    [source, href, uid],
  )
  return result.rows[0] ?? null
}

export const insertContactLink = async (
  user: string | Queryable,
  {
    addressbook_id,
    contact_name,
    person_id,
    uid,
  }: Pick<ContactLinkRow, 'addressbook_id' | 'contact_name' | 'person_id' | 'uid'>,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO person_contact_links (person_id, addressbook_id, uid, contact_name) VALUES ($1, $2, $3, $4)`,
    [person_id, addressbook_id, uid, contact_name],
  )
}

export const setContactLinkSeen = async (
  user: string | Queryable,
  personId: string,
  { contact_name, synced_at }: { contact_name: string; synced_at: Date },
): Promise<void> => {
  await query(
    user,
    `UPDATE person_contact_links SET contact_name = $2, last_synced_at = $3, missing = false
      WHERE person_id = $1`,
    [personId, contact_name, synced_at],
  )
}

export const setContactLinkMissing = async (user: string, personId: string): Promise<void> => {
  await query(user, `UPDATE person_contact_links SET missing = true WHERE person_id = $1`, [personId])
}

/** False when the person has no link. The person and their dates stay. */
export const deleteContactLink = async (user: string | Queryable, personId: string): Promise<boolean> => {
  const result = await query(user, `DELETE FROM person_contact_links WHERE person_id = $1`, [personId])
  return (result.rowCount ?? 0) > 0
}

export const listContactDates = async (
  user: string | Queryable,
  personId: string,
): Promise<ContactDateRow[]> => {
  const result = await query<ContactDateRow>(
    user,
    `SELECT contact_key, date_id, label, contact_value, synced_value FROM person_contact_dates
      WHERE person_id = $1 ORDER BY contact_key`,
    [personId],
  )
  return result.rows
}

/** Makes these the contact dates of a linked person. Call it in a transaction. */
export const replaceContactDates = async (
  tx: Queryable,
  personId: string,
  rows: ContactDateRow[],
): Promise<void> => {
  await query(tx, `DELETE FROM person_contact_dates WHERE person_id = $1`, [personId])
  for (const { contact_key, contact_value, date_id, label, synced_value } of rows) {
    await query(
      tx,
      `INSERT INTO person_contact_dates (person_id, contact_key, date_id, label, contact_value, synced_value)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [personId, contact_key, date_id, label, contact_value, synced_value],
    )
  }
}
