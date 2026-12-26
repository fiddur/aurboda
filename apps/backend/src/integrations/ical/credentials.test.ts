import { describe, expect, test } from 'vitest'

import {
  basicAuthorization,
  calendarRef,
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

describe('calendarRef', () => {
  test('is the same for the same URL, and another for another', () => {
    expect(calendarRef(url)).toMatch(/^[0-9a-f]{16}$/)
    expect(calendarRef(url)).toBe(calendarRef(url))
    expect(calendarRef(url)).not.toBe(calendarRef(`${url}?export`))
  })
})

describe('toCalendarResponse', () => {
  test('says whether a password is set, and never shows it', () => {
    expect(toCalendarResponse(plain)).toEqual({
      host: 'cloud.example.org',
      name: 'Home',
      password_set: false,
      ref: calendarRef(url),
    })
    const shown = {
      host: 'cloud.example.org',
      name: 'Home',
      password_set: true,
      ref: calendarRef(url),
      username: 'alice',
    }
    expect(toCalendarResponse(signedIn)).toEqual(shown)
    expect(toCalendarResponse({ name: 'Home', url: withUserinfo })).toEqual(shown)
  })

  test.each([
    ['https://alice:pw@cal.example.org:8443/private-abc/basic.ics?token=def#x', 'cal.example.org:8443'],
    ['webcal://cal.example.org/private-abc', 'cal.example.org'],
    ['private-abc not a url', ''],
  ])('shows only the host of %s', (stored, host) => {
    const shown = toCalendarResponse({ name: 'Home', url: stored })
    expect(shown.host).toBe(host)
    expect(JSON.stringify(shown)).not.toMatch(/private-abc|token|def/)
  })
})

describe('calendarsToStore', () => {
  const stored = (...args: Parameters<typeof calendarsToStore>) => {
    const result = calendarsToStore(...args)
    if ('refusal' in result) throw new Error(result.refusal)
    return result.calendars
  }

  test('trims, and stores a given sign-in', () => {
    expect(stored([{ name: ' Home ', password: ' pw ', url: ` ${url} `, username: ' alice ' }], [])).toEqual([
      { ...plain, password: ' pw ', username: 'alice' },
    ])
  })

  test.each([
    ['left out', undefined],
    ['empty', ''],
  ])('a password %s keeps the stored one for the same URL and user name', (_case, password) => {
    const incoming = [{ name: 'Renamed', password, url, username: 'alice' }]
    const kept = [{ ...signedIn, name: 'Renamed' }]
    expect(stored(incoming, [plain, signedIn])).toEqual(kept)
    expect(stored(incoming, [{ name: 'Home', url: withUserinfo }])).toEqual(kept)
  })

  test('another URL or user name drops the stored password', () => {
    const elsewhere = 'https://evil.example.com/home.ics'
    expect(stored([{ name: 'Home', url: elsewhere, username: 'alice' }], [signedIn])).toEqual([
      { name: 'Home', url: elsewhere, username: 'alice' },
    ])
    expect(stored([{ ...plain, username: 'bob' }], [signedIn])).toEqual([{ ...plain, username: 'bob' }])
  })

  test('a new password replaces the stored one, and null removes it', () => {
    expect(stored([{ ...signedIn, password: 'new' }], [signedIn])).toEqual([{ ...signedIn, password: 'new' }])
    expect(stored([{ ...signedIn, password: null }], [signedIn])).toEqual([{ ...plain, username: 'alice' }])
  })

  test.each([undefined, null, ''])('stores no password without a user name (%j)', (username) => {
    expect(stored([{ ...plain, username }], [signedIn])).toEqual([plain])
    expect(stored([{ ...plain, password: 'pw', username }], [])).toEqual([plain])
  })

  test('moves a sign-in out of the URL, where given fields win', () => {
    const pasted = { name: 'Home', url: withUserinfo }
    expect(stored([pasted], [])).toEqual([signedIn])
    expect(stored([{ ...pasted, password: 'given', username: 'alice' }], [])).toEqual([
      { ...signedIn, password: 'given' },
    ])
    expect(stored([{ ...pasted, username: 'bob' }], [])).toEqual([{ ...plain, username: 'bob' }])
    expect(stored([{ ...pasted, password: null, username: null }], [])).toEqual([plain])
  })

  test('a URL left out keeps the one stored under the name, compared trimmed', () => {
    const before = [
      { ...signedIn, name: 'Home ' },
      { name: 'Work', url: 'https://cal.example.org/w.ics' },
    ]
    expect(stored([{ name: ' Home', username: 'alice' }], before)).toEqual([signedIn])
    expect(stored([{ name: 'Home', username: 'alice' }], [{ name: 'Home', url: withUserinfo }])).toEqual([
      signedIn,
    ])
  })

  test('the password rule holds for a kept URL', () => {
    expect(stored([{ name: 'Home', username: 'bob' }], [signedIn])).toEqual([{ ...plain, username: 'bob' }])
    expect(stored([{ name: 'Home' }], [signedIn])).toEqual([plain])
    expect(stored([{ name: 'Home', password: null, username: 'alice' }], [signedIn])).toEqual([
      { ...plain, username: 'alice' },
    ])
    expect(stored([{ name: 'Home', password: 'new', username: 'alice' }], [signedIn])).toEqual([
      { ...signedIn, password: 'new' },
    ])
  })

  test('a URL left out is refused for a name that is not stored', () => {
    expect(calendarsToStore([signedIn, { name: ' Gym ' }], [signedIn])).toEqual({
      refusal: 'The calendar Gym is not saved yet, so it needs its URL',
    })
  })

  test('a URL left out is refused when calendars with different URLs share the name', () => {
    const other = { name: 'Home', url: 'https://cal.example.org/other.ics' }
    expect(calendarsToStore([{ name: 'Home' }], [plain, other])).toEqual({
      refusal: 'More than one saved calendar is named Home, so send the URL of the one to keep',
    })
    expect(stored([other], [plain, other])).toEqual([other])
    expect(stored([{ name: 'Home' }], [plain, plain])).toEqual([plain])
  })

  describe('with a ref', () => {
    const other = { name: 'Home', password: 'other', url: 'https://cal.example.org/b.ics', username: 'bob' }
    const work = { name: 'Work', url: 'https://cal.example.org/w.ics' }

    test('keeps that one of two calendars sharing a name, with its password', () => {
      const pair = [{ name: 'Home ', url: withUserinfo }, other]
      expect(stored([{ name: 'Home', ref: calendarRef(url), username: 'alice' }], pair)).toEqual([signedIn])
      expect(stored([{ name: ' Home', ref: calendarRef(other.url), username: 'bob' }], pair)).toEqual([other])
      expect(stored([{ name: 'Home', ref: calendarRef(other.url), username: 'alice' }], pair)).toEqual([
        { name: 'Home', url: other.url, username: 'alice' },
      ])
      expect(stored([{ name: 'Home', ref: calendarRef(url) }], [plain, plain])).toEqual([plain])
    })

    test.each([
      ['no stored calendar has', '0123456789abcdef'],
      ['a calendar of another name has', calendarRef(work.url)],
    ])('refuses one that %s', (_case, ref) => {
      expect(calendarsToStore([{ name: ' Home ', ref }], [plain, work])).toEqual({
        refusal: 'The calendar Home is not saved as it was listed, so reload the list or send its URL',
      })
    })

    test('a given URL wins over it', () => {
      for (const ref of [calendarRef(url), '0123456789abcdef']) {
        expect(stored([{ ...work, name: 'Home', ref }], [plain])).toEqual([{ ...work, name: 'Home' }])
      }
    })
  })
})

describe('basicAuthorization', () => {
  test('encodes the pair as UTF-8', () => {
    const header = basicAuthorization({ password: 'lösen:ord', username: 'åsa' })
    expect(header).toMatch(/^Basic [A-Za-z0-9+/=]+$/)
    expect(Buffer.from(header.slice(6), 'base64').toString('utf8')).toBe('åsa:lösen:ord')
  })
})
