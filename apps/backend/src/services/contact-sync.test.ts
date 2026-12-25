import type { ContactDate } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { ContactDateRow } from '../db/index.ts'

import { type ContactSyncInput, keptDates, type OwnDate, planContactSync } from './contact-sync.ts'

const birthday = (date: string): ContactDate => ({
  date,
  key: 'birthday',
  kind: 'birthday',
  label: 'Birthday',
})

const anniversary = (date: string, key = 'date:anniversary'): ContactDate => ({
  date,
  key,
  kind: 'anniversary',
  label: 'Anniversary',
})

const own = (
  id: string,
  year: number | null,
  month: number,
  day: number,
  label = 'Anniversary',
): OwnDate => ({ day, id, label, month, year })

const birthdayRow = (contact_value: string, synced_value: string | null): ContactDateRow => ({
  contact_key: 'birthday',
  contact_value,
  date_id: null,
  label: 'Birthday',
  synced_value,
})

const dateRow = (
  contact_value: string,
  synced_value: string | null,
  date_id: string | null = 'd1',
): ContactDateRow => ({
  contact_key: 'date:anniversary',
  contact_value,
  date_id,
  label: 'Anniversary',
  synced_value,
})

const plan = (input: Partial<ContactSyncInput>) =>
  planContactSync({
    birthday: null,
    birthday_notify_days_before: null,
    contact: [],
    dates: [],
    notify_days_before: null,
    recorded: [],
    ...input,
  })

describe('a birthday seen for the first time', () => {
  test('is written when the person has none, with the reminder asked for', () => {
    const contact = [birthday('1990-04-12')]
    expect(plan({ contact })).toEqual({
      operations: [{ date: '1990-04-12', type: 'set_birthday' }],
      recorded: [birthdayRow('1990-04-12', '1990-04-12')],
    })
    expect(plan({ contact, notify_days_before: 0 }).operations).toEqual([
      { date: '1990-04-12', notify_days_before: 0, type: 'set_birthday' },
    ])
  })

  test('leaves a reminder that is there', () => {
    const { operations } = plan({
      birthday_notify_days_before: 7,
      contact: [birthday('1990-04-12')],
      notify_days_before: 3,
    })
    expect(operations).toEqual([{ date: '1990-04-12', type: 'set_birthday' }])
  })

  test('is adopted when it is the same, and never gets a reminder', () => {
    expect(
      plan({ birthday: '1990-04-12', contact: [birthday('1990-04-12')], notify_days_before: 3 }),
    ).toEqual({ operations: [], recorded: [birthdayRow('1990-04-12', '1990-04-12')] })
  })

  test.each(['1991-04-12', '--04-12'])('leaves another one, %s', (mine) => {
    expect(plan({ birthday: mine, contact: [birthday('1990-04-12')] })).toEqual({
      operations: [],
      recorded: [birthdayRow('1990-04-12', null)],
    })
  })
})

describe('a date seen for the first time', () => {
  const contact = [anniversary('2015-06-20')]

  test('is added with the reminder asked for', () => {
    expect(plan({ contact, dates: [own('d9', 2015, 6, 21)], notify_days_before: 3 })).toEqual({
      operations: [
        {
          contact_key: 'date:anniversary',
          date: '2015-06-20',
          kind: 'anniversary',
          label: 'Anniversary',
          notify_days_before: 3,
          type: 'insert_date',
        },
      ],
      recorded: [dateRow('2015-06-20', '2015-06-20', null)],
    })
  })

  test('is adopted when the person has it', () => {
    expect(plan({ contact, dates: [own('d1', 2015, 6, 20)] })).toEqual({
      operations: [],
      recorded: [dateRow('2015-06-20', '2015-06-20')],
    })
  })

  test("is the same date without a year, which stays the user's", () => {
    const dates = [own('d1', null, 6, 20)]
    const first = plan({ contact, dates })
    expect(first).toEqual({ operations: [], recorded: [dateRow('2015-06-20', null)] })
    expect(plan({ contact, dates, recorded: first.recorded })).toEqual(first)

    const dated = [own('d1', 2015, 6, 20)]
    expect(plan({ contact: [anniversary('--06-20')], dates: dated })).toEqual({
      operations: [],
      recorded: [dateRow('--06-20', null)],
    })
  })

  test('prefers an equal date, and adopts each once', () => {
    const { operations, recorded } = plan({
      contact: [anniversary('--06-20'), anniversary('2015-06-20', 'date:anniversary#2')],
      dates: [own('d1', 2015, 6, 20)],
    })
    expect(recorded.map(({ contact_key, date_id }) => [contact_key, date_id])).toEqual([
      ['date:anniversary', null],
      ['date:anniversary#2', 'd1'],
    ])
    expect(operations).toMatchObject([{ contact_key: 'date:anniversary', type: 'insert_date' }])
  })

  test('does not adopt a date that follows another key of the contact', () => {
    const { operations } = plan({
      contact: [anniversary('2015-06-20'), anniversary('2015-06-20', 'date:wedding')],
      dates: [own('d1', 2015, 6, 20)],
      recorded: [dateRow('2015-06-20', '2015-06-20')],
    })
    expect(operations).toMatchObject([{ contact_key: 'date:wedding', type: 'insert_date' }])
  })
})

describe('a birthday that follows the contact', () => {
  const recorded = [birthdayRow('1990-04-12', '1990-04-12')]

  test('is left as it is when nothing changed', () => {
    expect(plan({ birthday: '1990-04-12', contact: [birthday('1990-04-12')], recorded })).toEqual({
      operations: [],
      recorded,
    })
  })

  test('changes with the contact, without touching the reminder', () => {
    expect(
      plan({
        birthday: '1990-04-12',
        contact: [birthday('1990-04-13')],
        notify_days_before: 3,
        recorded,
      }),
    ).toEqual({
      operations: [{ date: '1990-04-13', type: 'set_birthday' }],
      recorded: [birthdayRow('1990-04-13', '1990-04-13')],
    })
  })

  test('is cleared when the contact has none any more', () => {
    expect(plan({ birthday: '1990-04-12', recorded })).toEqual({
      operations: [{ date: null, type: 'set_birthday' }],
      recorded: [],
    })
  })
})

describe('a birthday the user changed or cleared', () => {
  const recorded = [birthdayRow('1990-04-12', '1990-04-12')]

  test.each(['1990-05-01', null])('stands: %s', (mine) => {
    expect(plan({ birthday: mine, contact: [birthday('1990-04-13')], recorded })).toEqual({
      operations: [],
      recorded: [birthdayRow('1990-04-13', '1990-04-12')],
    })
  })

  test("is the person's own once the contact has none", () => {
    expect(plan({ birthday: '1990-05-01', recorded })).toEqual({ operations: [], recorded: [] })
  })

  test('stays cleared when it never agreed with the contact', () => {
    const never = [birthdayRow('1990-04-12', null)]
    expect(plan({ birthday: null, contact: [birthday('1990-04-12')], recorded: never })).toEqual({
      operations: [],
      recorded: never,
    })
  })

  test("follows again once it is set to the contact's value", () => {
    const edited = [birthdayRow('1990-04-13', '1990-04-12')]
    expect(plan({ birthday: '1990-04-13', contact: [birthday('1990-04-13')], recorded: edited })).toEqual({
      operations: [],
      recorded: [birthdayRow('1990-04-13', '1990-04-13')],
    })
  })

  test('follows again also when the contact changed before that was recorded', () => {
    const edited = [birthdayRow('1990-04-13', '1990-04-12')]
    expect(
      plan({ birthday: '1990-04-13', contact: [birthday('1990-04-14')], recorded: edited }).operations,
    ).toEqual([{ date: '1990-04-14', type: 'set_birthday' }])
  })
})

describe('a linked date', () => {
  const recorded = [dateRow('2015-06-20', '2015-06-20')]
  const dates = [own('d1', 2015, 6, 20)]

  test('changes with the contact', () => {
    expect(plan({ contact: [anniversary('2016-06-20')], dates, recorded })).toEqual({
      operations: [{ date: '2016-06-20', id: 'd1', type: 'update_date' }],
      recorded: [dateRow('2016-06-20', '2016-06-20')],
    })
  })

  test('is deleted when the contact has it no more', () => {
    expect(plan({ dates, recorded })).toEqual({
      operations: [{ id: 'd1', type: 'delete_date' }],
      recorded: [],
    })
  })

  test('stands when the user changed it, and is theirs when the contact has it no more', () => {
    const changed = [own('d1', 2014, 6, 20)]
    expect(plan({ contact: [anniversary('2016-06-20')], dates: changed, recorded })).toEqual({
      operations: [],
      recorded: [dateRow('2016-06-20', '2015-06-20')],
    })
    expect(plan({ dates: changed, recorded })).toEqual({ operations: [], recorded: [] })
  })

  test('does not come back when the user deleted it', () => {
    const tombstone = [dateRow('2015-06-20', '2015-06-20', null)]
    expect(plan({ contact: [anniversary('2016-06-20')], recorded: tombstone })).toEqual({
      operations: [],
      recorded: [dateRow('2016-06-20', '2015-06-20', null)],
    })
    expect(plan({ recorded: tombstone })).toEqual({ operations: [], recorded: [] })
  })

  test('is left alone while it is on the person this one was merged into', () => {
    expect(plan({ contact: [anniversary('2016-06-20')], recorded }).operations).toEqual([])
  })
})

describe('a date whose label is renamed in the contact', () => {
  const recorded = [dateRow('2015-06-20', '2015-06-20')]
  const wedding: ContactDate = { date: '2015-06-20', key: 'date:wedding', kind: 'other', label: 'Wedding' }
  const weddingRow = (synced_value: string | null): ContactDateRow => ({
    contact_key: 'date:wedding',
    contact_value: '2015-06-20',
    date_id: 'd1',
    label: 'Wedding',
    synced_value,
  })

  test('stays the same date, and takes the new label', () => {
    expect(plan({ contact: [wedding], dates: [own('d1', 2015, 6, 20)], recorded })).toEqual({
      operations: [{ id: 'd1', label: 'Wedding', type: 'update_date' }],
      recorded: [weddingRow('2015-06-20')],
    })
  })

  test('keeps a label the user gave it', () => {
    expect(plan({ contact: [wedding], dates: [own('d1', 2015, 6, 20, 'Our day')], recorded })).toEqual({
      operations: [],
      recorded: [weddingRow('2015-06-20')],
    })
  })

  test('is not added beside the one the user changed', () => {
    expect(plan({ contact: [wedding], dates: [own('d1', 2014, 6, 20)], recorded })).toEqual({
      operations: [{ id: 'd1', label: 'Wedding', type: 'update_date' }],
      recorded: [weddingRow('2015-06-20')],
    })
  })

  test('is one date gone and one added when its day changed as well', () => {
    const { operations } = plan({
      contact: [{ ...wedding, date: '2016-06-20' }],
      dates: [own('d1', 2015, 6, 20)],
      recorded,
    })
    expect(operations).toMatchObject([
      { id: 'd1', type: 'delete_date' },
      { contact_key: 'date:wedding', date: '2016-06-20', type: 'insert_date' },
    ])
  })

  test('takes a label that only changed its case', () => {
    const { operations } = plan({
      contact: [{ ...anniversary('2015-06-20'), label: 'ANNIVERSARY' }],
      dates: [own('d1', 2015, 6, 20)],
      recorded,
    })
    expect(operations).toEqual([{ id: 'd1', label: 'ANNIVERSARY', type: 'update_date' }])
  })
})

test('two dates under one label stay themselves when one moves past the other', () => {
  const second = { ...dateRow('2010-06-15', '2010-06-15', 'd2'), contact_key: 'date:anniversary#2' }
  expect(
    plan({
      contact: [anniversary('2010-06-15'), anniversary('2015-09-01', 'date:anniversary#2')],
      dates: [own('d1', 2001, 9, 1), own('d2', 2010, 6, 15)],
      recorded: [dateRow('2001-09-01', '2001-09-01'), second],
    }),
  ).toEqual({
    operations: [{ date: '2015-09-01', id: 'd1', type: 'update_date' }],
    recorded: [
      { ...dateRow('2015-09-01', '2015-09-01'), contact_key: 'date:anniversary#2' },
      dateRow('2010-06-15', '2010-06-15', 'd2'),
    ],
  })
})

test('keptDates tells where the own value differs from the contact', () => {
  expect(
    keptDates({
      birthday: '1990-05-01',
      dates: [own('d1', 2015, 6, 20)],
      recorded: [
        birthdayRow('1990-04-12', '1990-04-12'),
        dateRow('2015-06-20', '2015-06-20'),
        { ...dateRow('2019-03-02', '2019-03-02', null), contact_key: 'date:first met', label: 'First met' },
      ],
    }),
  ).toEqual([
    { contact_date: '1990-04-12', label: 'Birthday', own_date: '1990-05-01' },
    { contact_date: '2019-03-02', label: 'First met', own_date: null },
  ])
})
