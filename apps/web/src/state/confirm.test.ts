import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { AuthState, NewSession } from './auth'

import { CONFIRM_CANCELLED_MESSAGE, createConfirmRetry, createSessionWatch, markSessionUser } from './confirm'
import { createSessionCheck } from './session-check'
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
  const serverAnswer = (token: string): Answer =>
    serverConfirmed.has(token) ? { data: { token }, status: 200 } : refused
  const answer = vi.fn((token: string, _config: InternalAxiosRequestConfig): Answer | Promise<Answer> =>
    serverAnswer(token),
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
    serverAnswer,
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

  it.each([401, 500])('that fails in another way (%s) ends it there', async (status) => {
    const { answer, ask, send, tokens } = setup({ browser: session('from-tab-2') })
    answer.mockReturnValueOnce(refused).mockReturnValueOnce({ data: { error: 'Broken' }, status })
    expect((await failure(send())).response?.status).toBe(status)
    expect(ask).not.toHaveBeenCalled()
    expect(tokens()).toEqual(['old', 'from-tab-2'])
  })

  it('is not the session this tab confirmed long ago: when all have run out, it asks', async () => {
    const { ask, send, serverConfirmed, state, tokens } = setup()
    await send()
    serverConfirmed.clear()
    state.browser = session('from-tab-2')
    ask.mockImplementationOnce(async () => {
      serverConfirmed.add('new-2')
      return session('new-2')
    })
    expect((await send()).data).toEqual({ token: 'new-2' })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(tokens().slice(2)).toEqual(['new', 'from-tab-2', 'new-2'])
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

describe('the tab changing account while a request is tried with another token', () => {
  it('ends it there, also when a prompt was answered meanwhile', async () => {
    const { answer, ask, send, state, tokens } = setup({ browser: session('from-tab-2') })
    const second = deferred<Answer>()
    answer.mockReturnValueOnce(refused).mockReturnValueOnce(second.promise)
    const error = failure(send('/slow'))
    await vi.waitFor(() => expect(tokens()).toEqual(['old', 'from-tab-2']))
    await send('/other')
    state.tab = state.browser = session('bobs', 'bob')
    second.resolve(refused)
    expect((await error).response?.data.error).toBe(REFUSAL)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'from-tab-2', 'from-tab-2', 'new'])
  })
})

describe('a tab that did not store its confirmed session, since the browser holds another account', () => {
  const bob = session('bobs', 'bob')
  const again = (rig: ReturnType<typeof setup>, token = 'new-2') =>
    rig.ask.mockImplementationOnce(async () => {
      rig.serverConfirmed.add(token)
      return session(token)
    })

  it.each([
    ['another account', bob],
    ['none', {}],
  ])('goes on with it without asking again, and never stores it (%s)', async (_label, browser) => {
    const { ask, send, state, store, tokens } = setup({ browser, tab: session('old') })
    for (const url of ['/a', '/b', '/c']) expect((await send(url)).data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'new', 'old', 'new', 'old', 'new'])
    expect(store).not.toHaveBeenCalled()
    expect(state).toEqual({ browser, tab: session('old') })
  })

  it('uses it for a request refused after the prompt was answered', async () => {
    const { answer, ask, send, tokens } = setup({ browser: bob, tab: session('old') })
    const late = deferred<Answer>()
    answer.mockReturnValueOnce(late.promise)
    const slow = send('/slow')
    await send('/fast')
    late.resolve(refused)
    expect((await slow).data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'old', 'new', 'new'])
  })

  it('asks once its half hour is over, and does not try it any more', async () => {
    const rig = setup({ browser: bob, tab: session('old') })
    await rig.send()
    rig.serverConfirmed.clear()
    rig.ask.mockResolvedValueOnce(null)
    expect((await failure(rig.send())).message).toBe(CONFIRM_CANCELLED_MESSAGE)
    again(rig)
    expect((await rig.send()).data).toEqual({ token: 'new-2' })
    expect((await rig.send()).data).toEqual({ token: 'new-2' })
    expect(rig.ask).toHaveBeenCalledTimes(3)
    expect(rig.tokens().slice(2)).toEqual(['old', 'new', 'old', 'new-2', 'old', 'new-2'])
  })

  it('gives the caller any other error of a request sent with it, and keeps it', async () => {
    const { answer, ask, send, tokens } = setup({ browser: bob, tab: session('old') })
    await send()
    answer.mockReturnValueOnce(refused).mockReturnValueOnce({ data: { error: 'Taken' }, status: 409 })
    expect((await failure(send())).response?.data.error).toBe('Taken')
    expect((await send()).data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens().slice(2)).toEqual(['old', 'new', 'old', 'new'])
  })

  it('sends a request three times at most', async () => {
    const rig = setup({ browser: bob, tab: session('old') })
    await rig.send()
    rig.answer.mockReturnValue(refused)
    again(rig)
    expect((await failure(rig.send())).response?.data.error).toBe(REFUSAL)
    expect(rig.tokens().slice(2)).toEqual(['old', 'new', 'new-2'])
  })

  it('asks when that session has ended, and stays signed in', async () => {
    const rig = setup({ browser: bob, tab: session('old') })
    const ended = new Set<string>()
    rig.answer.mockImplementation((token) =>
      ended.has(token) ? { data: { error: 'unauthenticated' }, status: 401 } : rig.serverAnswer(token),
    )
    const probe = vi.fn(async () => 401)
    const signOut = vi.fn()
    const checkSession = createSessionCheck({
      adopt: signOut,
      currentToken: () => rig.state.tab.token,
      embedded: () => false,
      probe,
      signOut,
      storedToken: () => rig.state.browser.token,
    })
    rig.client.interceptors.response.use(undefined, (error: AxiosError) => {
      if (error.response?.status === 401) checkSession(error.config?.headers.Authorization)
      return Promise.reject(error)
    })
    await rig.send()
    ended.add('new')
    again(rig)
    expect((await rig.send()).data).toEqual({ token: 'new-2' })
    expect((await rig.send()).data).toEqual({ token: 'new-2' })
    expect(rig.tokens().slice(2)).toEqual(['old', 'new', 'new-2', 'old', 'new-2'])
    expect(probe).not.toHaveBeenCalled()
    expect(signOut).not.toHaveBeenCalled()
    expect(rig.state.tab).toEqual(session('old'))
  })

  it.each([
    ['another account', session('carols', 'carol')],
    ['the same account', session('old-2')],
  ])('forgets it when the tab signs out and in to %s', async (_label, next) => {
    const rig = setup({ browser: bob, tab: session('old') })
    await rig.send()
    rig.state.tab = next
    rig.ask.mockResolvedValueOnce(null)
    await failure(rig.send())
    expect(rig.ask).toHaveBeenLastCalledWith(next.user, REFUSAL)
    expect(rig.tokens().slice(2)).toEqual([next.token])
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

  it('is enough for a request refused later, while the app still has the old token', async () => {
    const { answer, ask, send, state, tokens } = setup({ embedded: true })
    const late = deferred<Answer>()
    answer.mockReturnValueOnce(late.promise)
    const slow = send('/slow')
    await send('/fast')
    expect(state.browser).toEqual(session('old'))
    late.resolve(refused)
    expect((await slow).data).toEqual({ token: 'new' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(tokens()).toEqual(['old', 'old', 'new', 'new'])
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

describe('a prompt that watches what the browser has stored', () => {
  const watch = (saved: AuthState = session('old')) => {
    const browser = { saved }
    const confirmed = new Set<string>()
    const found = vi.fn()
    const unanswered = vi.fn()
    const isConfirmed = vi.fn(async (token: string) => confirmed.has(token))
    const look = createSessionWatch({
      found,
      isConfirmed,
      refused: 'old',
      stored: () => browser.saved,
      unanswered,
      user: 'alice',
    })
    return { browser, confirmed, found, isConfirmed, look, unanswered }
  }

  it('finds the session another tab confirmed, as it is stored', async () => {
    const { browser, confirmed, found, look } = watch()
    confirmed.add('new')
    browser.saved = { ...session('new'), token_renewed_at: NOW }
    await look()
    expect(found).toHaveBeenCalledExactlyOnceWith({ ...session('new'), token_renewed_at: NOW })
  })

  it.each([
    ['the one that was refused', session('old')],
    ['one of another account', session('new', 'bob')],
    ['none', {}],
  ])('asks the server nothing about %s', async (_label, saved) => {
    const { confirmed, found, isConfirmed, look } = watch(saved)
    confirmed.add('new').add('old')
    await look()
    expect(isConfirmed).not.toHaveBeenCalled()
    expect(found).not.toHaveBeenCalled()
  })

  it('does not take a renewed session for a confirmed one, and asks about each once', async () => {
    const { browser, confirmed, found, isConfirmed, look } = watch(session('renewed'))
    await Promise.all([look(), look()])
    await look()
    expect(isConfirmed).toHaveBeenCalledExactlyOnceWith('renewed')
    expect(found).not.toHaveBeenCalled()
    confirmed.add('new')
    browser.saved = session('new')
    await look()
    expect(found).toHaveBeenCalledExactlyOnceWith(session('new'))
  })

  it.each([
    ['renewed is found with its new token', session('newer'), [[session('newer')]]],
    ['ended by signing in to another account is not found', session('newer', 'bob'), []],
    ['ended by signing out is not found', {}, []],
  ])('one that is meanwhile %s', async (_label, next, expected) => {
    const { browser, confirmed, found, isConfirmed, look } = watch(session('new'))
    confirmed.add('new').add('newer')
    isConfirmed.mockImplementationOnce(async () => {
      browser.saved = next
      return true
    })
    await look()
    expect(found.mock.calls).toEqual(expected)
  })

  it('that was replaced and is stored again is found', async () => {
    const { browser, confirmed, found, isConfirmed, look } = watch(session('new'))
    confirmed.add('new').add('newer')
    const storing = (token: string) => async () => {
      browser.saved = session(token)
      return true
    }
    isConfirmed.mockImplementationOnce(storing('newer')).mockImplementationOnce(storing('new'))
    await look()
    expect(found).toHaveBeenCalledExactlyOnceWith(session('new'))
  })

  it('says when the server does not answer, and asks again at the next look', async () => {
    const { confirmed, found, isConfirmed, look, unanswered } = watch(session('new'))
    confirmed.add('new')
    isConfirmed.mockRejectedValueOnce(new Error('Network Error'))
    await look()
    expect(unanswered).toHaveBeenCalledTimes(1)
    expect(found).not.toHaveBeenCalled()
    await look()
    expect(found).toHaveBeenCalledTimes(1)
  })

  it('goes on in every tab that asks, with one request each, from one sign-in elsewhere', async () => {
    const browser = { ...session('old') }
    const tabs = [1, 2].map(() => {
      const tab = setup({ browser, confirmed: ['new'] })
      tab.state.browser = browser
      let look = async () => {}
      tab.ask.mockImplementation(
        (user) =>
          new Promise((resolve) => {
            look = createSessionWatch({
              found: resolve,
              isConfirmed: async (token) => tab.serverConfirmed.has(token),
              refused: tab.state.tab.token,
              stored: () => tab.state.browser,
              unanswered: () => {},
              user,
            })
          }),
      )
      return { ...tab, look: () => look() }
    })
    const answers = tabs.map((tab) => tab.send())
    await vi.waitFor(() => tabs.forEach((tab) => expect(tab.ask).toHaveBeenCalledTimes(1)))
    for (const tab of tabs) {
      tab.state.browser = session('new')
      await tab.look()
    }
    expect((await Promise.all(answers)).map(({ status }) => status)).toEqual([200, 200])
    for (const tab of tabs) expect(tab.sent.map(({ token }) => token)).toEqual(['old', 'new'])
  })
})
