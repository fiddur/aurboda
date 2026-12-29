import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  AUTH_HANDBACK_BRIDGE,
  canConfirmNatively,
  canCreatePasskeyNatively,
  canHandBackAuth,
  canStartNativeOidc,
  computeEmbedded,
  computePlayStoreBuild,
  confirmNatively,
  createPasskeyNatively,
  handBackAuthToNative,
  initialAuth,
  isNativePasskeyError,
  NATIVE_AUTH_EVENT,
  NATIVE_CONFIRM_BRIDGE,
  NATIVE_CONFIRM_PROVIDER_TIMEOUT_MS,
  NATIVE_OIDC_BRIDGE,
  NATIVE_PASSKEY_BRIDGE,
  NATIVE_PASSKEY_TIMEOUT_MS,
  type NativeReplyBridge,
  parseNativeAuth,
  parseNativeConfirmReply,
  parseNativePasskeyReply,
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

describe('parseNativePasskeyReply', () => {
  test('reads a created passkey for the request id', () => {
    expect(parseNativePasskeyReply(JSON.stringify({ id: 'r1', response_json: '{"id":"c"}' }), 'r1')).toEqual({
      response_json: '{"id":"c"}',
    })
  })

  test('reads an error, with and without a help link', () => {
    expect(
      parseNativePasskeyReply(
        JSON.stringify({ error: { code: 'cancelled', message: 'Passkey prompt was cancelled.' }, id: 'r1' }),
        'r1',
      ),
    ).toEqual({ error: { code: 'cancelled', message: 'Passkey prompt was cancelled.' } })
    expect(
      parseNativePasskeyReply(
        JSON.stringify({ error: { code: 'failed', help_url: 'https://x.test/h', message: 'No' }, id: 'r1' }),
        'r1',
      ),
    ).toEqual({ error: { code: 'failed', help_url: 'https://x.test/h', message: 'No' } })
  })

  test('ignores a reply to another request', () => {
    expect(parseNativePasskeyReply(JSON.stringify({ id: 'r2', response_json: '{}' }), 'r1')).toBeNull()
  })

  test('ignores anything malformed', () => {
    expect(parseNativePasskeyReply('not json', 'r1')).toBeNull()
    expect(parseNativePasskeyReply(42, 'r1')).toBeNull()
    expect(parseNativePasskeyReply(JSON.stringify(['r1']), 'r1')).toBeNull()
    expect(parseNativePasskeyReply(JSON.stringify({ id: 'r1' }), 'r1')).toBeNull()
    expect(parseNativePasskeyReply(JSON.stringify({ id: 'r1', response_json: 7 }), 'r1')).toBeNull()
    expect(parseNativePasskeyReply(JSON.stringify({ error: { code: 'failed' }, id: 'r1' }), 'r1')).toBeNull()
    expect(parseNativePasskeyReply(JSON.stringify({ error: 'failed', id: 'r1' }), 'r1')).toBeNull()
  })
})

type Listener = (event: { data: unknown }) => void

/** The app's end of an object it answers through, with [answer] as its reply to each request. */
const fakeBridge = <Request extends { id: string }>(answer?: (request: Request) => unknown) => {
  const listeners = new Set<Listener>()
  const posted: Request[] = []
  const reply = (message: unknown) => {
    for (const listener of listeners) listener({ data: JSON.stringify(message) })
  }
  const bridge: NativeReplyBridge = {
    addEventListener: (_type, listener) => void listeners.add(listener),
    postMessage: (message) => {
      const request = JSON.parse(message) as Request
      posted.push(request)
      if (answer) queueMicrotask(() => reply(answer(request)))
    },
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  }
  return { bridge, listeners, posted, reply }
}

describe('createPasskeyNatively', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const fakeApp = (answer?: (request: { id: string; options_json: string }) => unknown) => {
    const { bridge, ...app } = fakeBridge(answer)
    return { ...app, target: { AurbodaPasskey: bridge } }
  }

  test('posts the options with a valid id and resolves with the response for that id', async () => {
    const { listeners, posted, target } = fakeApp((request) => ({
      id: request.id,
      response_json: '{"ok":1}',
    }))
    await expect(createPasskeyNatively('{"challenge":"c"}', target)).resolves.toBe('{"ok":1}')
    expect(posted).toHaveLength(1)
    expect(posted[0].options_json).toBe('{"challenge":"c"}')
    expect(posted[0].id).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(listeners.size).toBe(0)
  })

  test('ignores replies to other requests', async () => {
    const { listeners, target } = fakeApp(() => ({ id: 'someone-else', response_json: '{}' }))
    vi.useFakeTimers()
    const created = createPasskeyNatively('{}', target, 1000)
    const outcome = created.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1000)
    const error = await outcome
    expect(isNativePasskeyError(error) && error.code).toBe('failed')
    expect(listeners.size).toBe(0)
  })

  test('rejects with the app error', async () => {
    const { target } = fakeApp((request) => ({
      error: { code: 'other_site', help_url: 'https://x.test/h', message: 'Not this server' },
      id: request.id,
    }))
    const error = await createPasskeyNatively('{}', target).catch((e: unknown) => e)
    expect(isNativePasskeyError(error)).toBe(true)
    expect(error).toMatchObject({
      code: 'other_site',
      help_url: 'https://x.test/h',
      message: 'Not this server',
    })
  })

  test('falls back to onmessage when the object has no listeners', async () => {
    const bridge: NativeReplyBridge = {
      onmessage: null,
      postMessage: (message) => {
        const { id } = JSON.parse(message) as { id: string }
        queueMicrotask(() => bridge.onmessage?.({ data: JSON.stringify({ id, response_json: 'r' }) }))
      },
    }
    await expect(createPasskeyNatively('{}', { AurbodaPasskey: bridge })).resolves.toBe('r')
    expect(bridge.onmessage).toBeNull()
  })

  test('rejects without the app object', async () => {
    const error = await createPasskeyNatively('{}', {}).catch((e: unknown) => e)
    expect(isNativePasskeyError(error) && error.code).toBe('unsupported')
  })

  test('canCreatePasskeyNatively tells whether the app object is there', () => {
    expect(canCreatePasskeyNatively({ AurbodaPasskey: { postMessage: () => {} } })).toBe(true)
    expect(canCreatePasskeyNatively({})).toBe(false)
  })

  test('the object name matches the one the Android app installs', () => {
    expect(NATIVE_PASSKEY_BRIDGE).toBe('AurbodaPasskey')
  })
})

describe('parseNativeConfirmReply', () => {
  test('reads the token with its account, or the error with the account it names', () => {
    expect(parseNativeConfirmReply('{"id":"r1","token":"t","username":"ada"}', 'r1')).toEqual({
      token: 't',
      username: 'ada',
    })
    expect(
      parseNativeConfirmReply(
        '{"id":"r1","error":{"code":"other_account","message":"m","username":"bob"}}',
        'r1',
      ),
    ).toEqual({ error: { code: 'other_account', message: 'm', username: 'bob' } })
    expect(
      parseNativeConfirmReply(
        '{"id":"r1","error":{"code":"other_account","message":"m","username":7}}',
        'r1',
      ),
    ).toEqual({ error: { code: 'other_account', message: 'm' } })
  })

  test('ignores a reply to another request, and anything malformed', () => {
    expect(parseNativeConfirmReply('{"id":"r2","token":"t","username":"ada"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"token":"t","username":"ada"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1","token":"","username":"ada"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1","token":7,"username":"ada"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1","token":"t"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1","token":"t","username":7}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1","error":{"code":"failed"}}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('{"id":"r1"}', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('not json', 'r1')).toBeNull()
    expect(parseNativeConfirmReply('null', 'r1')).toBeNull()
    expect(parseNativeConfirmReply({ id: 'r1', token: 't', username: 'ada' }, 'r1')).toBeNull()
  })
})

describe('confirmNatively', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  type Request = { id: string; method: string; provider_id?: string; login_hint?: string }
  const fakeApp = (answer?: (request: Request) => unknown) => {
    const { bridge, ...app } = fakeBridge(answer)
    return { ...app, target: { AurbodaConfirm: bridge } }
  }

  test('asks for a passkey under an id of its own, and answers with the token', async () => {
    const { listeners, posted, target } = fakeApp(({ id }) => ({ id, token: 't', username: 'ada' }))
    await expect(confirmNatively({ method: 'passkey' }, target)).resolves.toEqual({
      token: 't',
      username: 'ada',
    })
    await confirmNatively({ method: 'passkey' }, target)
    expect(posted[0]).toEqual({ id: posted[0].id, method: 'passkey' })
    expect(posted[0].id).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(posted[1].id).not.toBe(posted[0].id)
    expect(listeners.size).toBe(0)
  })

  test('asks for a provider, with the email when there is one', async () => {
    const { posted, target } = fakeApp(({ id }) => ({ id, token: 't', username: 'ada' }))
    await confirmNatively({ login_hint: 'a@b.se', method: 'provider', provider_id: 'google' }, target)
    await confirmNatively({ method: 'provider', provider_id: 'work' }, target)
    expect(posted).toEqual([
      { id: posted[0].id, login_hint: 'a@b.se', method: 'provider', provider_id: 'google' },
      { id: posted[1].id, method: 'provider', provider_id: 'work' },
    ])
  })

  test.each(['cancelled', 'other_account', 'not_linked', 'unsupported', 'replaced', 'failed'])(
    'answers with the app error %s',
    async (code) => {
      const { target } = fakeApp(({ id }) => ({ error: { code, message: 'm' }, id }))
      await expect(confirmNatively({ method: 'passkey' }, target)).resolves.toEqual({
        error: { code, message: 'm' },
      })
    },
  )

  test('hears only the reply to its own request', async () => {
    const { listeners, posted, reply, target } = fakeApp()
    const answers: unknown[] = []
    const first = confirmNatively({ method: 'passkey' }, target).then((answer) =>
      answers.push(['first', answer]),
    )
    const second = confirmNatively({ method: 'passkey' }, target).then((answer) =>
      answers.push(['second', answer]),
    )
    reply({ id: 'someone-else', token: 'x', username: 'ada' })
    reply({ id: posted[1].id, token: 't2', username: 'ada' })
    await second
    expect(answers).toEqual([['second', { token: 't2', username: 'ada' }]])
    expect(listeners.size).toBe(1)
    reply({ id: posted[0].id, token: 't1', username: 'ada' })
    await first
    expect(answers[1]).toEqual(['first', { token: 't1', username: 'ada' }])
    expect(listeners.size).toBe(0)
  })

  test.each([
    ['a passkey', { method: 'passkey' } as const, NATIVE_PASSKEY_TIMEOUT_MS],
    [
      'a provider, as long as the server waits for it',
      { method: 'provider', provider_id: 'google' } as const,
      NATIVE_CONFIRM_PROVIDER_TIMEOUT_MS,
    ],
  ])('says when the app did not answer in time for %s', async (_label, request, timeoutMs) => {
    vi.useFakeTimers()
    const { listeners, target } = fakeApp()
    const answered = vi.fn()
    void confirmNatively(request, target).then(answered)
    await vi.advanceTimersByTimeAsync(timeoutMs - 1)
    expect(answered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toHaveBeenCalledExactlyOnceWith({
      error: { code: 'failed', message: 'The app did not answer in time. Try again.' },
    })
    expect(listeners.size).toBe(0)
  })

  test('says when the app cannot be asked', async () => {
    const throws = () => {
      throw new Error('gone')
    }
    await expect(
      confirmNatively({ method: 'passkey' }, { AurbodaConfirm: { postMessage: throws } }),
    ).resolves.toMatchObject({ error: { code: 'failed' } })
    await expect(confirmNatively({ method: 'passkey' }, {})).resolves.toMatchObject({
      error: { code: 'unsupported' },
    })
  })

  test('canConfirmNatively tells whether the app object is there', () => {
    expect(canConfirmNatively({ AurbodaConfirm: { postMessage: () => {} } })).toBe(true)
    expect(canConfirmNatively({})).toBe(false)
  })

  test('the object name matches the one the Android app installs', () => {
    expect(NATIVE_CONFIRM_BRIDGE).toBe('AurbodaConfirm')
  })
})
