import { signal } from '@preact/signals'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

const mocks = vi.hoisted(() => ({
  answers: { drop: vi.fn(), flush: vi.fn(), forget: vi.fn(), read: vi.fn(), tidy: vi.fn(), write: vi.fn() },
  auth: undefined as unknown,
  embedded: false,
  stored: {} as { user?: string },
  user: undefined as (() => string | undefined) | undefined,
}))
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../embed', () => ({ isEmbedded: () => mocks.embedded }))
vi.mock('./auth', () => ({
  get auth() {
    return mocks.auth
  },
  storedAuth: () => mocks.stored,
}))
vi.mock('./kept-answers', () => ({
  createKeptAnswers: ({ user }: { user: () => string | undefined }) => {
    mocks.user = user
    return mocks.answers
  },
}))

import { dropKept, lookAfterKept } from './kept'

const auth = signal<AuthState>({})
mocks.auth = auth
const alice = { token: 'a', user: 'alice' }

const document = { addEventListener: vi.fn(), visibilityState: 'visible' }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.embedded = false
  mocks.stored = alice
  auth.value = alice
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', { requestIdleCallback: (run: () => void) => run() })
})

describe('whose answers are kept', () => {
  it('are those of the account of the page', () => {
    expect(mocks.user?.()).toBe('alice')
    auth.value = {}
    expect(mocks.user?.()).toBeUndefined()
  })

  it('are nobody’s once another tab has signed out or changed the account', () => {
    mocks.stored = {}
    expect(mocks.user?.()).toBeUndefined()
    mocks.stored = { user: 'bob' }
    expect(mocks.user?.()).toBeUndefined()
  })

  it('are those of the app’s account in the app, which stores nothing in the browser', () => {
    mocks.stored = {}
    mocks.embedded = true
    expect(mocks.user?.()).toBe('alice')
  })
})

describe('lookAfterKept', () => {
  it('clears out what need not be kept of the account and others', () => {
    lookAfterKept()
    expect(mocks.answers.tidy).toHaveBeenCalledExactlyOnceWith('alice')
    expect(mocks.answers.forget).not.toHaveBeenCalled()
  })

  it('deletes everything where nobody is signed in', () => {
    auth.value = {}
    mocks.stored = {}
    lookAfterKept()
    expect(mocks.answers.forget).toHaveBeenCalledOnce()
    expect(mocks.answers.tidy).not.toHaveBeenCalled()
  })

  it('writes what is queued as the page is hidden', () => {
    lookAfterKept()
    const [, listener] = document.addEventListener.mock.calls[0]!
    listener()
    expect(mocks.answers.flush).not.toHaveBeenCalled()
    document.visibilityState = 'hidden'
    listener()
    document.visibilityState = 'visible'
    expect(mocks.answers.flush).toHaveBeenCalledOnce()
  })
})

it('drops what is queued when the account changes', () => {
  dropKept()
  expect(mocks.answers.drop).toHaveBeenCalledOnce()
})
