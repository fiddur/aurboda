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
  test('says other devices were signed out, and in the app that it signs out too', () => {
    expect(passwordChangedMessage(false)).toContain('Every other device and browser was signed out')
    expect(passwordChangedMessage(false)).not.toContain('The app will ask')
    expect(passwordChangedMessage(true)).toContain('The app will ask you to sign in again')
  })
})
