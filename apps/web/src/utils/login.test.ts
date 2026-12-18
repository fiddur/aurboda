import type { OidcPublicProvider } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { isAbortedCeremony, loginNextAction, signupProviderForEmail } from './login'

const google: OidcPublicProvider = {
  allow_signup: true,
  display_name: 'Google',
  id: 'google',
  preset: 'google',
}
const work: OidcPublicProvider = { allow_signup: false, display_name: 'Work', id: 'work', preset: null }

describe('loginNextAction', () => {
  test('password, with the linked providers or none', () => {
    expect(loginNextAction({ providers: [google], step: 'password', success: true })).toEqual({
      kind: 'password',
      providers: [google],
    })
    expect(loginNextAction({ step: 'password', success: true })).toEqual({ kind: 'password', providers: [] })
  })

  test('one provider is started at once, with the hint when there is one', () => {
    expect(
      loginNextAction({
        login_hint: 'ada@example.org',
        providers: [google],
        step: 'provider',
        success: true,
      }),
    ).toEqual({ kind: 'start_provider', login_hint: 'ada@example.org', provider: google })
    expect(loginNextAction({ providers: [work], step: 'provider', success: true })).toEqual({
      kind: 'start_provider',
      login_hint: undefined,
      provider: work,
    })
  })

  test('several providers are offered to choose from', () => {
    expect(loginNextAction({ providers: [google, work], step: 'provider', success: true })).toEqual({
      kind: 'choose_provider',
      login_hint: undefined,
      providers: [google, work],
    })
  })

  test('a provider step with no provider falls back to the password', () => {
    expect(loginNextAction({ providers: [], step: 'provider', success: true })).toEqual({
      kind: 'password',
      providers: [],
    })
  })

  test('no_provider', () => {
    expect(loginNextAction({ step: 'no_provider', success: true })).toEqual({ kind: 'no_provider' })
  })
})

describe('signupProviderForEmail', () => {
  test('a found provider that allows signup takes over; anything else does not', () => {
    expect(signupProviderForEmail({ found: true, provider: google, success: true })).toBe(google)
    expect(signupProviderForEmail({ found: true, provider: work, success: true })).toBeNull()
    expect(signupProviderForEmail({ found: false, success: true })).toBeNull()
    expect(signupProviderForEmail(null)).toBeNull()
  })
})

describe('isAbortedCeremony', () => {
  test('an abort, by name or by the library code', () => {
    expect(isAbortedCeremony({ name: 'AbortError' })).toBe(true)
    expect(isAbortedCeremony({ code: 'ERROR_CEREMONY_ABORTED', name: 'Error' })).toBe(true)
    expect(isAbortedCeremony({ name: 'NotAllowedError' })).toBe(false)
    expect(isAbortedCeremony(undefined)).toBe(false)
  })
})
