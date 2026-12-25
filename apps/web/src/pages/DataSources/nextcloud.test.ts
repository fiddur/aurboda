import type { NextcloudCalendar } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  differingName,
  LOGIN_POLL_INTERVAL_MS,
  loginPollInterval,
  selectionChanged,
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
