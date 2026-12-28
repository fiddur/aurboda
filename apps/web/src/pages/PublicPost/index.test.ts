// @vitest-environment jsdom
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { type ComponentChildren, h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

const session = vi.hoisted(() => ({ value: {} as { token?: string; user?: string } }))
const mocks = vi.hoisted(() => ({
  avatarUrl: () => '',
  fetchFeedPostReactions: vi.fn(),
  fetchFeedPostReplies: vi.fn(),
  fetchOwnFeedPost: vi.fn(),
  fetchPublicPost: vi.fn(),
}))
vi.mock('preact-iso', () => ({ useRoute: () => ({ params: { postId: 'p1', username: 'fredrik' } }) }))
vi.mock('../../state/auth', () => ({ auth: session }))
vi.mock('../../state/api', () => mocks)
vi.mock('../Feed/FeedPostCard', () => ({
  FeedPostCard: ({ footer }: { footer?: ComponentChildren }) => h('article', {}, footer),
}))

import { PublicPost } from './index'

const root = document.createElement('div')
const loaded = { post: { id: 'p1', like_count: 1, reply_count: 1, visibility: 'public' }, success: true }
const failedWith = (status: number) =>
  new AxiosError('failed', undefined, undefined, undefined, { status } as AxiosResponse)

let client: QueryClient
/** Long enough for the page's one retry, and again for what the loaded page asks for. */
const settle = async () => {
  for (let round = 0; round < 2; round++) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)))
  }
}
const show = async () => {
  act(() => render(h(QueryClientProvider, { client }, h(PublicPost, {})), root))
  await settle()
  return root.textContent
}
const refetch = async () => {
  void client.invalidateQueries({ queryKey: ['publicPost'] })
  await settle()
  return root.textContent
}

describe('PublicPost', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    client = new QueryClient()
    session.value = { token: 't', user: 'fredrik' }
    mocks.fetchOwnFeedPost.mockResolvedValue(loaded)
    mocks.fetchPublicPost.mockResolvedValue(loaded)
    mocks.fetchFeedPostReactions.mockResolvedValue([
      { actor_uri: 'https://peer.example/u/ana', display_name: 'Ana', kind: 'like' },
    ])
    mocks.fetchFeedPostReplies.mockResolvedValue([])
  })

  afterEach(() => {
    act(() => render(null, root))
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  test('shows the author who reacted and the replies, without a click', async () => {
    expect(await show()).toContain('Ana')
    expect(root.textContent).toContain('🗨 1')
    expect(root.textContent).toContain('No replies yet.')
  })

  test.each([
    ['signed out', {}],
    ['signed in as someone else', { token: 't', user: 'alice' }],
  ])('shows neither to a visitor %s', async (_label, auth) => {
    session.value = auth
    await show()
    expect(mocks.fetchPublicPost).toHaveBeenCalledWith('fredrik', 'p1')
    expect(root.querySelector('article')).not.toBeNull()
    expect(root.querySelector('article')?.textContent).toBe('')
  })

  test('keeps the loaded post when a refetch fails', async () => {
    await show()
    mocks.fetchOwnFeedPost.mockRejectedValue(failedWith(502))
    expect(await refetch()).toContain('Ana')
    expect(mocks.fetchOwnFeedPost).toHaveBeenCalledTimes(3)
  })

  test('says so when a refetch finds the post gone', async () => {
    await show()
    mocks.fetchOwnFeedPost.mockRejectedValue(failedWith(404))
    expect(await refetch()).toContain('Post not found')
  })

  test('says that there is no such post, asking once', async () => {
    mocks.fetchOwnFeedPost.mockRejectedValue(failedWith(404))
    expect(await show()).toContain("This post doesn't exist or isn't public.")
    expect(mocks.fetchOwnFeedPost).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['the server failed', failedWith(502)],
    ['there was no answer', new AxiosError('Network Error')],
  ])('says that the post could not be loaded when %s twice', async (_label, error) => {
    mocks.fetchOwnFeedPost.mockRejectedValue(error)
    expect(await show()).toContain('Post could not be loaded')
    expect(root.textContent).not.toContain('not found')
    expect(mocks.fetchOwnFeedPost).toHaveBeenCalledTimes(2)
  })

  test('says that the post could not be loaded while offline, and shows it once back online', async () => {
    onTestFinished(() => onlineManager.setOnline(true))
    onlineManager.setOnline(false)
    expect(await show()).toContain('Post could not be loaded')
    expect(root.textContent).not.toContain('not found')

    onlineManager.setOnline(true)
    await settle()
    expect(root.textContent).toContain('Ana')
  })
})
