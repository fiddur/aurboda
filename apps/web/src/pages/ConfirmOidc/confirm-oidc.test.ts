import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { AuthState } from '../../state/auth'

import {
  confirmStep,
  type FinishDeps,
  finishConfirming,
  NOT_LINKED,
  NOT_STARTED_HERE,
  otherAccountText,
  startConfirming,
  type StartDeps,
} from './confirm-oidc'

const alice: AuthState = { is_admin: true, token: 'old', user: 'alice' }
const NO_ANSWER = 'The server did not answer. Try again.'

const refusedWith = (error: string) =>
  new AxiosError('Status 400', 'ERR_BAD_REQUEST', undefined, null, { data: { error } } as AxiosResponse)

describe('confirmStep', () => {
  it.each([
    ['?provider=google', '', { here: false, kind: 'start', provider: 'google' }],
    ['?provider=google&here=1', '', { here: true, kind: 'start', provider: 'google' }],
    ['', '#code=a%2Bb', { code: 'a+b', kind: 'finish' }],
    ['?oidc_error=not_linked', '', { kind: 'refused', text: NOT_LINKED }],
    [
      '?oidc_error=expired',
      '',
      { kind: 'refused', text: 'The sign-in took too long or was already used. Please try again.' },
    ],
    [
      '?oidc_error=something',
      '',
      { kind: 'refused', text: 'The sign-in did not succeed. Please try again.' },
    ],
    ['', '', { kind: 'refused', text: NOT_STARTED_HERE }],
  ])('%s%s', (search, hash, step) => {
    expect(confirmStep({ hash, search })).toEqual(step)
  })
})

describe('startConfirming', () => {
  const google = { display_name: 'Google', id: 'google', login_hint: 'alice@example.org' }
  const setup = (deps: Partial<StartDeps> = {}) => ({
    fetchConfirmation: vi.fn(async () => ({ providers: [google] })),
    onProvider: vi.fn(),
    start: vi.fn(async () => 'https://provider.example/authorize'),
    stored: () => alice,
    ...deps,
  })

  it('goes to the linked provider with what the server knows of the sign-in there', async () => {
    const deps = setup()
    expect(await startConfirming('google', deps)).toEqual({
      ok: true,
      url: 'https://provider.example/authorize',
    })
    expect(deps.onProvider).toHaveBeenCalledExactlyOnceWith('Google')
    expect(deps.start).toHaveBeenCalledExactlyOnceWith(google)
  })

  it('starts no provider that is not linked', async () => {
    const deps = setup()
    expect(await startConfirming('other', deps)).toEqual({ ok: false, text: NOT_LINKED })
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('asks the server nothing when nobody is signed in', async () => {
    const deps = setup({ stored: () => ({}) })
    expect(await startConfirming('google', deps)).toEqual({ ok: false, text: NOT_STARTED_HERE })
    expect(deps.fetchConfirmation).not.toHaveBeenCalled()
  })

  it.each([
    ['what the server says', refusedWith('No such provider'), 'No such provider'],
    ['that there was no answer', new AxiosError('Network Error'), NO_ANSWER],
  ])('says %s when that fails', async (_label, error, text) => {
    const start = vi.fn().mockRejectedValue(error)
    expect(await startConfirming('google', setup({ start }))).toEqual({ ok: false, text })
  })
})

describe('finishConfirming', () => {
  const setup = (deps: Partial<FinishDeps> = {}) => ({
    exchange: vi.fn(async () => ({ is_admin: true, success: true, token: 'new', username: 'alice' })),
    store: vi.fn(),
    stored: () => alice,
    ...deps,
  })

  it('stores the new session of the account that is signed in', async () => {
    const deps = setup()
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({ ok: true })
    expect(deps.exchange).toHaveBeenCalledExactlyOnceWith('code', 'verifier')
    expect(deps.store).toHaveBeenCalledExactlyOnceWith({ is_admin: true, token: 'new', user: 'alice' })
  })

  it('does not trade a code that this browser did not start', async () => {
    const deps = setup()
    expect(await finishConfirming('code', null, deps)).toEqual({ ok: false, text: NOT_STARTED_HERE })
    expect(deps.exchange).not.toHaveBeenCalled()
  })

  it.each([
    ['another account is signed in', { ...alice, user: 'bob' }, otherAccountText('alice')],
    ['nobody is signed in', {}, NOT_STARTED_HERE],
  ])('stores nothing when %s', async (_label, session, text) => {
    const deps = setup({ stored: () => session })
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({ ok: false, text })
    expect(deps.store).not.toHaveBeenCalled()
  })

  it.each([
    ['signs in to another account', { ...alice, user: 'bob' }, otherAccountText('alice')],
    ['signs out', {}, NOT_STARTED_HERE],
  ])('stores nothing when another tab %s while the code is traded', async (_label, next, text) => {
    let session: AuthState = alice
    const deps = setup({
      exchange: async () => {
        session = next
        return { success: true, token: 'new', username: 'alice' }
      },
      stored: () => session,
    })
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({ ok: false, text })
    expect(deps.store).not.toHaveBeenCalled()
  })

  it.each([
    ['what the server says', refusedWith('This sign-in has expired'), 'This sign-in has expired'],
    ['that there was no answer', new AxiosError('Network Error'), NO_ANSWER],
  ])('says %s when the code is not taken', async (_label, error, text) => {
    const deps = setup({ exchange: vi.fn().mockRejectedValue(error) })
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({ ok: false, text })
    expect(deps.store).not.toHaveBeenCalled()
  })
})
