import { describe, expect, test } from 'vitest'

import { passwordWeakness, passwordWeaknessMessage } from './password-advice'

describe('passwordWeakness', () => {
  test('says nothing before anything is typed', () => {
    expect(passwordWeakness('')).toBeNull()
    expect(passwordWeakness('', '')).toBeNull()
  })

  test('calls fewer than twelve characters short', () => {
    expect(passwordWeakness('k')).toBe('short')
    expect(passwordWeakness('kv7mq2xw9tz')).toBe('short')
    expect(passwordWeakness('kv7mq2xw9tzb')).toBeNull()
  })

  test('counts an emoji as one character', () => {
    expect(passwordWeakness('kv7mq2xw9t🐢')).toBe('short')
    expect(passwordWeakness('kv7mq2xw9tz🐢')).toBeNull()
  })

  test.each(['password', 'PassWord', 'QWERTY', '123456', 'Aurboda', 'passwordpassword'])(
    'calls the much used %s common',
    (password) => {
      expect(passwordWeakness(password)).toBe('common')
    },
  )

  test('calls one character repeated common', () => {
    expect(passwordWeakness('aaaaaaaaaaaaaa')).toBe('common')
    expect(passwordWeakness('🐢🐢🐢🐢🐢🐢🐢🐢🐢🐢🐢🐢')).toBe('common')
  })

  test('calls the username common, in any letter case', () => {
    expect(passwordWeakness('Long_Distance_Runner', 'long_distance_runner')).toBe('common')
    expect(passwordWeakness('long_distance_runner', 'someone_else')).toBeNull()
    expect(passwordWeakness('long_distance_runner')).toBeNull()
  })

  test('accepts a long phrase', () => {
    expect(passwordWeakness('seven herons over the quay', 'alice')).toBeNull()
  })
})

test('passwordWeaknessMessage', () => {
  expect(passwordWeaknessMessage('short')).toBe(
    'Short passwords are easy to guess. Twelve characters or more is safer.',
  )
  expect(passwordWeaknessMessage('common')).toBe('This password is easy to guess.')
})
