import type { ApiToken } from '@aurboda/api-spec'

import { tokenScopes, writeTokenScopes } from '@aurboda/api-spec'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

import {
  accessConfirmMessage,
  apiTokenName,
  chooseUse,
  chosenScopes,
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
    ['the whole account', ['account'], 'Read and change all your data'],
    ['OwnTracks', ['source:owntracks'], 'Send your location from OwnTracks'],
    ['reading', ['read'], 'Read all your data'],
    ['areas', ['write:food', 'read'], 'Read all your data · Change meals and food items'],
    ['a scope this page does not know', ['source:later'], 'Limited access'],
    ['full as a scope', ['full'], 'Limited access'],
    ['a known scope beside another', ['read', 'write:later'], 'Limited access'],
    ['an empty list', [], 'Limited access'],
  ])('says what a token may do: %s', (_name, scopes, label) => {
    expect(tokenAccessLabel(scopes, false)).toBe(label)
  })

  test('tells an admin which tokens may run the server', () => {
    expect(tokenAccessLabel(null, true)).toBe('Read and change all your data · Run this server')
    expect(tokenAccessLabel(['account'], true)).toBe('Read and change all your data')
    expect(tokenAccessLabel(['read', 'admin'], true)).toBe('Read all your data · Run this server')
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
    expect(limitOffer(recordedFor(34, created(34)), now, false)).toBeNull()
    expect(limitOffer(recordedFor(35, created(35, 1), 1), now, false)).toBeNull()

    const offer = limitOffer(recordedFor(35, created(35)), now, false)
    const date = new Date(daysAgo(35)).toLocaleDateString(undefined, { dateStyle: 'medium' })
    expect(offer).toMatchObject({
      scopes: ['source:owntracks'],
      text: `Only used for OwnTracks since ${date}.`,
    })
  })

  test.each<[string, string[], boolean, string[], RegExp, string]>([
    [
      'a source',
      ['source:scrobbles'],
      false,
      ['source:scrobbles'],
      /^Only used for scrobbler apps since /,
      'Limit to scrobbler apps',
    ],
    [
      'reading',
      ['read'],
      true,
      ['read'],
      /^Only used for this since .*: Read all your data\.$/,
      'Limit to that',
    ],
    [
      'areas',
      ['write:food', 'read'],
      false,
      ['read', 'write:food'],
      /: Read all your data · Change meals and food items\.$/,
      'Limit to that',
    ],
    ['running the server and no more', ['admin'], true, ['admin'], /: Run this server\.$/, 'Limit to that'],
    [
      'everything but running the server',
      ['read', 'account'],
      true,
      ['account'],
      /^It may run this server. It has been used since .+, but not for that.$/,
      'Take that away',
    ],
  ])('offers what covers every recorded use: %s', (_name, used_scopes, isAdmin, scopes, text, button) => {
    const offer = limitOffer(recordedFor(40, { used_scopes }), now, isAdmin)
    expect(offer).toMatchObject({ button, scopes })
    expect(offer?.text).toMatch(text)
    expect(offer?.text).not.toMatch(/ever/)
  })

  test('narrows a token for the whole account too', () => {
    const offer = limitOffer(recordedFor(40, { scopes: ['account'], used_scopes: ['read'] }), now, true)
    expect(offer?.scopes).toEqual(['read'])
  })

  test.each<[string, Partial<ApiToken>]>([
    ['two sources', { used_scopes: ['source:owntracks', 'source:scrobbles'] }],
    ['a source and reading', { used_scopes: ['source:owntracks', 'read'] }],
    ['a use that was not told apart', { used_scopes: ['read', 'full'] }],
    ['an operation without a scope', { used_scopes: ['read', 'unlisted'] }],
    ['what only the whole account opens', { used_scopes: ['read', 'account'] }],
    ['a token that is limited to areas', { scopes: ['read', 'write:food'], used_scopes: ['read'] }],
    ['a use this page does not know', { used_scopes: ['source:later'] }],
    ['no use', { used_scopes: [] }],
    ['nothing recorded', { used_scopes: [], used_scopes_since: null }],
    ['a use without a start of the record', { used_scopes_since: null }],
    ['a token that is limited already', { scopes: ['source:owntracks'] }],
    ['a token with an unknown limit', { scopes: ['source:later'] }],
    ['an expired token', { expired: true, expires_at: daysAgo(1) }],
  ])('offers nothing for %s', (_name, overrides) => {
    expect(limitOffer(recordedFor(100, overrides), now, false)).toBeNull()
  })

  test('offers an admin nothing for a token that does it all', () => {
    expect(limitOffer(recordedFor(100, { used_scopes: ['account', 'admin'] }), now, true)).toBeNull()
  })

  test('leaves out no use of running the server, whoever is asking', () => {
    const offerFor = (used_scopes: string[], isAdmin: boolean, scopes: string[] | null = null) =>
      limitOffer(recordedFor(100, { scopes, used_scopes }), now, isAdmin)

    for (const used of [['read', 'admin'], ['source:owntracks', 'admin'], ['account', 'admin'], ['admin']]) {
      expect(offerFor(used, false)).toBeNull()
    }
    expect(offerFor(['read', 'admin'], true)?.scopes).toEqual(['read', 'admin'])
    expect(offerFor(['source:owntracks', 'admin'], true)).toBeNull()
    // Used for it before that was taken away: "only used for" the rest would not be true.
    expect(offerFor(['read', 'admin'], true, ['account'])).toBeNull()
  })
})

describe('accessConfirmMessage', () => {
  const STOPS = ' Anything that uses it for something else stops working.'
  const FULL = 'Read and change all your data'

  test.each<[string, string[] | null, string[] | null, boolean, string | null]>([
    ['no change', null, null, false, null],
    ['no change', ['read', 'write:food'], ['write:food', 'read'], true, null],
    ['full access and the whole account are one for who is no admin', null, ['account'], false, null],
    [
      'full to a source',
      null,
      ['source:owntracks'],
      false,
      `Limit "X"? It can then only do this: Send your location from OwnTracks.${STOPS}`,
    ],
    [
      'areas to fewer',
      ['read', 'write:food'],
      ['read'],
      false,
      `Limit "X"? It can then only do this: Read all your data.${STOPS}`,
    ],
    [
      'no longer running the server',
      null,
      ['account'],
      true,
      'Stop "X" from running this server? Anything that uses it for that stops working.',
    ],
    [
      'one area more',
      ['read'],
      ['read', 'write:food'],
      false,
      'Change what "X" may do? Anyone who has it can then do this: Read all your data · Change meals and food items.',
    ],
    [
      'one area for another',
      ['write:body'],
      ['write:food'],
      false,
      `Change what "X" may do? Anyone who has it can then do this: Change meals and food items.${STOPS}`,
    ],
    [
      'something unknown to an area',
      ['write:later'],
      ['write:food'],
      false,
      `Change what "X" may do? Anyone who has it can then do this: Change meals and food items.${STOPS}`,
    ],
    [
      'running the server taken off by who is no admin, or not known to be',
      ['read', 'admin'],
      ['read'],
      false,
      'Stop "X" from running this server? Anything that uses it for that stops working.',
    ],
    ['nothing, of what is not known', ['read', 'write:later'], ['write:later', 'read'], false, null],
    [
      'something unknown taken away',
      ['read', 'write:later'],
      ['read'],
      false,
      `Limit "X"? It can then only do this: Read all your data.${STOPS}`,
    ],
    [
      'something unknown and running the server taken away',
      ['read', 'write:later', 'admin'],
      ['read'],
      true,
      `Limit "X"? It can then only do this: Read all your data.${STOPS}`,
    ],
    [
      'something unknown to full',
      ['write:later'],
      null,
      false,
      `Give "X" full access? Anyone who has it can then do this: ${FULL}.`,
    ],
    [
      'an admin’s parts to all of it',
      ['read'],
      null,
      true,
      `Let "X" run this server? Anyone who has it can then do this: ${FULL} · Run this server.`,
    ],
    [
      'an admin’s parts to the whole account',
      ['read'],
      ['account'],
      true,
      `Give "X" full access? Anyone who has it can then do this: ${FULL}.`,
    ],
    [
      'a source to full',
      ['source:owntracks'],
      null,
      false,
      `Give "X" full access? Anyone who has it can then do this: ${FULL}.`,
    ],
    [
      'running the server',
      ['read'],
      ['read', 'admin'],
      true,
      'Let "X" run this server? Anyone who has it can then do this: Read all your data · Run this server.',
    ],
    [
      'one part more than a list with a part twice',
      ['read', 'read'],
      ['read', 'write:food'],
      false,
      'Change what "X" may do? Anyone who has it can then do this: Read all your data · Change meals and food items.',
    ],
  ])('%s: %j to %j (admin: %s)', (_name, from, to, isAdmin, message) => {
    expect(accessConfirmMessage('X', from, to as ApiToken['scopes'], isAdmin)).toBe(message)
  })
})

describe('the choices of the form', () => {
  test('stand for the scopes of a token and back', () => {
    const all = [
      null,
      ['account'],
      ['source:scrobbles'],
      ['read'],
      ['write:food'],
      ['read', 'write:body', 'admin'],
      ['admin'],
    ]
    for (const scopes of all) expect(chosenScopes(tokenFormOf(apiToken({ scopes })), true)).toEqual(scopes)
    const everything = ['read', ...writeTokenScopes]
    expect(chosenScopes(tokenFormOf(apiToken({ scopes: everything })), false)).toEqual(everything)
  })

  test('are none for a scope this page does not know', () => {
    const noChoice = [['source:later'], ['read', 'write:later'], ['full'], [], ['account', 'admin']]
    for (const scopes of noChoice) {
      const form = tokenFormOf(apiToken({ scopes }))
      expect(form.use).toBeNull()
      expect(chosenScopes(form, true)).toBeUndefined()
    }
  })

  test('start with reading for chosen parts, and never with running the server', () => {
    expect(chosenScopes(chooseUse('areas'), true)).toEqual(['read'])
    // For whoever is no admin as well: the page can be wrong about that, and they can become one.
    for (const isAdmin of [true, false]) expect(chosenScopes(chooseUse('full'), isAdmin)).toEqual(['account'])
    expect(chosenScopes({ ...chooseUse('full'), admin: true }, true)).toBeNull()
    // Ticked before the server said that they are no admin any more.
    expect(chosenScopes({ ...chooseUse('full'), admin: true }, false)).toEqual(['account'])
    expect(chosenScopes({ ...chooseUse('areas'), admin: true }, true)).toEqual(['read', 'admin'])
    expect(chosenScopes({ ...chooseUse('areas'), admin: true }, false)).toEqual(['read'])
    expect(chosenScopes({ ...chooseUse('read'), admin: true }, true)).toEqual(['read'])
  })

  test('go back to what the token has, not to the defaults', () => {
    const token = apiToken({ scopes: ['write:food', 'admin'] })
    expect(chosenScopes(chooseUse('areas', token), true)).toEqual(['write:food', 'admin'])
    expect(chosenScopes(chooseUse('full', token), true)).toEqual(['account'])
  })

  test('are asked for in one order, whatever order they were made in', () => {
    expect(
      chosenScopes({ ...chooseUse('areas'), areas: ['write:sources', 'write:body', 'read'] }, false),
    ).toEqual(tokenScopes.filter((scope) => ['read', 'write:body', 'write:sources'].includes(scope)))
  })
})

describe('newTokenBody', () => {
  const form = { ...emptyTokenForm, name: ' Script ' }

  test('is nothing until it is said what the token is for', () => {
    expect(newTokenBody(form, now, false)).toBeNull()
    expect(newTokenBody({ ...form, use: 'source' }, now, false)).toBeNull()
    expect(newTokenBody({ ...form, areas: [], use: 'areas' }, now, false)).toBeNull()
    expect(newTokenBody({ ...form, use: 'full' }, now, false)).toEqual({
      expires_at: null,
      name: 'Script',
      scopes: ['account'],
    })
    expect(
      newTokenBody({ ...form, source: 'source:activitywatch', use: 'source' }, now, false)?.scopes,
    ).toEqual(['source:activitywatch'])
  })

  test('is nothing without a name, or while a date is still to be chosen', () => {
    const full = { ...form, expiry: 'date', use: 'full' } as const
    expect(newTokenBody({ ...full, expiry: 'never', name: ' ' }, now, false)).toBeNull()
    expect(newTokenBody({ ...full, date: '' }, now, false)).toBeNull()
    expect(newTokenBody({ ...full, date: '2026-12-28' }, now, false)).toBeNull()
    expect(newTokenBody({ ...full, date: '2026-12-29' }, now, false)?.expires_at).toBe(
      new Date(2026, 11, 29, 23, 59, 59, 999).toISOString(),
    )
  })
})

describe('tokenPatch', () => {
  const limited = apiToken({ expires_at: inDays(20), scopes: ['source:owntracks'] })

  test('sends nothing when nothing did change', () => {
    for (const token of [apiToken(), limited, apiToken({ scopes: ['source:later'] })]) {
      expect(tokenPatch(token, tokenFormOf(token), now, false)).toBeNull()
      expect(tokenPatch(token, { ...tokenFormOf(token), name: ` ${token.name} ` }, now, false)).toBeNull()
    }
    expect(tokenPatch(apiToken(), { ...tokenFormOf(apiToken()), expiry: 'never' }, now, false)).toBeNull()
    const endOfDay = new Date(2027, 0, 15, 23, 59, 59, 999).toISOString().replace('Z', '+00:00')
    const dated = apiToken({ expires_at: endOfDay })
    expect(
      tokenPatch(dated, { ...tokenFormOf(dated), date: '2027-01-15', expiry: 'date' }, now, false),
    ).toBeNull()
  })

  test('sends only what changed', () => {
    const form = tokenFormOf(limited)
    expect(tokenPatch(limited, { ...form, name: 'Tablet' }, now, false)).toEqual({ name: 'Tablet' })
    expect(tokenPatch(limited, { ...form, source: 'source:scrobbles' }, now, false)).toEqual({
      scopes: ['source:scrobbles'],
    })
    expect(tokenPatch(limited, { ...form, expiry: '30' }, now, false)).toEqual({ expires_at: inDays(30) })
  })

  test('an expired token is renamed without its old expiry, which the server would refuse', () => {
    const expired = apiToken({ expired: true, expires_at: daysAgo(2) })
    const patch = tokenPatch(expired, { ...tokenFormOf(expired), name: 'Tablet' }, now, false)
    expect(patch).toStrictEqual({ name: 'Tablet' })
  })

  test('null clears', () => {
    const patch = tokenPatch(
      limited,
      { ...tokenFormOf(limited), admin: true, expiry: 'never', use: 'full' },
      now,
      true,
    )
    expect(patch).toStrictEqual({ expires_at: null, scopes: null })
  })

  test('nothing is sent for a choice nobody made', () => {
    for (const scopes of [['account'], ['read', 'admin']]) {
      const token = apiToken({ scopes })
      expect(tokenPatch(token, tokenFormOf(token), now, false)).toBeNull()
    }
    const full = apiToken()
    for (const isAdmin of [true, false]) {
      expect(tokenPatch(full, { ...tokenFormOf(full), ...chooseUse('full', full) }, now, isAdmin)).toBeNull()
      const renamed = { ...tokenFormOf(full), name: 'Tablet' }
      expect(tokenPatch(full, renamed, now, isAdmin)).toEqual({ name: 'Tablet' })
    }
    expect(tokenPatch(full, { ...tokenFormOf(full), admin: false }, now, true)).toEqual({
      scopes: ['account'],
    })
  })

  test('a token of someone who is no admin any more is renamed, and loses that scope with the next change', () => {
    const only = apiToken({ scopes: ['admin'] })
    expect(tokenPatch(only, tokenFormOf(only), now, false)).toBeNull()
    expect(tokenPatch(only, { ...tokenFormOf(only), name: 'Tablet' }, now, false)).toEqual({ name: 'Tablet' })

    const both = apiToken({ scopes: ['read', 'admin'] })
    expect(tokenPatch(both, { ...tokenFormOf(both), name: 'Tablet' }, now, false)).toEqual({ name: 'Tablet' })
    const more = { ...tokenFormOf(both), areas: ['read', 'write:food'] as const }
    expect(tokenPatch(both, more, now, false)).toEqual({ scopes: ['read', 'write:food'] })
    const justRead = { ...tokenFormOf(both), ...chooseUse('read', both) }
    expect(tokenPatch(both, justRead, now, false)).toEqual({ scopes: ['read'] })
  })

  test('an unknown scope is not overwritten by a rename', () => {
    const token = apiToken({ scopes: ['source:later'] })
    expect(tokenPatch(token, { ...tokenFormOf(token), name: 'Tablet' }, now, false)).toStrictEqual({
      name: 'Tablet',
    })
  })

  test('sends nothing while no part is ticked', () => {
    const token = apiToken({ scopes: ['write:food'] })
    expect(tokenPatch(token, { ...tokenFormOf(token), areas: [], name: 'Tablet' }, now, false)).toBeNull()
  })

  test.each<[string, { name?: string; source?: null; expiry?: ExpiryChoice; date?: string }]>([
    ['no name', { name: ' ' }],
    ['a source still to be chosen', { name: 'Tablet', source: null }],
    ['a date still to be chosen', { expiry: 'date', name: 'Tablet' }],
    ['a date that is not offered', { date: '2026-12-28', expiry: 'date', name: 'Tablet' }],
  ])('sends nothing with %s', (_name, change) => {
    expect(tokenPatch(limited, { ...tokenFormOf(limited), ...change }, now, false)).toBeNull()
  })
})
