import { describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

import { createSessionRenewal, isRenewalDue, RENEW_AFTER_MS } from './session-renewal'

const NOW = 1_800_000_000_000

const setup = (initial: AuthState, { saved = initial, embedded = false } = {}) => {
  const state = { current: initial, stored: saved }
  let count = 0
  const store = vi.fn((next: AuthState) => {
    state.current = next
    state.stored = next
  })
  const request = vi.fn(async (_token: string) => `renewed-${++count}`)
  const renew = createSessionRenewal({
    current: () => state.current,
    embedded: () => embedded,
    now: () => NOW,
    request,
    store,
    stored: () => state.stored,
  })
  return { renew, request, state, store }
}

const deferred = () => {
  let resolve: (token: string) => void = () => {}
  const promise = new Promise<string>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const alice = (token: string, token_renewed_at?: number): AuthState => ({
  is_admin: true,
  token,
  user: 'alice',
  ...(token_renewed_at === undefined ? {} : { token_renewed_at }),
})

describe('isRenewalDue', () => {
  it.each([
    ['no token', {}, false],
    ['no stamp', { token: 't' }, true],
    ['just renewed', { token: 't', token_renewed_at: NOW }, false],
    ['a moment under a day', { token: 't', token_renewed_at: NOW - RENEW_AFTER_MS + 1 }, false],
    ['a day', { token: 't', token_renewed_at: NOW - RENEW_AFTER_MS }, true],
    ['a stamp in the future', { token: 't', token_renewed_at: NOW + 1 }, true],
    ['a stamp that is no number', { token: 't', token_renewed_at: 'x' as unknown as number }, true],
  ])('%s', (_label, state, due) => {
    expect(isRenewalDue(state, NOW)).toBe(due)
  })
})

describe('createSessionRenewal', () => {
  it('stores the renewed token with the time, keeping the rest', async () => {
    const { renew, request, state } = setup(alice('old'))
    await renew()
    expect(request).toHaveBeenCalledExactlyOnceWith('old')
    expect(state.stored).toEqual(alice('renewed-1', NOW))
  })

  it('keeps whose prompt the session answers, which may not have seen it yet', async () => {
    const { renew, state } = setup({ ...alice('old'), confirmed_for: 'a' })
    await renew()
    expect(state.stored).toEqual({ ...alice('renewed-1', NOW), confirmed_for: 'a' })
  })

  it.each([
    ['signed out', {}, false],
    ['not due', alice('t', NOW - 1000), false],
    ['embedded in the app', alice('t'), true],
  ])('asks nothing when %s', async (_label, state, embedded) => {
    const { renew, request, store } = setup(state, { embedded })
    await renew()
    expect(request).not.toHaveBeenCalled()
    expect(store).not.toHaveBeenCalled()
  })

  it('makes one request however often it is called meanwhile', async () => {
    const { renew, request } = setup(alice('old'))
    await Promise.all([renew(), renew(), renew()])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('takes over the token another tab renewed, without a request', async () => {
    const newer = alice('from-other-tab', NOW - 1000)
    const { renew, request, state } = setup(alice('old', NOW - RENEW_AFTER_MS), { saved: newer })
    await renew()
    expect(request).not.toHaveBeenCalled()
    expect(state.current).toEqual(newer)
  })

  it('renews the token another tab signed in with when it is due itself', async () => {
    const { renew, request } = setup(alice('old'), { saved: alice('new-sign-in') })
    await renew()
    expect(request).toHaveBeenCalledExactlyOnceWith('new-sign-in')
  })

  it.each([
    ['signed out', {}],
    ['signed in to another account', { token: 'b', user: 'bob' }],
  ])('leaves storage alone when another tab %s', async (_label, saved) => {
    const { renew, request, state, store } = setup(alice('old'), { saved })
    await renew()
    expect(request).not.toHaveBeenCalled()
    expect(store).not.toHaveBeenCalled()
    expect(state.stored).toBe(saved)
  })

  it('a failed request changes nothing and is tried again at the next call', async () => {
    const { renew, request, state } = setup(alice('old'))
    request.mockRejectedValueOnce(new Error('network'))
    await renew()
    expect(state.current).toEqual(alice('old'))
    expect(request).toHaveBeenCalledTimes(1)
    await renew()
    expect(state.current.token).toBe('renewed-1')
  })

  it('leaves signing out on a 401 to the session check', async () => {
    const { renew, request, state, store } = setup(alice('old'))
    request.mockRejectedValue(Object.assign(new Error('401'), { response: { status: 401 } }))
    await renew()
    expect(store).not.toHaveBeenCalled()
    expect(state.current.token).toBe('old')
  })

  it('drops the answer when the visitor signed out meanwhile', async () => {
    const { renew, request, state, store } = setup(alice('old'))
    const answer = deferred()
    request.mockReturnValueOnce(answer.promise)
    const done = renew()
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    state.current = {}
    state.stored = {}
    answer.resolve('late')
    await done
    expect(store).not.toHaveBeenCalled()
  })

  it('keeps the token another tab stored meanwhile over its own answer', async () => {
    const { renew, request, state } = setup(alice('old'))
    const answer = deferred()
    request.mockReturnValueOnce(answer.promise)
    const done = renew()
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    state.stored = alice('from-other-tab', NOW)
    answer.resolve('late')
    await done
    expect(state.current).toEqual(alice('from-other-tab', NOW))
  })

  it('goes on to a token signed in with while a request was out', async () => {
    const { renew, request, state } = setup(alice('old'))
    const answer = deferred()
    request.mockReturnValueOnce(answer.promise)
    const done = renew()
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    state.current = state.stored = alice('after-password-change')
    void renew()
    answer.resolve('late')
    await done
    expect(request.mock.calls).toEqual([['old'], ['after-password-change']])
    expect(state.current).toEqual(alice('renewed-1', NOW))
  })
})
