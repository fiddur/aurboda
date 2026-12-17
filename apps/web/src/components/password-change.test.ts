import { describe, expect, test } from 'vitest'

import { passwordChangedMessage, passwordFormError } from './password-change'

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
