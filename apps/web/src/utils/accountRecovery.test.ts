import { describe, expect, test } from 'vitest'

import {
  canResendVerification,
  emailStatus,
  linkToken,
  newPasswordProblem,
  recoveryHoldText,
} from './accountRecovery'

describe('linkToken', () => {
  test('reads the trimmed token, or null without one', () => {
    expect(linkToken({ token: ' abc ' })).toBe('abc')
    expect(linkToken({ token: '' })).toBeNull()
    expect(linkToken({})).toBeNull()
  })
})

describe('newPasswordProblem', () => {
  test('needs a password typed the same twice', () => {
    expect(newPasswordProblem('', '')).toBe('Enter a new password')
    expect(newPasswordProblem('secret', 'secrет')).toBe('The passwords do not match')
    expect(newPasswordProblem('secret', 'secret')).toBeNull()
  })
})

describe('recoveryHoldText', () => {
  const at = '2026-12-28T12:00:00.000Z'
  const local = new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

  test('says from when, in local time', () => {
    expect(recoveryHoldText({ email: 'a@example.test', recovery_available_at: at })).toBe(
      `Can be used to recover the account from ${local}.`,
    )
  })

  test('speaks of a future address when there is none', () => {
    expect(recoveryHoldText({ email: null, recovery_available_at: at })).toBe(
      `An address added now can be used to recover the account from ${local}.`,
    )
  })

  test('says nothing without a hold', () => {
    expect(recoveryHoldText({ email: 'a@example.test', recovery_available_at: null })).toBeNull()
    expect(recoveryHoldText(undefined)).toBeNull()
  })
})

describe('emailStatus and canResendVerification', () => {
  test('no address has no status and no resend', () => {
    const state = { email: null, email_enabled: true, verified: false }
    expect(emailStatus(state)).toBeNull()
    expect(canResendVerification(state)).toBe(false)
  })

  test('a verified address offers no resend', () => {
    const state = { email: 'me@example.com', email_enabled: true, verified: true }
    expect(emailStatus(state)).toBe('verified')
    expect(canResendVerification(state)).toBe(false)
  })

  test('an unverified address offers a resend only when the server sends mail', () => {
    const state = { email: 'me@example.com', email_enabled: true, verified: false }
    expect(emailStatus(state)).toBe('unverified')
    expect(canResendVerification(state)).toBe(true)
    expect(canResendVerification({ ...state, email_enabled: false })).toBe(false)
  })
})
