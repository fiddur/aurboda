import { signal } from '@preact/signals'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

import { onAccountLeft } from './account-change'

const alice = { token: 'a1', user: 'alice' }

describe('onAccountLeft', () => {
  it.each<[string, AuthState]>([
    ['another account', { token: 'b1', user: 'bob' }],
    ['no account', {}],
  ])('tells when the account gives way to %s', (_case, next) => {
    const auth = signal<AuthState>(alice)
    const left = vi.fn()
    onAccountLeft(auth, left)
    auth.value = next
    expect(left).toHaveBeenCalledOnce()
  })

  it('says nothing for a renewed token, a confirmed session or an admin flag of the same account', () => {
    const auth = signal<AuthState>(alice)
    const left = vi.fn()
    onAccountLeft(auth, left)
    auth.value = { ...alice, token: 'a2', token_renewed_at: 1 }
    auth.value = { ...alice, confirmed_for: 'prompt', token: 'a3' }
    auth.value = { ...alice, is_admin: true }
    expect(left).not.toHaveBeenCalled()
  })

  it('says nothing when someone signs in to a page without an account, and tells when they leave', () => {
    const auth = signal<AuthState>({})
    const left = vi.fn()
    onAccountLeft(auth, left)
    auth.value = alice
    expect(left).not.toHaveBeenCalled()
    auth.value = {}
    auth.value = { token: 'b1', user: 'bob' }
    expect(left).toHaveBeenCalledOnce()
  })
})

describe('the query cache, cleared when the account is left', () => {
  const load = (client: QueryClient, name: () => Promise<string>) =>
    new QueryObserver(client, { queryFn: name, queryKey: ['userSettings'], staleTime: Infinity })

  it('gives the next account its own data for the same key', async () => {
    const auth = signal<AuthState>(alice)
    const client = new QueryClient()
    onAccountLeft(auth, () => client.clear())
    const first = load(client, async () => 'Alice')
    const stop = first.subscribe(() => undefined)
    await vi.waitFor(() => expect(client.getQueryData(['userSettings'])).toBe('Alice'))
    stop()

    auth.value = { token: 'b1', user: 'bob' }

    const second = load(client, async () => 'Bob')
    expect(second.getCurrentResult().data).toBeUndefined()
    const stopSecond = second.subscribe(() => undefined)
    await vi.waitFor(() => expect(second.getCurrentResult().data).toBe('Bob'))
    stopSecond()
    client.clear()
  })

  it('drops the answer to a request the first account still had on its way', async () => {
    const auth = signal<AuthState>(alice)
    const client = new QueryClient()
    onAccountLeft(auth, () => client.clear())
    let answer: (name: string) => void = () => undefined
    const stop = load(client, () => new Promise<string>((resolve) => (answer = resolve))).subscribe(
      () => undefined,
    )
    await vi.waitFor(() => expect(client.isFetching()).toBe(1))
    auth.value = {}
    answer('Alice')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.getQueryData(['userSettings'])).toBeUndefined()
    stop()
    client.clear()
  })
})
