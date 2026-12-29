import { describe, expect, it } from 'vitest'

import {
  APP_CANNOT_ASK,
  BROWSER_WITHOUT_PASSKEYS,
  confirmView,
  otherAccountText,
  passkeyErrorText,
  passwordErrorText,
} from './confirm-view'

const refusal = 'Log out, log in again.'
const provider = { display_name: 'Google', id: 'google', login_hint: null }
const page = { embedded: false, otherAccount: false, passkeys: true, refusal }
const app = { ...page, embedded: true }
const bobs = { ...page, otherAccount: true }
const ways = { passkey: false, password: false, providers: [] as (typeof provider)[] }

describe('confirmView', () => {
  it.each([
    ['only a password', { ...ways, password: true }, page, ['password']],
    ['only a passkey', { ...ways, passkey: true }, page, ['passkey']],
    ['only a provider', { ...ways, providers: [provider] }, page, ['Google']],
    [
      'every way',
      { passkey: true, password: true, providers: [provider] },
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
    ['a password, in the app', { ...ways, passkey: true, password: true }, app, ['password']],
    ['a passkey, in the app', { ...ways, passkey: true }, app, APP_CANNOT_ASK],
    ['a provider, in the app', { ...ways, providers: [provider] }, app, APP_CANNOT_ASK],
    [
      'every way, while the browser holds another account',
      { passkey: true, password: true, providers: [provider] },
      bobs,
      ['password', 'passkey'],
    ],
    [
      'only a provider, while the browser holds another account',
      { ...ways, providers: [provider] },
      bobs,
      refusal,
    ],
    ['ways the server did not say', null, page, ['password', 'passkey']],
    ['ways the server did not say, in the app', null, app, ['password']],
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
  })
})
