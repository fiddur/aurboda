import { describe, expect, test } from 'vitest'

import {
  canRemovePassword,
  passkeyAdvice,
  passwordChangedMessage,
  passwordFormError,
  passwordRemovedMessage,
} from './password-change'

describe('passwordFormError', () => {
  test('needs both passwords and a matching repeat', () => {
    expect(passwordFormError('', 'new', 'new')).not.toBeNull()
    expect(passwordFormError('old', '', '')).not.toBeNull()
    expect(passwordFormError('old', 'new', 'neW')).toBe('The new passwords do not match.')
    expect(passwordFormError('old', 'new', 'new')).toBeNull()
  })

  test('keeps spaces as typed', () => {
    expect(passwordFormError('old', ' new ', 'new')).toBe('The new passwords do not match.')
  })
})

describe('passwordChangedMessage', () => {
  test('in a browser, says other devices were signed out, the Android app included', () => {
    const message = passwordChangedMessage(false, false)
    expect(message).toContain('Every other device and browser was signed out')
    expect(message).toContain('The Android app was signed out too.')
    expect(message).not.toContain('The app will ask')
    expect(message).not.toContain('stays signed in')
  })

  test('in the app that took the new token, says the app stays signed in', () => {
    const message = passwordChangedMessage(true, true)
    expect(message).toContain('Every other device and browser was signed out')
    expect(message).toContain('The app stays signed in.')
    expect(message).not.toContain('The Android app was signed out')
    expect(message).not.toContain('The app will ask')
  })

  test('in an app that could not take the token, says it will ask to sign in again', () => {
    const message = passwordChangedMessage(true, false)
    expect(message).toContain('The app will ask you to sign in again')
    expect(message).not.toContain('stays signed in')
    expect(message).not.toContain('The Android app was signed out')
  })
})

describe('passwordRemovedMessage', () => {
  test('says how to sign in from now on, and whether the app keeps its session', () => {
    expect(passwordRemovedMessage(false, false)).toContain('Sign in with your passkeys and sign-in providers')
    expect(passwordRemovedMessage(true, true)).toContain('The app stays signed in.')
    expect(passwordRemovedMessage(true, false)).toContain('The app will ask you to sign in again.')
  })
})

describe('canRemovePassword', () => {
  const links = (count: number, loginMethods: number, provider_enabled = true) => ({
    links: Array.from({ length: count }, () => ({ provider_enabled })),
    login_methods: loginMethods,
  })

  test('only with a password and a passkey or a linked provider', () => {
    expect(canRemovePassword(links(0, 2), [{}])).toBe(true)
    expect(canRemovePassword(links(1, 2), [])).toBe(true)
    expect(canRemovePassword(links(0, 1), [])).toBe(false)
    expect(canRemovePassword(links(1, 2), [{}])).toBe(false)
  })

  test('a link to a provider that is turned off is no other way in', () => {
    expect(canRemovePassword(links(1, 1, false), [])).toBe(false)
    expect(canRemovePassword(links(1, 1, false), [{}])).toBe(false)
    expect(canRemovePassword(links(1, 2, false), [{}])).toBe(true)
  })

  test('not before both lists are loaded', () => {
    expect(canRemovePassword(undefined, [{}])).toBe(false)
    expect(canRemovePassword(links(0, 2), undefined)).toBe(false)
  })
})

test('passkeyAdvice offers a passkey only once the list is known to be empty', () => {
  expect(passkeyAdvice(undefined)).toBe('unavailable')
  expect(passkeyAdvice([])).toBe('offer')
  expect(passkeyAdvice([{}])).toBe('has')
})
