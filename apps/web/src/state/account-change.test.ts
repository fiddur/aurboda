// @vitest-environment jsdom
import { signal } from '@preact/signals'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

// Node's own localStorage, which is off, hides the one of jsdom.
vi.hoisted(() => {
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
})

import { LIVE_DRAFT_KEY } from '../pages/Strength/draftStorage'
import { separateAccounts } from './account-change'
import { accountStorageFor } from './account-storage'
import { periodDataKey } from './periodDataCache'

const alice = { token: 'a1', user: 'alice' }
const bob = { token: 'b1', user: 'bob' }
const board = periodDataKey({
  boardId: 'home',
  granularity: 'week',
  period: null,
  version: '1',
  viewer: 'alice',
})

const start = (first: AuthState) => {
  const auth = signal<AuthState>(first)
  const client = new QueryClient()
  const dropKept = vi.fn()
  stops.push(separateAccounts(auth, client, dropKept), () => client.clear())
  return { auth, client, dropKept }
}
const load = (client: QueryClient, name: () => Promise<string>) => {
  const observer = new QueryObserver(client, {
    queryFn: name,
    queryKey: ['userSettings'],
    staleTime: Infinity,
  })
  stops.push(observer.subscribe(() => undefined))
  return observer
}
const nameIn = (client: QueryClient) => client.getQueryData(['userSettings'])

const stops: (() => void)[] = []
beforeEach(() => {
  localStorage.clear()
  sessionStorage.setItem(board, '{}')
})
afterEach(() => stops.splice(0).forEach((stop) => stop()))

describe('separateAccounts', () => {
  it.each<[string, AuthState]>([
    ['another account', bob],
    ['no account', {}],
  ])('drops what was loaded and kept when the account gives way to %s', (_case, next) => {
    const { auth, client, dropKept } = start(alice)
    client.setQueryData(['userSettings'], 'Alice')
    auth.value = next
    expect(nameIn(client)).toBeUndefined()
    expect(dropKept).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem(board)).toBeNull()
  })

  it.each<[string, AuthState]>([
    ['a renewed token', { ...alice, token: 'a2', token_renewed_at: 1 }],
    ['a confirmed session', { ...alice, confirmed_for: 'prompt', token: 'a3' }],
    ['an admin flag', { ...alice, is_admin: true }],
  ])('keeps everything for %s of the same account', (_case, next) => {
    const { auth, client, dropKept } = start(alice)
    client.setQueryData(['userSettings'], 'Alice')
    auth.value = next
    expect(nameIn(client)).toBe('Alice')
    expect(dropKept).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(board)).toBe('{}')
  })

  it('keeps what a visitor has loaded when they sign in, and drops it when they leave', () => {
    const { auth, client } = start({})
    client.setQueryData(['userSettings'], 'visitor')
    auth.value = alice
    expect(nameIn(client)).toBe('visitor')
    auth.value = {}
    expect(nameIn(client)).toBeUndefined()
  })

  it('gives the next account its own data for the same key', async () => {
    const { auth, client } = start(alice)
    load(client, async () => 'Alice')
    await vi.waitFor(() => expect(nameIn(client)).toBe('Alice'))
    stops.pop()?.()

    auth.value = bob

    const second = load(client, async () => 'Bob')
    expect(second.getCurrentResult().data).toBeUndefined()
    await vi.waitFor(() => expect(second.getCurrentResult().data).toBe('Bob'))
  })

  it('drops the answer to a request the first account still had on its way', async () => {
    const { auth, client } = start(alice)
    let answer: (name: string) => void = () => undefined
    load(client, () => new Promise<string>((resolve) => (answer = resolve)))
    await vi.waitFor(() => expect(client.isFetching()).toBe(1))
    auth.value = {}
    answer('Alice')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(nameIn(client)).toBeUndefined()
  })

  it.each<[string, AuthState]>([
    ['the account the page opens with', alice],
    ['the one that signs in to it', {}],
  ])('gives drafts of the older version to %s, and not to the next one', (_case, first) => {
    localStorage.setItem(LIVE_DRAFT_KEY, 'sets')
    const { auth } = start(first)
    auth.value = alice
    auth.value = bob
    expect(accountStorageFor(localStorage, 'alice')?.getItem(LIVE_DRAFT_KEY)).toBe('sets')
    expect(accountStorageFor(localStorage, 'bob')?.getItem(LIVE_DRAFT_KEY)).toBeNull()
  })
})
