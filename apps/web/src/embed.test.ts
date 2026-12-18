import { describe, expect, test } from 'vitest'

import {
  AUTH_HANDBACK_BRIDGE,
  canHandBackAuth,
  canStartNativeOidc,
  computeEmbedded,
  computePlayStoreBuild,
  handBackAuthToNative,
  initialAuth,
  NATIVE_AUTH_EVENT,
  NATIVE_OIDC_BRIDGE,
  parseNativeAuth,
  readNativeAuth,
  startNativeOidc,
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

describe('handBackAuthToNative', () => {
  test('posts the token as JSON and says it was handed back', () => {
    const posted: string[] = []
    const target = { AurbodaAuthHandback: { postMessage: (message: string) => void posted.push(message) } }

    expect(handBackAuthToNative('new-token', target)).toBe(true)
    expect(posted).toEqual(['{"token":"new-token"}'])
  })

  test('false without the app object', () => {
    expect(handBackAuthToNative('new-token', {})).toBe(false)
  })

  test('false when posting throws', () => {
    const target = {
      AurbodaAuthHandback: {
        postMessage: () => {
          throw new Error('gone')
        },
      },
    }
    expect(handBackAuthToNative('new-token', target)).toBe(false)
  })

  test('canHandBackAuth tells whether the app object is there', () => {
    expect(canHandBackAuth({ AurbodaAuthHandback: { postMessage: () => {} } })).toBe(true)
    expect(canHandBackAuth({})).toBe(false)
  })

  test('the object name matches the one the Android app installs', () => {
    expect(AUTH_HANDBACK_BRIDGE).toBe('AurbodaAuthHandback')
  })
})

describe('startNativeOidc', () => {
  const recorder = () => {
    const posted: string[] = []
    return {
      posted,
      target: { AurbodaOidc: { postMessage: (message: string) => void posted.push(message) } },
    }
  }

  test('posts a link request as JSON', () => {
    const { posted, target } = recorder()
    expect(startNativeOidc({ action: 'link', provider_id: 'google' }, target)).toBe(true)
    expect(posted.map((m) => JSON.parse(m))).toEqual([{ action: 'link', provider_id: 'google' }])
  })

  test('posts a signup request, with and without an invitation', () => {
    const { posted, target } = recorder()
    expect(startNativeOidc({ action: 'signup', invitation: 'inv-1', provider_id: 'google' }, target)).toBe(
      true,
    )
    expect(startNativeOidc({ action: 'signup', provider_id: 'google' }, target)).toBe(true)
    expect(posted.map((m) => JSON.parse(m))).toEqual([
      { action: 'signup', invitation: 'inv-1', provider_id: 'google' },
      { action: 'signup', provider_id: 'google' },
    ])
  })

  test('carries the email the visitor typed as login_hint', () => {
    const { posted, target } = recorder()
    startNativeOidc({ action: 'link', login_hint: 'ada@example.org', provider_id: 'dyn-1' }, target)
    startNativeOidc({ action: 'signup', login_hint: 'ada@example.org', provider_id: 'dyn-1' }, target)
    expect(posted.map((m) => JSON.parse(m))).toEqual([
      { action: 'link', login_hint: 'ada@example.org', provider_id: 'dyn-1' },
      { action: 'signup', login_hint: 'ada@example.org', provider_id: 'dyn-1' },
    ])
  })

  test('false without the app object', () => {
    expect(startNativeOidc({ action: 'link', provider_id: 'google' }, {})).toBe(false)
  })

  test('false when posting throws', () => {
    const target = {
      AurbodaOidc: {
        postMessage: () => {
          throw new Error('gone')
        },
      },
    }
    expect(startNativeOidc({ action: 'link', provider_id: 'google' }, target)).toBe(false)
  })

  test('canStartNativeOidc tells whether the app object is there', () => {
    expect(canStartNativeOidc({ AurbodaOidc: { postMessage: () => {} } })).toBe(true)
    expect(canStartNativeOidc({})).toBe(false)
  })

  test('the object name matches the one the Android app installs', () => {
    expect(NATIVE_OIDC_BRIDGE).toBe('AurbodaOidc')
  })
})

describe('initialAuth', () => {
  const saved = JSON.stringify({ token: 'stored-token', user: 'alice' })

  test('embedded, ignores stored credentials: the bridge or nothing', () => {
    expect(initialAuth(true, null, saved)).toEqual({})
    expect(initialAuth(true, { token: 'app-token', user: 'bob' }, saved)).toEqual({
      token: 'app-token',
      user: 'bob',
    })
  })

  test('in a browser, reads the stored credentials', () => {
    expect(initialAuth(false, null, saved)).toEqual({ token: 'stored-token', user: 'alice' })
    expect(initialAuth(false, null, null)).toEqual({})
  })

  test('malformed stored credentials give nothing', () => {
    expect(initialAuth(false, null, 'not json')).toEqual({})
    expect(initialAuth(false, null, 'null')).toEqual({})
  })
})
