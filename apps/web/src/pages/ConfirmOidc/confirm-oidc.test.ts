import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import type { AuthState } from '../../state/auth'

import {
  confirmStep,
  type FinishDeps,
  finishConfirming,
  NEW_TAB_TEXTS,
  SAME_TAB_TEXTS,
  startConfirming,
  type StartDeps,
} from './confirm-oidc'

const alice: AuthState = { is_admin: true, token: 'old', user: 'alice' }
const { notLinked, notStartedHere, otherAccount } = NEW_TAB_TEXTS
const NO_ANSWER = 'The server did not answer. Try again.'

const refusedWith = (error: string) =>
  new AxiosError('Status 400', 'ERR_BAD_REQUEST', undefined, null, { data: { error } } as AxiosResponse)

describe('confirmStep', () => {
  it.each([
    ['?provider=google&prompt=a1', '', { here: false, kind: 'start', prompt: 'a1', provider: 'google' }],
    ['?provider=google&here=1', '', { here: true, kind: 'start', prompt: null, provider: 'google' }],
    ['', '#code=a%2Bb', { code: 'a+b', kind: 'finish' }],
    ['?oidc_error=not_linked', '', { kind: 'refused', text: notLinked }],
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
    [
      '?oidc_error=constructor',
      '',
      { kind: 'refused', text: 'The sign-in did not succeed. Please try again.' },
    ],
    ['', '', { kind: 'refused', text: notStartedHere }],
  ])('%s%s', (search, hash, step) => {
    expect(confirmStep({ hash, search }, NEW_TAB_TEXTS)).toEqual(step)
  })
})

it('tells nobody to close the tab of the prompt itself', () => {
  const texts = (from: typeof NEW_TAB_TEXTS) => [
    confirmStep({ hash: '', search: '' }, from),
    confirmStep({ hash: '', search: '?oidc_error=not_linked' }, from),
    { kind: 'refused', text: from.otherAccount('bob') },
  ]
  expect(texts(SAME_TAB_TEXTS)).toEqual([
    { kind: 'refused', text: 'This was not started in this browser. Try again.' },
    {
      kind: 'refused',
      text: 'That sign-in is not linked to your account. Try again with the one you linked.',
    },
    { kind: 'refused', text: 'That sign-in belongs to the account bob. Try again with yours.' },
  ])
  for (const step of texts(NEW_TAB_TEXTS)) {
    expect(step).toMatchObject({ text: expect.stringContaining('Close this tab') })
  }
})

describe('startConfirming', () => {
  const google = { display_name: 'Google', id: 'google', login_hint: 'alice@example.org' }
  const setup = (deps: Partial<StartDeps> = {}) => ({
    fetchConfirmation: vi.fn(async () => ({ providers: [google] })),
    onProvider: vi.fn(),
    start: vi.fn(async () => 'https://provider.example/authorize'),
    stored: () => alice,
    texts: NEW_TAB_TEXTS,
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
    expect(await startConfirming('other', deps)).toEqual({ ok: false, text: notLinked })
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('asks the server nothing when nobody is signed in', async () => {
    const deps = setup({ stored: () => ({}) })
    expect(await startConfirming('google', deps)).toEqual({ ok: false, text: notStartedHere })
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
    texts: NEW_TAB_TEXTS,
    ...deps,
  })

  it('stores the new session of the account that is signed in', async () => {
    const deps = setup()
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({ ok: true })
    expect(deps.exchange).toHaveBeenCalledExactlyOnceWith('code', 'verifier')
    expect(deps.store).toHaveBeenCalledExactlyOnceWith({ is_admin: true, token: 'new', user: 'alice' })
  })

  it.each([
    ['this browser did not start', null, alice],
    ['nobody is signed in for', 'verifier', {}],
  ])('does not trade a code that %s', async (_label, verifier, session) => {
    const deps = setup({ stored: () => session })
    expect(await finishConfirming('code', verifier, deps)).toEqual({ ok: false, text: notStartedHere })
    expect(deps.exchange).not.toHaveBeenCalled()
  })

  it('stores nothing when another account is signed in', async () => {
    const deps = setup({ stored: () => ({ ...alice, user: 'bob' }) })
    expect(await finishConfirming('code', 'verifier', deps)).toEqual({
      ok: false,
      text: otherAccount('alice'),
    })
    expect(deps.store).not.toHaveBeenCalled()
  })

  it.each([
    ['signs in to another account', { ...alice, user: 'bob' }, otherAccount('alice')],
    ['signs out', {}, notStartedHere],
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
