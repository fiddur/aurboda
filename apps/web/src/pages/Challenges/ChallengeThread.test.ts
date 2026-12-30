// @vitest-environment jsdom
import type { ChallengeThreadResponse } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'

vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token', user: 'jonas' } } }))
vi.mock('./ChallengeCommentComposer', () => ({ ChallengeCommentComposer: () => h('form', {}) }))
vi.mock('./ChallengeThreadEntry', () => ({ ChallengeThreadItem: () => null }))

import { ChallengeThread } from './ChallengeThread'

const root = document.createElement('div')
const show = async (fetchPage: () => Promise<ChallengeThreadResponse>) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const thread = h(ChallengeThread, {
    challengeUrl: 'https://peer.example/u/maja/strong',
    fetchPage,
    queryKey: ['thread'],
    updates: h('input', { type: 'checkbox' }),
  })
  act(() => render(h(QueryClientProvider, { client }, thread), root))
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))
}
afterEach(() => act(() => render(null, root)))

const page = (can_comment: boolean) =>
  ({
    entries: [],
    next_cursor: null,
    success: true,
    viewer: { can_comment },
  }) as unknown as ChallengeThreadResponse

test('the switch for own improvements is there with the comment box', async () => {
  await show(async () => page(true))
  expect(root.querySelector('form')).not.toBeNull()
  expect(root.querySelector('input')).not.toBeNull()
})

test('it is not there where nothing can be posted', async () => {
  await show(async () => page(false))
  expect(root.querySelector('input')).toBeNull()
  act(() => render(null, root))

  await show(() => Promise.reject(new Error("This challenge's host does not offer comments")))
  expect(root.querySelector('input')).toBeNull()
  expect(root.textContent).toContain('does not offer comments')
})
