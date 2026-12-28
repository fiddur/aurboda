import type { ApiToken, SourceTokenScope } from '@aurboda/api-spec'

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

import {
  accessConfirmMessage,
  apiTokenName,
  emptyTokenForm,
  type ExpiryChoice,
  expiryDateBounds,
  expiryFor,
  expiryLabel,
  formatTokenDate,
  isOfferedDate,
  keepExpiryLabel,
  limitOffer,
  newTokenBody,
  revokeConfirmMessage,
  tokenAccessLabel,
  tokenAccessOf,
  tokenFormOf,
  tokenPatch,
} from './api-tokens'

const DAY_MS = 86_400_000
const now = new Date(2026, 11, 28, 14, 30)
const daysAgo = (days: number, ms = 0) => new Date(now.getTime() - days * DAY_MS + ms).toISOString()
const inDays = (days: number) => daysAgo(-days)

const apiToken = (overrides: Partial<ApiToken> = {}): ApiToken => ({
  created_at: daysAgo(200),
  expired: false,
  expires_at: null,
  id: '00000000-0000-4000-8000-000000000001',
  last_used_at: daysAgo(1),
  name: 'Phone',
  scopes: null,
  used_scopes: [],
  used_scopes_since: null,
  ...overrides,
})

describe('formatTokenDate', () => {
  test('says Never for a token not used yet', () => {
    expect(formatTokenDate(null)).toBe('Never')
  })

  test('formats a date', () => {
    const formatted = formatTokenDate('2026-12-01T12:00:00Z')
    expect(formatted).not.toBe('Never')
    expect(formatted).toMatch(/2026/)
  })
})

describe('revokeConfirmMessage', () => {
  test('names the token', () => {
    expect(revokeConfirmMessage('OwnTracks')).toBe('Revoke "OwnTracks"? Anything using it stops working.')
  })
})

describe('apiTokenName', () => {
  test('trims the name', () => {
    expect(apiTokenName('  OwnTracks on my phone ')).toBe('OwnTracks on my phone')
  })

  test('refuses a blank or too long name', () => {
    expect(apiTokenName('   ')).toBeNull()
    expect(apiTokenName('x'.repeat(101))).toBeNull()
    expect(apiTokenName('x'.repeat(100))).toBe('x'.repeat(100))
  })
})

describe('tokenAccessLabel', () => {
  test.each<[string, string[] | null, string]>([
    ['no scopes', null, 'Read and change all your data'],
    ['OwnTracks', ['source:owntracks'], 'Send your location from OwnTracks'],
    ['scrobbles', ['source:scrobbles'], 'Send scrobbles and read them back'],
    ['ActivityWatch', ['source:activitywatch'], 'Send app usage from ActivityWatch'],
    ['a scope this page does not know', ['source:later'], 'Limited access'],
    ['full as a scope', ['full'], 'Limited access'],
    ['a known scope beside another', ['source:owntracks', 'source:later'], 'Limited access'],
    ['an empty list', [], 'Limited access'],
  ])('says what a token may do: %s', (_name, scopes, label) => {
    expect(tokenAccessLabel(scopes)).toBe(label)
  })
})

describe('tokenAccessOf', () => {
  test('is a choice of the form, or null where it has none', () => {
    expect(tokenAccessOf(null)).toBe('full')
    expect(tokenAccessOf(['source:scrobbles'])).toBe('source:scrobbles')
    for (const scopes of [['source:later'], ['full'], [], ['source:owntracks', 'source:scrobbles']]) {
      expect(tokenAccessOf(scopes)).toBeNull()
    }
  })
})

describe('expiryFor', () => {
  test('a chosen date is the end of that local day', () => {
    // An ordinary day, and those on which Europe and North America change their clocks.
    for (const [date, year, month, day] of [
      ['2027-01-15', 2027, 0, 15],
      ['2027-03-14', 2027, 2, 14],
      ['2027-03-28', 2027, 2, 28],
      ['2027-10-31', 2027, 9, 31],
      ['2027-11-07', 2027, 10, 7],
    ] as const) {
      const expiry = new Date(expiryFor('date', date, now)!)
      expect(expiry).toEqual(new Date(year, month, day, 23, 59, 59, 999))
      expect([expiry.getDate(), expiry.getHours(), expiry.getMinutes()]).toEqual([day, 23, 59])
      expect(new Date(expiry.getTime() + 1).getDate()).not.toBe(day)
    }
  })

  test('days are 24 hours each', () => {
    for (const choice of ['7', '30', '90'] as const) {
      expect(Date.parse(expiryFor(choice, '', now)!) - now.getTime()).toBe(Number(choice) * DAY_MS)
    }
  })

  test('keep changes nothing, never is null', () => {
    expect(expiryFor('keep', '2027-01-15', now)).toBeUndefined()
    expect(expiryFor('never', '2027-01-15', now)).toBeNull()
  })
})

describe('expiryDateBounds', () => {
  test('the first date offered is tomorrow, the last ten years ahead less two days', () => {
    expect(expiryDateBounds(new Date(2026, 11, 31, 23, 59))).toEqual({ max: '2036-12-29', min: '2027-01-01' })
    expect(expiryDateBounds(new Date(2027, 0, 1, 0, 0))).toEqual({ max: '2036-12-30', min: '2027-01-02' })
  })

  test('both ends are inside what the server accepts, an hour to ten years', () => {
    const { max, min } = expiryDateBounds(now)
    const tenYears = new Date(now)
    tenYears.setUTCFullYear(tenYears.getUTCFullYear() + 10)
    expect(Date.parse(expiryFor('date', min, now)!) - now.getTime()).toBeGreaterThan(3_600_000)
    expect(Date.parse(expiryFor('date', max, now)!)).toBeLessThanOrEqual(tenYears.getTime())
  })

  test('nothing outside them, unfinished or empty is a date to use', () => {
    const { max, min } = expiryDateBounds(now)
    expect([min, '2030-02-28', max].map((date) => isOfferedDate(date, now))).toEqual([true, true, true])
    for (const date of ['', '2026-12-28', '2036-12-28', '0202-01-01', '20270-01-01', '2027-1-1']) {
      expect(isOfferedDate(date, now), date).toBe(false)
    }
  })
})

// Clock changes need a non-UTC zone, and the worker-shared process.env.TZ is off limits (#1014), so the module
// runs in a child Node process with its own TZ.
describe('in a time zone that changes its clocks', () => {
  const run = (TZ: string, expression: string): unknown => {
    const moduleUrl = new URL('./api-tokens.ts', import.meta.url).href
    const script = `
      const { expiryDateBounds, expiryFor } = await import(${JSON.stringify(moduleUrl)})
      console.log(JSON.stringify(${expression}))
    `
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { PATH: process.env.PATH, TZ },
    })
    return JSON.parse(out.toString())
  }

  test('a chosen date ends when the next begins', { timeout: 20_000 }, () => {
    const ends = (dates: string[]) =>
      `${JSON.stringify(dates)}.map((date) => expiryFor('date', date, new Date()))`
    // Chile goes from 24:00 back to 23:00, and from 24:00 on to 01:00.
    expect(run('America/Santiago', ends(['2026-04-03', '2026-04-04', '2026-09-05']))).toEqual([
      '2026-04-04T02:59:59.999Z',
      '2026-04-05T03:59:59.999Z',
      '2026-09-06T03:59:59.999Z',
    ])
    expect(run('Europe/Stockholm', ends(['2026-03-29', '2026-10-25']))).toEqual([
      '2026-03-29T21:59:59.999Z',
      '2026-10-25T22:59:59.999Z',
    ])
  })

  test('the last date offered is always inside the ten years', { timeout: 20_000 }, () => {
    const tooLate = `Array.from({ length: 366 * 4 * 2 }, (_, i) => new Date(Date.UTC(2026, 11, 28) + i * 43_200_000))
      .filter((now) => {
        const latest = new Date(now)
        latest.setUTCFullYear(latest.getUTCFullYear() + 10)
        return Date.parse(expiryFor('date', expiryDateBounds(now).max, now)) > latest.getTime()
      })`
    for (const zone of ['America/Santiago', 'Pacific/Auckland', 'Pacific/Honolulu']) {
      expect(run(zone, tooLate), zone).toEqual([])
    }
  })
})

describe('expiryLabel', () => {
  test('says when a token stops, or stopped, working', () => {
    const expires_at = '2027-01-15T12:00:00.000Z'
    expect(expiryLabel({ expired: false, expires_at: null })).toBe('Never expires')
    expect(expiryLabel({ expired: false, expires_at })).toBe(`Expires ${formatTokenDate(expires_at)}`)
    expect(expiryLabel({ expired: true, expires_at })).toBe(
      `Expired ${formatTokenDate(expires_at)}. It leaves this list 30 days after that.`,
    )
  })

  test('and what keeping it means', () => {
    const expires_at = '2027-01-15T12:00:00.000Z'
    expect(keepExpiryLabel({ expired: false, expires_at: null })).toBe('Keep (never expires)')
    expect(keepExpiryLabel({ expired: false, expires_at })).toBe(
      `Keep (expires ${formatTokenDate(expires_at)})`,
    )
    expect(keepExpiryLabel({ expired: true, expires_at })).toBe(
      `Keep (expired ${formatTokenDate(expires_at)})`,
    )
  })
})

describe('limitOffer', () => {
  const recordedFor = (days: number, overrides: Partial<ApiToken> = {}, ms = 0) =>
    apiToken({
      used_scopes: ['source:owntracks'],
      used_scopes_since: daysAgo(days, ms),
      ...overrides,
    })

  test.each([
    ['since its creation', (days: number, ms?: number) => ({ created_at: daysAgo(days, ms) })],
    ['since later than its creation', () => ({ created_at: daysAgo(400) })],
  ])('waits for 35 days of recording, %s', (_name, created) => {
    expect(limitOffer(recordedFor(34, created(34)), now)).toBeNull()
    expect(limitOffer(recordedFor(35, created(35, 1), 1), now)).toBeNull()

    const offer = limitOffer(recordedFor(35, created(35)), now)
    const date = new Date(daysAgo(35)).toLocaleDateString(undefined, { dateStyle: 'medium' })
    expect(offer).toEqual({ scope: 'source:owntracks', text: `Only used for OwnTracks since ${date}.` })
  })

  test('names the source', () => {
    const textFor = (scope: SourceTokenScope) =>
      limitOffer(recordedFor(40, { used_scopes: [scope] }), now)?.text
    expect(textFor('source:scrobbles')).toMatch(/^Only used for scrobbler apps since /)
    expect(textFor('source:activitywatch')).toMatch(/^Only used for ActivityWatch since /)
  })

  test.each<[string, Partial<ApiToken>]>([
    ['two sources', { used_scopes: ['source:owntracks', 'source:scrobbles'] }],
    ['a source and anything else', { used_scopes: ['source:owntracks', 'full'] }],
    ['anything else', { used_scopes: ['full'] }],
    ['a use this page does not know', { used_scopes: ['source:later'] }],
    ['no use', { used_scopes: [] }],
    ['nothing recorded', { used_scopes: [], used_scopes_since: null }],
    ['a use without a start of the record', { used_scopes_since: null }],
    ['a token that is limited already', { scopes: ['source:owntracks'] }],
    ['a token with an unknown limit', { scopes: ['source:later'] }],
    ['an expired token', { expired: true, expires_at: daysAgo(1) }],
  ])('offers nothing for %s', (_name, overrides) => {
    expect(limitOffer(recordedFor(100, overrides), now)).toBeNull()
  })
})

describe('accessConfirmMessage', () => {
  test('asks before limiting and before widening, and not for a rename', () => {
    const limit = 'Limit "Phone" to OwnTracks? Anything else using it stops working.'
    expect(accessConfirmMessage('Phone', 'full', 'source:owntracks')).toBe(limit)
    expect(accessConfirmMessage('Phone', 'source:scrobbles', 'source:owntracks')).toBe(limit)
    expect(accessConfirmMessage('Phone', null, 'source:owntracks')).toBe(limit)
    expect(accessConfirmMessage('Phone', 'full', 'source:scrobbles')).toBe(
      'Limit "Phone" to scrobbler apps? Anything else using it stops working.',
    )

    const widen = 'Give "Phone" full access? Anyone who has it can then read and change all your data.'
    expect(accessConfirmMessage('Phone', 'source:owntracks', 'full')).toBe(widen)
    expect(accessConfirmMessage('Phone', null, 'full')).toBe(widen)

    expect(accessConfirmMessage('Phone', 'full', 'full')).toBeNull()
    expect(accessConfirmMessage('Phone', 'source:owntracks', 'source:owntracks')).toBeNull()
    expect(accessConfirmMessage('Phone', 'source:owntracks', null)).toBeNull()
    expect(accessConfirmMessage('Phone', null, null)).toBeNull()
  })
})

describe('newTokenBody', () => {
  const form = { ...emptyTokenForm, name: ' Script ' }

  test('is nothing until it is said what the token is for', () => {
    expect(newTokenBody(form, now)).toBeNull()
    expect(newTokenBody({ ...form, access: 'source' }, now)).toBeNull()
    expect(newTokenBody({ ...form, access: 'full' }, now)).toEqual({
      expires_at: null,
      name: 'Script',
      scopes: null,
    })
    expect(newTokenBody({ ...form, access: 'source:activitywatch' }, now)?.scopes).toEqual([
      'source:activitywatch',
    ])
  })

  test('is nothing without a name, or while a date is still to be chosen', () => {
    const full = { ...form, access: 'full', expiry: 'date' } as const
    expect(newTokenBody({ ...full, expiry: 'never', name: ' ' }, now)).toBeNull()
    expect(newTokenBody({ ...full, date: '' }, now)).toBeNull()
    expect(newTokenBody({ ...full, date: '2026-12-28' }, now)).toBeNull()
    expect(newTokenBody({ ...full, date: '2026-12-29' }, now)?.expires_at).toBe(
      new Date(2026, 11, 29, 23, 59, 59, 999).toISOString(),
    )
  })
})

describe('tokenPatch', () => {
  const limited = apiToken({ expires_at: inDays(20), scopes: ['source:owntracks'] })

  test('sends nothing when nothing did change', () => {
    for (const token of [apiToken(), limited, apiToken({ scopes: ['source:later'] })]) {
      expect(tokenPatch(token, tokenFormOf(token), now)).toBeNull()
      expect(tokenPatch(token, { ...tokenFormOf(token), name: ` ${token.name} ` }, now)).toBeNull()
    }
    expect(tokenPatch(apiToken(), { ...tokenFormOf(apiToken()), expiry: 'never' }, now)).toBeNull()
    const endOfDay = new Date(2027, 0, 15, 23, 59, 59, 999).toISOString().replace('Z', '+00:00')
    const dated = apiToken({ expires_at: endOfDay })
    expect(tokenPatch(dated, { ...tokenFormOf(dated), date: '2027-01-15', expiry: 'date' }, now)).toBeNull()
  })

  test('sends only what changed', () => {
    const form = tokenFormOf(limited)
    expect(tokenPatch(limited, { ...form, name: 'Tablet' }, now)).toEqual({ name: 'Tablet' })
    expect(tokenPatch(limited, { ...form, access: 'source:scrobbles' }, now)).toEqual({
      scopes: ['source:scrobbles'],
    })
    expect(tokenPatch(limited, { ...form, expiry: '30' }, now)).toEqual({ expires_at: inDays(30) })
  })

  test('an expired token is renamed without its old expiry, which the server would refuse', () => {
    const expired = apiToken({ expired: true, expires_at: daysAgo(2) })
    const patch = tokenPatch(expired, { ...tokenFormOf(expired), name: 'Tablet' }, now)
    expect(patch).toStrictEqual({ name: 'Tablet' })
  })

  test('null clears', () => {
    const patch = tokenPatch(limited, { ...tokenFormOf(limited), access: 'full', expiry: 'never' }, now)
    expect(patch).toStrictEqual({ expires_at: null, scopes: null })
  })

  test('an unknown scope is not overwritten by a rename', () => {
    const token = apiToken({ scopes: ['source:later'] })
    expect(tokenPatch(token, { ...tokenFormOf(token), name: 'Tablet' }, now)).toStrictEqual({
      name: 'Tablet',
    })
  })

  test.each<[string, { name?: string; access?: 'source'; expiry?: ExpiryChoice; date?: string }]>([
    ['no name', { name: ' ' }],
    ['a source still to be chosen', { access: 'source', name: 'Tablet' }],
    ['a date still to be chosen', { expiry: 'date', name: 'Tablet' }],
    ['a date that is not offered', { date: '2026-12-28', expiry: 'date', name: 'Tablet' }],
  ])('sends nothing with %s', (_name, change) => {
    expect(tokenPatch(limited, { ...tokenFormOf(limited), ...change }, now)).toBeNull()
  })
})
