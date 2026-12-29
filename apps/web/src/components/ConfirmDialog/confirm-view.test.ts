import { describe, expect, it } from 'vitest'

import {
  APP_CANNOT_ASK,
  appErrorText,
  BROWSER_WITHOUT_PASSKEYS,
  confirmView,
  otherAccountText,
  passkeyErrorText,
  passwordErrorText,
  waitStartedText,
} from './confirm-view'

const refusal = 'Log out, log in again.'
const provider = { display_name: 'Google', id: 'google', login_hint: null }
const page = { appSignsIn: false, embedded: false, otherAccount: false, passkeys: true, refusal }
/** The WebView has no passkeys of its own. */
const oldApp = { ...page, embedded: true, passkeys: false }
const app = { ...oldApp, appSignsIn: true }
const bobs = { ...page, otherAccount: true }
const bobsApp = { ...app, otherAccount: true }
const ways = {
  passkey: false,
  password: false,
  providers: [] as (typeof provider)[],
  recovery_email: false,
  wait_until: null,
}

describe('confirmView', () => {
  it.each([
    ['only a password', { ...ways, password: true }, page, ['password']],
    ['only a passkey', { ...ways, passkey: true }, page, ['passkey']],
    ['only a provider', { ...ways, providers: [provider] }, page, ['Google']],
    [
      'every way',
      { ...ways, passkey: true, password: true, providers: [provider] },
      page,
      ['password', 'passkey', 'Google'],
    ],
    ['no usable way', ways, page, refusal],
    [
      'a passkey, in a browser without',
      { ...ways, passkey: true },
      { ...page, passkeys: false },
      BROWSER_WITHOUT_PASSKEYS,
    ],
    [
      'a passkey and a password, in a browser without passkeys',
      { ...ways, passkey: true, password: true },
      { ...page, passkeys: false },
      ['password'],
    ],
    [
      'a passkey and a provider, in a browser without passkeys',
      { ...ways, passkey: true, providers: [provider] },
      { ...page, passkeys: false },
      ['Google'],
    ],
    ['a password, in an older app', { ...ways, passkey: true, password: true }, oldApp, ['password']],
    [
      'a passkey, in an older app that shows a WebView with passkeys',
      { ...ways, passkey: true },
      { ...oldApp, passkeys: true },
      APP_CANNOT_ASK,
    ],
    ['a passkey, in an older app', { ...ways, passkey: true }, oldApp, APP_CANNOT_ASK],
    ['a provider, in an older app', { ...ways, providers: [provider] }, oldApp, APP_CANNOT_ASK],
    [
      'every way, in the app',
      { ...ways, passkey: true, password: true, providers: [provider] },
      app,
      ['password', 'passkey', 'Google'],
    ],
    ['a passkey, in the app', { ...ways, passkey: true }, app, ['passkey']],
    ['a provider, in the app', { ...ways, providers: [provider] }, app, ['Google']],
    ['no usable way, in the app', ways, app, refusal],
    [
      'every way, while the browser holds another account',
      { ...ways, passkey: true, password: true, providers: [provider] },
      bobs,
      ['password', 'passkey'],
    ],
    [
      'only a provider, while the browser holds another account',
      { ...ways, providers: [provider] },
      bobs,
      refusal,
    ],
    [
      'every way, while the app holds another account',
      { ...ways, passkey: true, password: true, providers: [provider] },
      bobsApp,
      ['password'],
    ],
    ['a passkey, while the app holds another account', { ...ways, passkey: true }, bobsApp, refusal],
    ['ways the server did not say', null, page, ['password', 'passkey']],
    ['ways the server did not say, in an older app', null, oldApp, ['password']],
    ['ways the server did not say, in the app', null, app, ['password', 'passkey']],
  ])('%s', (_label, given, here, expected) => {
    const view = confirmView(given, here)
    const offered = [
      view.password && 'password',
      view.passkey && 'passkey',
      ...view.providers.map(({ display_name }) => display_name),
    ].filter(Boolean)
    expect(view.note ?? offered).toEqual(expected)
    if (view.note) expect(offered).toEqual([])
  })
})

describe('what else the prompt offers', () => {
  const FROM = '2027-01-01T10:53:20.000Z'
  const waiting = { ...ways, recovery_email: true, wait_until: FROM }
  const { wait_until: _, ...fromOlderServer } = { ...ways, recovery_email: true }

  it.each([
    ['without an address', ways, page, { canWait: true, email: false, waitUntil: null }],
    [
      'with a confirmed address',
      { ...ways, recovery_email: true },
      page,
      { canWait: true, email: true, waitUntil: null },
    ],
    ['while a wait runs', waiting, page, { canWait: true, email: true, waitUntil: FROM }],
    ['while a wait runs, in the app', waiting, app, { canWait: true, email: true, waitUntil: FROM }],
    ['when the server did not say', null, page, { canWait: true, email: false, waitUntil: null }],
    ['from an older server', fromOlderServer, page, { canWait: true, email: true, waitUntil: null }],
    [
      'while the browser holds another account',
      waiting,
      bobs,
      { canWait: false, email: true, waitUntil: null },
    ],
    [
      'while the app holds another account',
      waiting,
      bobsApp,
      { canWait: false, email: true, waitUntil: null },
    ],
  ])('%s', (_label, given, here, expected) => {
    expect(confirmView(given, here)).toMatchObject(expected)
  })

  it('says from when a wait lets the session go on, in local time', () => {
    const local = new Date(FROM).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    expect(waitStartedText(FROM)).toBe(
      `You can do this step from ${local}, for three days. Until then, stay logged in here.`,
    )
    expect(waitStartedText(null)).toBe('You can do this step now. Cancel, and start it again.')
  })
})

describe('error texts', () => {
  it.each([
    ['a wrong password', { error: 'unauthorized', status: 401 }, 'That password is not right. Try again.'],
    [
      'too many tries',
      { error: 'Too many. Try again in 5 minutes.', status: 429 },
      'Too many. Try again in 5 minutes.',
    ],
    [
      'no network',
      { error: 'Login failed', reason: 'no_answer' as const },
      'The server did not answer. Try again.',
    ],
  ])('%s', (_label, failure, text) => {
    expect(passwordErrorText(failure)).toBe(text)
  })

  it.each([
    [
      'a passkey prompt that was closed',
      { error: 'Cancelled', reason: 'passkey_unused' as const },
      'The passkey was not used. Try again, or pick another way.',
    ],
    ['an unknown passkey', { error: 'Unknown credential', status: 401 }, 'Unknown credential'],
    [
      'no network',
      { error: 'Network Error', reason: 'no_answer' as const },
      'The server did not answer. Try again.',
    ],
  ])('%s', (_label, failure, text) => {
    expect(passkeyErrorText(failure)).toBe(text)
  })

  it('another account', () => {
    expect(otherAccountText('bob', 'alice')).toBe(
      'That belongs to the account bob. Use one that belongs to alice.',
    )
    expect(otherAccountText(undefined, 'alice')).toBe(
      'That belongs to another account. Use one that belongs to alice.',
    )
  })

  it.each([
    ['cancelled', 'The passkey was not used. Try again, or pick another way.'],
    ['not_linked', 'That sign-in is not linked to your account. Try again with the one you linked.'],
    ['other_account', 'That belongs to the account bob. Use one that belongs to alice.'],
    ['no_answer', 'The server did not answer. Try again.'],
    ['replaced', null],
    ['unsupported', 'From the app.'],
    ['failed', 'From the app.'],
    ['something_new', 'From the app.'],
  ])('the app says %s', (code, text) => {
    expect(appErrorText({ code, message: 'From the app.', username: 'bob' }, 'alice')).toBe(text)
  })
})
