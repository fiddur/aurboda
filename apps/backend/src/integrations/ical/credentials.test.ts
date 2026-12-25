import { describe, expect, test } from 'vitest'

import {
  basicAuthorization,
  calendarsToStore,
  splitUserinfo,
  storedCalendarSignIn,
  toCalendarResponse,
} from './credentials.ts'

const url = 'https://cloud.example.org/home.ics'
const withUserinfo = 'https://alice:s3cret@cloud.example.org/home.ics'
const plain = { name: 'Home', url }
const signedIn = { ...plain, password: 's3cret', username: 'alice' }

describe('splitUserinfo', () => {
  test('leaves a URL without userinfo, or that does not parse, exactly as it is', () => {
    for (const raw of ['https://cloud.example.org', 'HTTPS://Cloud.example.org/a', 'not a url']) {
      expect(splitUserinfo(raw)).toEqual({ url: raw })
    }
  })

  test('takes the userinfo out, percent-decoded, under webcal too', () => {
    expect(splitUserinfo('https://al%40ice:p%3Aw%2F%C3%A5@cloud.example.org/home.ics?export')).toEqual({
      password: 'p:w/å',
      url: 'https://cloud.example.org/home.ics?export',
      username: 'al@ice',
    })
    expect(splitUserinfo('webcal://alice:pw@cloud.example.org/home.ics')).toEqual({
      password: 'pw',
      url: 'webcal://cloud.example.org/home.ics',
      username: 'alice',
    })
  })

  test('keeps userinfo that is not valid percent-encoding as written', () => {
    expect(splitUserinfo('https://alice:100%zz@cloud.example.org/home.ics')).toMatchObject({
      password: '100%zz',
    })
  })

  test('drops a password without a user name', () => {
    expect(splitUserinfo('https://:pw@cloud.example.org/home.ics')).toEqual({ url })
  })

  test('a user name the settings refuse is no sign-in', () => {
    expect(splitUserinfo('https://a%3Ab:pw@cloud.example.org/home.ics')).toEqual({ url })
    expect(splitUserinfo(`https://${'a'.repeat(256)}:pw@cloud.example.org/home.ics`)).toEqual({ url })
    expect(splitUserinfo(`https://${'a'.repeat(255)}:pw@cloud.example.org/home.ics`)).toMatchObject({
      password: 'pw',
    })
  })
})

describe('storedCalendarSignIn', () => {
  test('reads the stored fields', () => {
    expect(storedCalendarSignIn(plain)).toEqual(plain)
    expect(storedCalendarSignIn(signedIn)).toEqual(signedIn)
    expect(storedCalendarSignIn({ ...plain, username: 'alice' })).toEqual({ ...plain, username: 'alice' })
    expect(storedCalendarSignIn({ ...plain, password: 'orphan' })).toEqual(plain)
  })

  test('reads a sign-in saved in the URL', () => {
    expect(storedCalendarSignIn({ name: 'Home', url: withUserinfo })).toEqual(signedIn)
  })

  test('stored fields win over the URL, whose password is for its own user name only', () => {
    expect(storedCalendarSignIn({ ...signedIn, password: 'newer', url: withUserinfo }).password).toBe('newer')
    expect(storedCalendarSignIn({ name: 'Home', url: withUserinfo, username: 'bob' })).toEqual({
      ...plain,
      username: 'bob',
    })
  })
})

describe('toCalendarResponse', () => {
  test('says whether a password is set, and never shows it', () => {
    expect(toCalendarResponse(plain)).toEqual({ ...plain, password_set: false })
    const shown = { ...plain, password_set: true, username: 'alice' }
    expect(toCalendarResponse(signedIn)).toEqual(shown)
    expect(toCalendarResponse({ name: 'Home', url: withUserinfo })).toEqual(shown)
  })
})

describe('calendarsToStore', () => {
  test('trims, and stores a given sign-in', () => {
    expect(
      calendarsToStore([{ name: ' Home ', password: ' pw ', url: ` ${url} `, username: ' alice ' }], []),
    ).toEqual([{ ...plain, password: ' pw ', username: 'alice' }])
  })

  test.each([
    ['left out', undefined],
    ['empty', ''],
  ])('a password %s keeps the stored one for the same URL and user name', (_case, password) => {
    const incoming = [{ name: 'Renamed', password, url, username: 'alice' }]
    const kept = [{ ...signedIn, name: 'Renamed' }]
    expect(calendarsToStore(incoming, [plain, signedIn])).toEqual(kept)
    expect(calendarsToStore(incoming, [{ name: 'Home', url: withUserinfo }])).toEqual(kept)
  })

  test('another URL or user name drops the stored password', () => {
    const elsewhere = 'https://evil.example.com/home.ics'
    expect(calendarsToStore([{ name: 'Home', url: elsewhere, username: 'alice' }], [signedIn])).toEqual([
      { name: 'Home', url: elsewhere, username: 'alice' },
    ])
    expect(calendarsToStore([{ ...plain, username: 'bob' }], [signedIn])).toEqual([
      { ...plain, username: 'bob' },
    ])
  })

  test('a new password replaces the stored one, and null removes it', () => {
    expect(calendarsToStore([{ ...signedIn, password: 'new' }], [signedIn])).toEqual([
      { ...signedIn, password: 'new' },
    ])
    expect(calendarsToStore([{ ...signedIn, password: null }], [signedIn])).toEqual([
      { ...plain, username: 'alice' },
    ])
  })

  test.each([undefined, null, ''])('stores no password without a user name (%j)', (username) => {
    expect(calendarsToStore([{ ...plain, username }], [signedIn])).toEqual([plain])
    expect(calendarsToStore([{ ...plain, password: 'pw', username }], [])).toEqual([plain])
  })

  test('moves a sign-in out of the URL, where given fields win', () => {
    const pasted = { name: 'Home', url: withUserinfo }
    expect(calendarsToStore([pasted], [])).toEqual([signedIn])
    expect(calendarsToStore([{ ...pasted, password: 'given', username: 'alice' }], [])).toEqual([
      { ...signedIn, password: 'given' },
    ])
    expect(calendarsToStore([{ ...pasted, username: 'bob' }], [])).toEqual([{ ...plain, username: 'bob' }])
    expect(calendarsToStore([{ ...pasted, password: null, username: null }], [])).toEqual([plain])
  })
})

describe('basicAuthorization', () => {
  test('encodes the pair as UTF-8', () => {
    const header = basicAuthorization({ password: 'lösen:ord', username: 'åsa' })
    expect(header).toMatch(/^Basic [A-Za-z0-9+/=]+$/)
    expect(Buffer.from(header.slice(6), 'base64').toString('utf8')).toBe('åsa:lösen:ord')
  })
})
