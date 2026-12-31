import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Embed from '../embed'
import type * as AuthState from './auth'

import { isEmbedded, readNativeAuth } from '../embed'

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<{ AxiosError: typeof AxiosError; default: typeof axios }>()
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn() } }
})
const { cancelCeremony, startAuthentication } = vi.hoisted(() => ({
  cancelCeremony: vi.fn(),
  startAuthentication: vi.fn(),
}))
vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthnAutofill: async () => true,
  startAuthentication,
  WebAuthnAbortService: { cancelCeremony },
}))
vi.mock('../utils/passkeyCreate', () => ({ createPasskey: async () => '{}' }))
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../embed', async (importOriginal) => ({
  ...(await importOriginal<typeof Embed>()),
  isEmbedded: vi.fn(() => false),
  readNativeAuth: vi.fn(() => null),
}))

const PASSWORD = 'correct horse battery staple'

const failedRequest = (status?: number) => {
  const config = {
    data: JSON.stringify({ password: PASSWORD, username: 'alice' }),
    headers: {},
    method: 'post',
    url: 'http://api.test/login',
  } as unknown as InternalAxiosRequestConfig
  const response =
    status === undefined
      ? undefined
      : ({
          config,
          data: { error: 'Invalid credentials' },
          headers: {},
          status,
          statusText: '',
        } as AxiosResponse)
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, { body: PASSWORD }, response)
}

let state: typeof AuthState

beforeAll(async () => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, value),
  })
  vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: () => {}, setItem: () => {} })
  state = await import('./auth')
})

afterEach(() => {
  vi.restoreAllMocks()
})

const logged = (calls: unknown[][]): string =>
  calls
    .map((args) => args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
    .join('\n')

describe('auth failure logging', () => {
  it('logs a failed login as a fixed message and the status, nothing from the request', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(axios.post).mockRejectedValueOnce(failedRequest(401))

    const result = await state.login('alice', PASSWORD)

    expect(result).toEqual({ error: 'Invalid credentials', success: false })
    expect(errorSpy.mock.calls).toEqual([['Login failed', 401]])
    expect(logged(errorSpy.mock.calls)).not.toContain(PASSWORD)
  })

  it('logs network for a signup that got no response', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(axios.post).mockRejectedValueOnce(failedRequest())

    await state.signup('alice', PASSWORD)

    expect(errorSpy.mock.calls).toEqual([['Signup failed', 'network']])
  })
})

describe('a new session', () => {
  const mine = { confirmed_for: 'a', token: 'mine', token_renewed_at: 5, user: 'alice' }
  const closed = Object.assign(new Error('The operation was not allowed.'), { name: 'NotAllowedError' })
  const passkeyAnswers = (verify: unknown) => {
    vi.mocked(axios.post)
      .mockResolvedValueOnce({ data: { options_json: '{}' } })
      .mockResolvedValueOnce(verify)
    startAuthentication.mockResolvedValueOnce({ id: 'credential' })
  }
  const verified = { data: { is_admin: true, token: 'new', username: 'bob', verified: true } }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(axios.post).mockReset()
    startAuthentication.mockReset()
    cancelCeremony.mockReset()
    state.auth.value = mine
  })

  it('asked for with a password is given back, not stored', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { is_admin: true, token: 'new' } })
    expect(await state.requestPasswordSession('alice', PASSWORD)).toEqual({
      addLoginMethod: false,
      session: { is_admin: true, token: 'new', user: 'alice' },
    })
    expect(state.auth.value).toBe(mine)
  })

  it('asked for with a passkey is given back, not stored', async () => {
    passkeyAnswers(verified)
    expect(await state.requestPasskeySession()).toEqual({
      session: { is_admin: true, token: 'new', user: 'bob' },
    })
    expect(state.auth.value).toBe(mine)
  })

  it.each([
    ['a password', () => state.login('bob', PASSWORD), { addLoginMethod: false, success: true }],
    ['a passkey', () => state.loginWithPasskey(), { success: true }],
    ['a passkey from the autofill', () => state.loginWithPasskeyAutofill(), { status: 'signed_in' }],
    ['a sign-up', () => state.signup('bob', PASSWORD), { success: true }],
    ['a sign-up with a passkey', () => state.signupWithPasskey('bob'), { success: true }],
  ])('of %s takes the place of the one before, with nothing left of that', async (_label, signIn, answer) => {
    startAuthentication.mockResolvedValue({ id: 'credential' })
    vi.mocked(axios.post).mockImplementation(async (url: string) => ({
      data: url.endsWith('/options')
        ? { options_json: '{}' }
        : { is_admin: true, token: 'new', username: 'bob', verified: true },
    }))
    expect(await signIn()).toEqual(answer)
    expect(state.auth.value).toEqual({ is_admin: true, token: 'new', user: 'bob' })
  })

  it('tells the login page when to offer another way to sign in', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { add_login_method: true, token: 'new' } })
    expect(await state.login('alice', PASSWORD)).toEqual({ addLoginMethod: true, success: true })
  })

  it.each([
    ['refused', failedRequest(401), { error: 'Invalid credentials', status: 401 }],
    ['not answered', failedRequest(), { error: 'Login failed', reason: 'no_answer', status: undefined }],
  ])('with a password that is %s says why', async (_label, error, failure) => {
    vi.mocked(axios.post).mockRejectedValueOnce(error)
    expect(await state.requestPasswordSession('alice', PASSWORD)).toEqual(failure)
    expect(state.auth.value).toBe(mine)
  })

  it('is not asked for with a passkey any more when it was called off while the options came', async () => {
    const wanted = new AbortController()
    vi.mocked(axios.post).mockImplementationOnce(async () => {
      wanted.abort()
      return { data: { options_json: '{}' } }
    })
    expect(await state.requestPasskeySession(wanted.signal)).toMatchObject({ reason: 'passkey_unused' })
    expect(startAuthentication).not.toHaveBeenCalled()
  })

  it('closes the browser’s passkey prompt when it is called off', async () => {
    const wanted = new AbortController()
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { options_json: '{}' } })
    startAuthentication.mockImplementationOnce(
      () => new Promise((_resolve, reject) => cancelCeremony.mockImplementationOnce(() => reject(closed))),
    )
    const result = state.requestPasskeySession(wanted.signal)
    await vi.waitFor(() => expect(startAuthentication).toHaveBeenCalled())
    expect(cancelCeremony).not.toHaveBeenCalled()
    wanted.abort()
    expect(await result).toMatchObject({ reason: 'passkey_unused' })
  })

  it('tells a passkey prompt that was closed from a server that did not answer', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { options_json: '{}' } })
    startAuthentication.mockRejectedValueOnce(closed)
    expect(await state.requestPasskeySession()).toEqual({
      error: 'Passkey prompt was cancelled or timed out.',
      reason: 'passkey_unused',
    })
    vi.mocked(axios.post).mockRejectedValueOnce(failedRequest())
    expect(await state.requestPasskeySession()).toMatchObject({ reason: 'no_answer' })
  })
})

it("keeps the app's session out of the storage of the browser", async () => {
  vi.resetModules()
  vi.stubGlobal('window', new EventTarget())
  vi.mocked(isEmbedded).mockReturnValueOnce(true)
  vi.mocked(readNativeAuth).mockReturnValueOnce({ token: 'a1', user: 'alice' })
  localStorage.setItem('auth', '{"token":"b1","user":"bob"}')
  const page: typeof AuthState = await import('./auth')
  expect(page.auth.value).toEqual({ token: 'a1', user: 'alice' })
  page.auth.value = { token: 'a2', user: 'alice' }
  expect(page.storedAuth()).toEqual({ token: 'b1', user: 'bob' })
})

describe('logout', () => {
  it.each([
    ['nothing when someone asked to', undefined, '{}'],
    ['only that it ended when it did so by itself', true, '{"session_ended":true}'],
  ])('keeps of the session %s, and the next page starts with nobody', async (_case, ended, kept) => {
    vi.resetModules()
    const page: typeof AuthState = await import('./auth')
    page.auth.value = { is_admin: true, token: 'a1', user: 'alice' }
    page.logout(ended)
    expect(localStorage.getItem('auth')).toBe(kept)

    vi.resetModules()
    const next: typeof AuthState = await import('./auth')
    expect(next.auth.value.token).toBeUndefined()
    expect(next.auth.value.user).toBeUndefined()
    next.auth.value = { is_admin: false, token: 'b1', user: 'bob' }
    expect(next.storedAuth()).toEqual({ is_admin: false, token: 'b1', user: 'bob' })
  })
})

describe('dropPageSession', () => {
  it('leaves the page without a session, and the one the browser has stored as it is', async () => {
    vi.resetModules()
    const page: typeof AuthState = await import('./auth')
    page.auth.value = { token: 'a1', user: 'alice' }
    expect(page.storedAuth()).toEqual({ token: 'a1', user: 'alice' })
    localStorage.setItem('auth', '{"token":"b1","user":"bob"}')

    page.dropPageSession()

    expect(page.auth.value).toEqual({})
    page.auth.value = {}
    expect(page.storedAuth()).toEqual({ token: 'b1', user: 'bob' })
  })
})

describe('native auth refresh', () => {
  const nativeTarget = () => {
    const target = new EventTarget()
    state.listenForNativeAuth(target)
    return target
  }

  it('learns is_admin when the app dispatches the event', () => {
    state.auth.value = { token: 'fake-token', user: 'alice' }
    const target = nativeTarget()
    vi.mocked(readNativeAuth).mockReturnValueOnce({ is_admin: true, token: 'fake-token', user: 'alice' })

    target.dispatchEvent(new Event('aurboda-native-auth'))

    expect(state.auth.value).toEqual({ is_admin: true, token: 'fake-token', user: 'alice' })
    expect(JSON.parse(localStorage.getItem('auth') ?? '{}').is_admin).toBe(true)
  })

  it("keeps the page's own account when the app holds another one, and takes the app's when there is none", () => {
    const bob = { token: 'bobs', user: 'bob' }
    const alice = { token: 'renewed', user: 'alice' }
    state.auth.value = bob
    const target = nativeTarget()
    vi.mocked(readNativeAuth).mockReturnValueOnce(alice).mockReturnValueOnce(alice)

    target.dispatchEvent(new Event('aurboda-native-auth'))
    expect(state.auth.value).toBe(bob)

    state.auth.value = {}
    target.dispatchEvent(new Event('aurboda-native-auth'))
    expect(state.auth.value).toEqual(alice)
  })

  it('changes nothing without a bridge or with a malformed payload', () => {
    const before = { token: 'fake-token', user: 'alice' }
    state.auth.value = before
    const target = nativeTarget()
    vi.mocked(readNativeAuth).mockReturnValueOnce(null)

    target.dispatchEvent(new Event('aurboda-native-auth'))

    expect(state.auth.value).toBe(before)
  })
})

describe('the server status', () => {
  const status = (version: string) => ({ data: { signup_mode: 'closed', version } })
  const outage = new AxiosError('Network Error', 'ERR_NETWORK')
  let fresh: typeof AuthState

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.resetModules()
    fresh = await import('./auth')
  })
  afterEach(() => {
    vi.mocked(axios.get).mockReset()
    vi.restoreAllMocks()
  })

  it('comes from what was kept when the server is away, and is asked for again after', async () => {
    fresh.setStatusKeeper((ask) => ask().catch(() => status('1.0.1').data as never))
    vi.mocked(axios.get).mockRejectedValueOnce(outage).mockResolvedValueOnce(status('1.0.2'))
    await fresh.fetchStatus()
    expect(fresh.serverVersion.value).toBe('1.0.1')
    expect(fresh.statusFailed.value).toBe(false)
    await fresh.refreshStatus()
    expect(fresh.serverVersion.value).toBe('1.0.2')
  })

  it('stays as it is when asking again fails', async () => {
    vi.mocked(axios.get).mockResolvedValueOnce(status('1.0.1')).mockRejectedValueOnce(outage)
    await fresh.fetchStatus()
    await fresh.refreshStatus()
    expect(fresh.serverVersion.value).toBe('1.0.1')
    expect(fresh.statusFailed.value).toBe(false)
  })

  it('is asked for again after an outage that left the page without one', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(outage).mockResolvedValueOnce(status('1.0.2'))
    await fresh.fetchStatus()
    expect(fresh.statusFailed.value).toBe(true)
    await fresh.refreshStatus()
    expect(fresh.signupMode.value).toBe('closed')
    expect(fresh.statusFailed.value).toBe(false)
  })

  it('is not asked for by a page that never did', async () => {
    await fresh.refreshStatus()
    expect(axios.get).not.toHaveBeenCalled()
  })
})
