import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { AuthState, NewSession } from './auth'

import { CONFIRM_CANCELLED_MESSAGE, createConfirmRetry, markSessionUser } from './confirm'
import { createSessionRenewal } from './session-renewal'

const REFUSAL = 'Confirm it’s you first.'
const NOW = 1_800_000_000_000

const session = (token: string, user = 'alice'): NewSession => ({ is_admin: false, token, user })
const refused = { data: { code: 'confirm_required', error: REFUSAL, success: false }, status: 403 }

type Answer = { status: number; data?: unknown } | Error

/** A tab, its browser's storage and a server, wired as `index.tsx` does it. */
const setup = ({
  tab = session('old'),
  browser = tab,
  embedded = false,
  confirmed = [] as string[],
}: { tab?: AuthState; browser?: AuthState; embedded?: boolean; confirmed?: string[] } = {}) => {
  const state = { browser, tab }
  const serverConfirmed = new Set(confirmed)
  const sent: { token: string; config: InternalAxiosRequestConfig }[] = []
  const answer = vi.fn((token: string, _config: InternalAxiosRequestConfig): Answer | Promise<Answer> =>
    serverConfirmed.has(token) ? { data: { token }, status: 200 } : refused,
  )
  const client = axios.create({
    adapter: async (config) => {
      const token = String(config.headers.get('Authorization') ?? '').replace('Bearer ', '')
      sent.push({ config, token })
      const result = await answer(token, config)
      if (result instanceof Error) throw result
      const response = { config, data: result.data, headers: {}, status: result.status, statusText: '' }
      if (result.status < 400) return response
      throw new AxiosError(`Status ${result.status}`, 'ERR_BAD_REQUEST', config, null, response)
    },
  })
  const store = vi.fn((next: AuthState) => {
    state.tab = next
    if (!embedded) state.browser = next
  })
  const ask = vi.fn(async (_user: string, _refusal: string): Promise<NewSession | null> => {
    serverConfirmed.add('new')
    return session('new')
  })
  const handBackToApp = vi.fn()
  const confirmRetry = createConfirmRetry({
    ask,
    current: () => state.tab,
    embedded: () => embedded,
    handBackToApp,
    resend: (config) => client.request(config),
    store,
    stored: () => state.browser,
  })
  client.interceptors.request.use(
    markSessionUser(() => state.tab),
    undefined,
    { synchronous: true },
  )
  client.interceptors.response.use(undefined, (error) => confirmRetry(error) ?? Promise.reject(error))
  const send = (url = '/a', data: unknown = {}, extra = {}): Promise<AxiosResponse> =>
    client.post(url, data, { headers: { Authorization: `Bearer ${state.tab.token}` }, ...extra })
  return {
    answer,
    ask,
    client,
    handBackToApp,
    send,
    sent,
    serverConfirmed,
    state,
    store,
    tokens: () => sent.map(({ token }) => token),
  }
}

const deferred = <T>() => {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const failure = async (request: Promise<unknown>): Promise<AxiosError<{ error?: string }>> => {
  try {
    await request
  } catch (error) {
    return error as AxiosError<{ error?: string }>
  }
  throw new Error('The request went through')
}

describe('a refused request', () => {
  it('is sent again as it was, with the token of the new session', async () => {
    const { ask, client, sent, state } = setup()
    const headers = { Authorization: 'Bearer old', 'X-Extra': 'kept' }

    const answer = await client.patch(
      '/tokens/1',
      { name: 'é', scopes: null },
      { headers, params: { page: 2 } },
    )

    expect(answer.data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledExactlyOnceWith('alice', REFUSAL)
    expect(state.tab).toEqual(session('new'))
    expect(state.browser).toEqual(session('new'))
    expect(
      sent.map(({ token, config }) => [
        token,
        config.method,
        config.url,
        config.params,
        config.data,
        config.headers.get('Content-Type'),
        config.headers.get('X-Extra'),
      ]),
    ).toEqual(
      ['old', 'new'].map((token) => [
        token,
        'patch',
        '/tokens/1',
        { page: 2 },
        '{"name":"é","scopes":null}',
        'application/json',
        'kept',
      ]),
    )
  })

  it.each([
    ['a 403 without the code', { data: { error: 'Forbidden' }, status: 403 }],
    ['a 403 without a body', { status: 403 }],
    ['another status with the code', { data: refused.data, status: 400 }],
    ['a 401', { data: { error: 'unauthenticated' }, status: 401 }],
    ['a 402', { data: { error: 'Read only' }, status: 402 }],
  ])('is only one with the code: %s is left alone', async (_label, response) => {
    const { answer, ask, send, tokens } = setup()
    answer.mockReturnValue(response)
    const error = await failure(send())
    expect(error.response?.status).toBe(response.status)
    expect(error.message).toBe(`Status ${response.status}`)
    expect(ask).not.toHaveBeenCalled()
    expect(tokens()).toEqual(['old'])
  })

  it('is left alone when no session was sent with it, as a sign-in', async () => {
    const { ask, client, sent } = setup()
    await failure(client.post('/login', { password: 'secret', username: 'alice' }))
    expect(ask).not.toHaveBeenCalled()
    expect(sent).toHaveLength(1)
  })

  it('gives the server’s error when it is refused after confirming too, and is not sent a third time', async () => {
    const { answer, ask, send, tokens } = setup()
    answer.mockReturnValue(refused)
    const error = await failure(send())
    expect(error.response?.data.error).toBe(REFUSAL)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'new'])
  })

  it('gives a network error of the second try to the caller', async () => {
    const { answer, send, tokens } = setup()
    answer.mockReturnValueOnce(refused).mockReturnValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))
    expect((await failure(send())).message).toBe('Network Error')
    expect(tokens()).toEqual(['old', 'new'])
  })
})

describe('cancelling', () => {
  it('sends nothing and says so where pages show their errors', async () => {
    const { ask, send, state, store, tokens } = setup()
    ask.mockResolvedValue(null)
    const error = await failure(send())
    expect(axios.isAxiosError(error)).toBe(true)
    expect(error.message).toBe(CONFIRM_CANCELLED_MESSAGE)
    expect(error.response?.data.error).toBe(CONFIRM_CANCELLED_MESSAGE)
    expect(error.response?.status).toBe(403)
    expect(store).not.toHaveBeenCalled()
    expect(state.tab).toEqual(session('old'))
    expect(tokens()).toEqual(['old'])
  })

  it('counts for every waiting request, and the next one asks again', async () => {
    const { ask, send, tokens } = setup()
    const answer = deferred<null>()
    ask.mockReturnValueOnce(answer.promise)
    const both = Promise.all([failure(send('/a')), failure(send('/b'))])
    await vi.waitFor(() => expect(tokens()).toHaveLength(2))
    answer.resolve(null)
    expect((await both).map(({ message }) => message)).toEqual([
      CONFIRM_CANCELLED_MESSAGE,
      CONFIRM_CANCELLED_MESSAGE,
    ])
    expect(ask).toHaveBeenCalledTimes(1)

    await send('/c')
    expect(ask).toHaveBeenCalledTimes(2)
    expect(tokens()).toEqual(['old', 'old', 'old', 'new'])
  })
})

describe('one prompt', () => {
  it('is enough for two requests refused at once', async () => {
    const { ask, send, sent } = setup()
    const answers = await Promise.all([send('/a', { a: 1 }), send('/b', { b: 2 })])
    expect(answers.map(({ data }) => data)).toEqual([{ token: 'new' }, { token: 'new' }])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(sent.map(({ token, config }) => [token, config.url, config.data])).toEqual([
      ['old', '/a', '{"a":1}'],
      ['old', '/b', '{"b":2}'],
      ['new', '/a', '{"a":1}'],
      ['new', '/b', '{"b":2}'],
    ])
  })

  it('is enough for a request refused while it is open', async () => {
    const { ask, send, serverConfirmed, tokens } = setup()
    const answer = deferred<NewSession>()
    ask.mockReturnValueOnce(answer.promise)
    const first = send('/a')
    await vi.waitFor(() => expect(ask).toHaveBeenCalled())
    const second = send('/b')
    await vi.waitFor(() => expect(tokens()).toHaveLength(2))
    serverConfirmed.add('new')
    answer.resolve(session('new'))
    await Promise.all([first, second])
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('a token that was there already', () => {
  it('of another tab is taken over without asking', async () => {
    const newer = { ...session('from-tab-2'), token_renewed_at: NOW }
    const { ask, send, state, tokens } = setup({ browser: newer, confirmed: ['from-tab-2'] })
    expect((await send()).data).toEqual({ token: 'from-tab-2' })
    expect(ask).not.toHaveBeenCalled()
    expect(state.tab).toEqual(newer)
    expect(tokens()).toEqual(['old', 'from-tab-2'])
  })

  it('that is refused too leads to the prompt, and to no more than one further try', async () => {
    const { answer, ask, send, tokens } = setup({ browser: session('from-tab-2') })
    answer.mockReturnValue(refused)
    expect((await failure(send())).response?.data.error).toBe(REFUSAL)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'from-tab-2', 'new'])
  })

  it('that fails in another way ends it there', async () => {
    const { answer, ask, send, tokens } = setup({ browser: session('from-tab-2') })
    answer.mockReturnValueOnce(refused).mockReturnValueOnce({ data: { error: 'Broken' }, status: 500 })
    expect((await failure(send())).response?.status).toBe(500)
    expect(ask).not.toHaveBeenCalled()
    expect(tokens()).toEqual(['old', 'from-tab-2'])
  })
})

describe('another account', () => {
  it.each([
    ['signed in to another account', session('bobs', 'bob')],
    ['signed out', {}],
  ])('what another tab stored when it %s is not taken over nor written over', async (_label, browser) => {
    const { ask, send, state, store, tokens } = setup({ browser, confirmed: ['bobs'], tab: session('old') })
    await send()
    expect(ask).toHaveBeenCalledExactlyOnceWith('alice', REFUSAL)
    expect(tokens()).toEqual(['old', 'new'])
    expect(store).not.toHaveBeenCalled()
    expect(state.browser).toEqual(browser)
  })

  it.each([false, true])(
    'is not adopted when the prompt gives its session (embedded: %s)',
    async (embedded) => {
      const { ask, handBackToApp, send, state, store, tokens } = setup({ embedded })
      ask.mockResolvedValue(session('bobs', 'bob'))
      expect((await failure(send())).message).toBe(CONFIRM_CANCELLED_MESSAGE)
      expect(store).not.toHaveBeenCalled()
      expect(handBackToApp).not.toHaveBeenCalled()
      expect(state.tab).toEqual(session('old'))
      expect(tokens()).toEqual(['old'])
    },
  )

  it('signed in to while the prompt was open keeps its session', async () => {
    const { ask, send, state, tokens } = setup()
    const answer = deferred<NewSession>()
    ask.mockReturnValueOnce(answer.promise)
    const error = failure(send())
    await vi.waitFor(() => expect(ask).toHaveBeenCalled())
    state.tab = state.browser = session('bobs', 'bob')
    answer.resolve(session('new'))
    expect((await error).message).toBe(CONFIRM_CANCELLED_MESSAGE)
    expect(state.tab).toEqual(session('bobs', 'bob'))
    expect(tokens()).toEqual(['old'])
  })

  it.each([
    ['signed in to another account', session('bobs', 'bob')],
    ['signed out', {}],
  ])('a request from before the tab %s is not sent again nor asked for', async (_label, next) => {
    const { answer, ask, send, state, tokens } = setup({ confirmed: ['bobs'] })
    const reply = deferred<Answer>()
    answer.mockReturnValueOnce(reply.promise)
    const error = failure(send())
    await vi.waitFor(() => expect(tokens()).toEqual(['old']))
    state.tab = state.browser = next
    reply.resolve(refused)
    expect((await error).response?.data.error).toBe(REFUSAL)
    expect(ask).not.toHaveBeenCalled()
    expect(tokens()).toEqual(['old'])
  })
})

describe('embedded in the app', () => {
  it('keeps the new session in the page and hands it to the app', async () => {
    const { handBackToApp, send, state } = setup({ embedded: true })
    await send()
    expect(state.tab).toEqual(session('new'))
    expect(handBackToApp).toHaveBeenCalledExactlyOnceWith('new')
  })

  it('goes on with the session the app has since', async () => {
    const { ask, handBackToApp, send, state } = setup({
      browser: session('from-app'),
      confirmed: ['from-app'],
      embedded: true,
    })
    await send()
    expect(ask).not.toHaveBeenCalled()
    expect(handBackToApp).not.toHaveBeenCalled()
    expect(state.tab).toEqual(session('from-app'))
  })

  it('takes no session of another account from the app', async () => {
    const { send, state, tokens } = setup({
      browser: session('bobs', 'bob'),
      confirmed: ['bobs'],
      embedded: true,
    })
    await send()
    expect(tokens()).toEqual(['old', 'new'])
    expect(state.tab).toEqual(session('new'))
  })

  it('hands nothing to an app from a browser tab', async () => {
    const { handBackToApp, send } = setup()
    await send()
    expect(handBackToApp).not.toHaveBeenCalled()
  })
})

describe('together with the renewal of the session', () => {
  /** The server gives a renewed token what is left of the confirmation, as `/auth/session/renew` does. */
  const withRenewal = (options?: Parameters<typeof setup>[0]) => {
    const rig = setup(options)
    const request = vi.fn(async (token: string) => {
      const renewed = `${token}+`
      if (rig.serverConfirmed.has(token)) rig.serverConfirmed.add(renewed)
      return renewed
    })
    const renew = createSessionRenewal({
      current: () => rig.state.tab,
      embedded: () => false,
      now: () => NOW,
      request,
      store: rig.store,
      stored: () => rig.state.browser,
    })
    const plainStore = rig.store.getMockImplementation()!
    // `auth.subscribe` in index.tsx renews a token without a renewal time at once.
    rig.store.mockImplementation((next) => {
      plainStore(next)
      if (next.token_renewed_at === undefined) void renew()
    })
    return { ...rig, renew, request }
  }

  it('a request refused later goes on with the renewed token of the new session', async () => {
    const { answer, ask, request, send, state, tokens } = withRenewal()
    const late = deferred<Answer>()
    answer.mockReturnValueOnce(late.promise)
    const slow = send('/slow')
    await send('/fast')
    await vi.waitFor(() => expect(state.tab.token).toBe('new+'))
    late.resolve(refused)
    expect((await slow).data).toEqual({ token: 'new+' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledExactlyOnceWith('new')
    expect(tokens()).toEqual(['old', 'old', 'new', 'new+'])
  })

  it('a renewal that ends while the prompt is open does not undo the new session', async () => {
    const { ask, renew, request, send, serverConfirmed, state, tokens } = withRenewal()
    const renewal = deferred<string>()
    request.mockReturnValueOnce(renewal.promise)
    const answer = deferred<NewSession>()
    ask.mockReturnValueOnce(answer.promise)
    void renew()
    const first = send()
    await vi.waitFor(() => expect(ask).toHaveBeenCalled())
    renewal.resolve('old+')
    await vi.waitFor(() => expect(state.tab.token).toBe('old+'))
    serverConfirmed.add('new')
    answer.resolve(session('new'))
    await first
    await vi.waitFor(() => expect(state.browser.token).toBe('new+'))
    expect(tokens()).toEqual(['old', 'new'])
  })

  it('a prompt answered while a request was tried with the renewed token is not followed by a second one', async () => {
    const { answer, ask, send, state, tokens } = withRenewal()
    const [first, second] = [deferred<Answer>(), deferred<Answer>()]
    answer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const slow = send('/slow')
    await vi.waitFor(() => expect(tokens()).toEqual(['old']))
    state.tab = state.browser = { ...session('old+'), token_renewed_at: NOW }
    first.resolve(refused)
    await vi.waitFor(() => expect(tokens()).toEqual(['old', 'old+']))
    await send('/other')
    expect(ask).toHaveBeenCalledTimes(1)
    second.resolve(refused)
    expect((await slow).data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'old+', 'old+', 'new', 'new'])
  })
})
