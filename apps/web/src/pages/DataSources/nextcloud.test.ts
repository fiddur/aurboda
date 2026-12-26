import type { NextcloudCalendar, NextcloudContact } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  contactDatesText,
  contactKey,
  contactTarget,
  differingName,
  failureText,
  folderBreadcrumbs,
  folderLabel,
  linkBodies,
  linkedText,
  LOGIN_POLL_INTERVAL_MS,
  loginPollInterval,
  parentFolder,
  selectionChanged,
  shownContacts,
  storedSelection,
  waitingLogin,
  withToggled,
} from './nextcloud'

const calendar = (href: string, overrides: Partial<NextcloudCalendar> = {}): NextcloudCalendar => ({
  display_name: href,
  href,
  selected: false,
  ...overrides,
})

describe('loginPollInterval', () => {
  test('polls before the first answer and while pending, and stops on any other', () => {
    expect(loginPollInterval(undefined)).toBe(LOGIN_POLL_INTERVAL_MS)
    expect(loginPollInterval({ connected: false, status: 'pending', success: true })).toBe(
      LOGIN_POLL_INTERVAL_MS,
    )
    for (const status of ['connected', 'expired', 'not_started'] as const) {
      expect(loginPollInterval({ connected: true, status, success: true })).toBe(false)
    }
  })
})

describe('waitingLogin', () => {
  const found = { expires_at: 'then', login_url: 'https://cloud.example.org/a' }
  const started = { expires_at: 'then', login_url: 'https://cloud.example.org/b' }

  test('resumes one found on load, and prefers the one started here', () => {
    expect(waitingLogin({ cancelled: null, pending: undefined, started: null })).toBeNull()
    expect(waitingLogin({ cancelled: null, pending: found, started: null })).toBe(found)
    expect(waitingLogin({ cancelled: null, pending: found, started })).toBe(started)
  })

  test('leaves a cancelled one alone, but not one started after it', () => {
    expect(waitingLogin({ cancelled: found.login_url, pending: found, started: null })).toBeNull()
    expect(waitingLogin({ cancelled: found.login_url, pending: found, started })).toBe(started)
  })
})

describe('the selection', () => {
  const home = calendar('/home/', { selected: true })
  const work = calendar('/work/')
  const gone = calendar('/gone/', { missing: true, selected: true })

  test('starts as stored, without one that is gone from Nextcloud', () => {
    expect(storedSelection([home, work, gone])).toEqual(['/home/'])
  })

  test('toggles one calendar', () => {
    expect(withToggled(['/home/'], '/work/')).toEqual(['/home/', '/work/'])
    expect(withToggled(['/home/', '/work/'], '/home/')).toEqual(['/work/'])
  })

  test('has changed when saving it would change what is synced', () => {
    expect(selectionChanged([home, work], ['/home/'])).toBe(false)
    expect(selectionChanged([home, work], ['/work/'])).toBe(true)
    expect(selectionChanged([home, work], [])).toBe(true)
    expect(selectionChanged([home, gone], ['/home/'])).toBe(true)
  })
})

test('the name in Aurboda is only told when it differs', () => {
  expect(differingName(calendar('Home', { name: 'Home' }))).toBeNull()
  expect(differingName(calendar('Home', { name: 'Home (Nextcloud)' }))).toBe('Home (Nextcloud)')
  expect(differingName(calendar('Home'))).toBeNull()
})

describe('the contacts', () => {
  const contact = (
    uid: string,
    name: string,
    overrides: Partial<NextcloudContact> = {},
  ): NextcloudContact => ({
    addressbook_href: '/contacts/',
    addressbook_name: 'Contacts',
    dates: [{ date: '1990-04-12', key: 'birthday', kind: 'birthday', label: 'Birthday' }],
    name,
    uid,
    ...overrides,
  })
  const erik = contact('u1', 'Érik Åström', { suggested_person: { id: 'p-erik', name: 'Erik' } })
  const bo = contact('u2', 'Bo', { dates: [] })
  const cy = contact('u3', 'Cy', { person: { id: 'p-cy', name: 'Cy' } })

  test('are found by name whatever the accents, and by default only with dates', () => {
    const names = (query: string, onlyWithDates: boolean) =>
      shownContacts([erik, bo, cy], { onlyWithDates, query }).map(({ name }) => name)
    expect(names('', true)).toEqual(['Érik Åström', 'Cy'])
    expect(names('', false)).toEqual(['Érik Åström', 'Bo', 'Cy'])
    expect(names(' ASTR', false)).toEqual(['Érik Åström'])
  })

  test('tell their dates in words, with and without a year', () => {
    const dates = [
      { date: '--07-04', key: 'birthday', kind: 'birthday' as const, label: 'Birthday' },
      { date: '2019-03-02', key: 'date:first met', kind: 'other' as const, label: 'First met' },
    ]
    expect(contactDatesText({ dates })).toBe('Birthday 4 July · First met 2 March 2019')
    expect(contactDatesText(bo)).toBe('')
  })

  test('go to the person suggested unless the user chose otherwise', () => {
    expect(contactTarget(erik, {})).toBe('p-erik')
    expect(contactTarget(bo, {})).toBeNull()
    expect(contactTarget(erik, { [contactKey(erik)]: null })).toBeNull()
    expect(contactTarget(bo, { [contactKey(bo)]: 'p-bosse' })).toBe('p-bosse')
  })

  test('are sent when ticked and not linked, at most 200 at a time', () => {
    const ticked = [erik, bo, cy].map(contactKey)
    expect(linkBodies([erik, bo, cy], ticked, {}, 3)).toEqual([
      {
        contacts: [
          { addressbook_href: '/contacts/', person_id: 'p-erik', uid: 'u1' },
          { addressbook_href: '/contacts/', uid: 'u2' },
        ],
        notify_days_before: 3,
      },
    ])
    expect(linkBodies([erik], [], {}, null)).toEqual([])

    const many = Array.from({ length: 201 }, (_, i) => contact(`m${i}`, `M${i}`))
    expect(linkBodies(many, many.map(contactKey), {}, null).map(({ contacts }) => contacts.length)).toEqual([
      200, 1,
    ])
  })

  test('the outcome counts who was added and linked, and names each failure', () => {
    const linked = (created: boolean) => ({
      addressbook_href: '/contacts/',
      created,
      person: { id: 'p', name: 'P' },
      uid: 'u',
    })
    expect(linkedText([linked(true), linked(true), linked(false)])).toBe(
      '2 people added, 1 linked to a person you had.',
    )
    expect(linkedText([linked(true)])).toBe('1 person added.')
    expect(linkedText([linked(false), linked(false)])).toBe('2 linked to people you had.')
    expect(linkedText([])).toBe('No contacts were linked.')
    const failure = { addressbook_href: '/contacts/', error: 'Person not found', uid: 'u2' }
    expect(failureText(failure, [erik, bo])).toBe('Bo: Person not found')
    expect(failureText(failure, [])).toBe('u2: Person not found')
  })
})

describe('folders', () => {
  test('are named by their path, and the top as all files', () => {
    expect(folderLabel('/')).toBe('All files')
    expect(folderLabel('/Sport/Rides')).toBe('/Sport/Rides')
  })

  test('have a way back to the top', () => {
    expect(folderBreadcrumbs('/')).toEqual([{ name: 'All files', path: '/' }])
    expect(folderBreadcrumbs('/Sport/2026 år')).toEqual([
      { name: 'All files', path: '/' },
      { name: 'Sport', path: '/Sport' },
      { name: '2026 år', path: '/Sport/2026 år' },
    ])
    expect(parentFolder('/Sport/Rides')).toBe('/Sport')
    expect(parentFolder('/Sport')).toBe('/')
    expect(parentFolder('/')).toBe('/')
  })
})
