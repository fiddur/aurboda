import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  linkNextcloudContactsBodySchema,
  nextcloudFoldersQuerySchema,
  setNextcloudCalendarsBodySchema,
  setNextcloudFilesFolderBodySchema,
  startNextcloudLoginBodySchema,
} from './nextcloud.ts'

describe('startNextcloudLoginBodySchema', () => {
  const parse = (server_url: unknown) => startNextcloudLoginBodySchema.safeParse({ server_url })

  it('trims the address', () => {
    assert.deepEqual(parse('  cloud.example.org ').data, { server_url: 'cloud.example.org' })
  })

  it('refuses an empty or overlong one', () => {
    assert.equal(parse('   ').success, false)
    assert.equal(parse('a'.repeat(2001)).success, false)
    assert.equal(parse(undefined).success, false)
  })
})

describe('setNextcloudCalendarsBodySchema', () => {
  const parse = (hrefs: unknown) => setNextcloudCalendarsBodySchema.safeParse({ hrefs }).success

  it('takes a selection, also an empty one', () => {
    assert.equal(parse(['/remote.php/dav/calendars/alice/personal/']), true)
    assert.equal(parse([]), true)
  })

  it('refuses too many, an empty or overlong href, and none given', () => {
    assert.equal(parse(Array.from({ length: 201 }, (_, i) => `/${i}`)), false)
    assert.equal(parse(['']), false)
    assert.equal(parse(['a'.repeat(2001)]), false)
    assert.equal(parse(undefined), false)
  })
})

describe('linkNextcloudContactsBodySchema', () => {
  const contact = { addressbook_href: '/remote.php/dav/addressbooks/users/alice/contacts/', uid: 'u1' }
  const parse = (body: unknown) => linkNextcloudContactsBodySchema.safeParse(body).success

  it('takes contacts with and without a person, and an optional reminder', () => {
    const person_id = '3f2b8c1e-5d4a-4b6c-8d7e-9f0a1b2c3d4e'
    assert.equal(parse({ contacts: [contact, { ...contact, person_id }] }), true)
    assert.equal(parse({ contacts: [contact], notify_days_before: null }), true)
    assert.equal(parse({ contacts: [contact], notify_days_before: 60 }), true)
  })

  it('refuses none, too many, a malformed person and a reminder out of range', () => {
    assert.equal(parse({ contacts: [] }), false)
    assert.equal(parse({ contacts: Array.from({ length: 201 }, () => contact) }), false)
    assert.equal(parse({ contacts: [{ ...contact, person_id: 'anna' }] }), false)
    assert.equal(parse({ contacts: [contact], notify_days_before: 61 }), false)
  })
})

describe('setNextcloudFilesFolderBodySchema', () => {
  const parse = (folder_path: unknown) => setNextcloudFilesFolderBodySchema.safeParse({ folder_path })

  it('takes a path, trimmed and without a trailing slash, all files, and none', () => {
    assert.equal(parse('/Sport/2026 år').data?.folder_path, '/Sport/2026 år')
    assert.equal(parse('  /Sport/Rides// ').data?.folder_path, '/Sport/Rides')
    assert.equal(parse('/').data?.folder_path, '/')
    assert.equal(parse('//').data?.folder_path, '/')
    assert.equal(parse('/a..b/.hidden').success, true)
    assert.equal(parse(null).data?.folder_path, null)
  })

  it('refuses what is no path below the files', () => {
    for (const path of [
      '',
      ' ',
      'Sport',
      '/Sport/../x',
      '/..',
      '/./x',
      '/a//b',
      '/a\nb',
      `/${'a'.repeat(1000)}`,
    ]) {
      assert.equal(parse(path).success, false, JSON.stringify(path))
    }
    assert.equal(parse(undefined).success, false)
  })
})

describe('nextcloudFoldersQuerySchema', () => {
  it('looks in all files unless a folder is given', () => {
    assert.deepEqual(nextcloudFoldersQuerySchema.parse({}), { path: '/' })
    assert.deepEqual(nextcloudFoldersQuerySchema.parse({ path: '/Sport/' }), { path: '/Sport' })
    assert.equal(nextcloudFoldersQuerySchema.safeParse({ path: '../x' }).success, false)
  })
})
