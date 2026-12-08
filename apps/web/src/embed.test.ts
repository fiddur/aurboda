import { describe, expect, test } from 'vitest'

import {
  computeEmbedded,
  computePlayStoreBuild,
  NATIVE_AUTH_EVENT,
  parseNativeAuth,
  readNativeAuth,
} from './embed'

describe('computeEmbedded', () => {
  test('true when the embed query flag is set', () => {
    expect(computeEmbedded('?embed=1', null)).toBe(true)
    expect(computeEmbedded('?foo=bar&embed=1', null)).toBe(true)
  })

  test('true when a previously-detected flag is stored', () => {
    expect(computeEmbedded('', '1')).toBe(true)
    expect(computeEmbedded('?other=x', '1')).toBe(true)
  })

  test('false for a normal browser session', () => {
    expect(computeEmbedded('', null)).toBe(false)
    expect(computeEmbedded('?embed=0', null)).toBe(false)
    expect(computeEmbedded('?embed=true', null)).toBe(false)
  })
})

describe('computePlayStoreBuild', () => {
  test('true when the Google Play app sets the store flag', () => {
    expect(computePlayStoreBuild('?embed=1&store=play', null)).toBe(true)
    expect(computePlayStoreBuild('?store=play', null)).toBe(true)
  })

  test('true when a previously-detected flag is stored', () => {
    expect(computePlayStoreBuild('', 'play')).toBe(true)
    expect(computePlayStoreBuild('?embed=1', 'play')).toBe(true)
  })

  test('false for the GitHub and F-Droid apps and for a normal browser', () => {
    expect(computePlayStoreBuild('?embed=1', null)).toBe(false)
    expect(computePlayStoreBuild('', null)).toBe(false)
    expect(computePlayStoreBuild('?store=fdroid', null)).toBe(false)
    expect(computePlayStoreBuild('?store=Play', null)).toBe(false)
  })
})

describe('parseNativeAuth', () => {
  test('parses a full auth payload', () => {
    expect(parseNativeAuth('{"user":"fiddur","token":"abc","is_admin":true}')).toEqual({
      is_admin: true,
      token: 'abc',
      user: 'fiddur',
    })
  })

  test('tolerates a missing is_admin / user', () => {
    expect(parseNativeAuth('{"token":"abc"}')).toEqual({
      is_admin: undefined,
      token: 'abc',
      user: undefined,
    })
  })

  test('returns null without a usable token', () => {
    expect(parseNativeAuth('{"user":"fiddur"}')).toBeNull()
    expect(parseNativeAuth('{"token":""}')).toBeNull()
    expect(parseNativeAuth('{"token":123}')).toBeNull()
  })

  test('returns null for missing or malformed input', () => {
    expect(parseNativeAuth(null)).toBeNull()
    expect(parseNativeAuth(undefined)).toBeNull()
    expect(parseNativeAuth('')).toBeNull()
    expect(parseNativeAuth('not json')).toBeNull()
    expect(parseNativeAuth('[]')).toBeNull()
    expect(parseNativeAuth('"string"')).toBeNull()
  })
})

describe('readNativeAuth', () => {
  const withBridge = (bridge: Window['AurbodaNative'], read: () => unknown) => {
    const previous = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { AurbodaNative: bridge }
    try {
      return read()
    } finally {
      ;(globalThis as { window?: unknown }).window = previous
    }
  }

  test('reads the current payload on each call, so a changed is_admin is seen', () => {
    let payload = JSON.stringify({ token: 'fake-token', user: 'alice' })
    const bridge = { getAuth: () => payload }
    expect(withBridge(bridge, readNativeAuth)).toEqual({
      is_admin: undefined,
      token: 'fake-token',
      user: 'alice',
    })
    payload = JSON.stringify({ is_admin: true, token: 'fake-token', user: 'alice' })
    expect(withBridge(bridge, readNativeAuth)).toEqual({ is_admin: true, token: 'fake-token', user: 'alice' })
  })

  test('no bridge or a malformed payload gives null', () => {
    expect(withBridge(undefined, readNativeAuth)).toBeNull()
    expect(withBridge({ getAuth: () => 'not json' }, readNativeAuth)).toBeNull()
  })

  test('the event name matches the one the Android app dispatches', () => {
    expect(NATIVE_AUTH_EVENT).toBe('aurboda-native-auth')
  })
})
