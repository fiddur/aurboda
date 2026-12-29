// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PostAuthor } from './FeedPostCard'

const mocks = vi.hoisted(() => ({
  avatarUrl: () => '',
  fetchFeed: vi.fn(),
  fetchUserSettings: vi.fn(),
}))
vi.mock('preact-iso', () => ({
  useLocation: () => ({ path: '/feed', query: { tab: 'mine' }, route: () => {} }),
}))
vi.mock('../../state/auth', () => ({ auth: { value: { token: 't', user: 'fredrik' } } }))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...mocks }))
vi.mock('./ArticleDrafts', () => ({ ArticleDrafts: () => null }))
vi.mock('./FeedPostCard', () => ({
  FeedPostCard: ({ author }: { author: PostAuthor }) => h('article', {}, author.displayName),
}))

import { Feed } from './index'

const root = document.createElement('div')
const authorShown = async () => {
  act(() => render(h(QueryClientProvider, { client: new QueryClient() }, h(Feed, {})), root))
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
  }
  return root.querySelector('article')?.textContent
}

describe('your own posts on the feed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.fetchFeed.mockResolvedValue({
      posts: [
        { activity: null, id: 'p1', kind: 'text', like_count: 0, reply_count: 0, visibility: 'public' },
      ],
      success: true,
    })
  })

  afterEach(() => {
    act(() => render(null, root))
    vi.useRealTimers()
  })

  it.each([
    ['the display name', 'Demo Person', 'Demo Person'],
    ['the username when there is none', null, 'fredrik'],
  ])('are by %s', async (_label, display_name, shown) => {
    mocks.fetchUserSettings.mockResolvedValue({ display_name })
    expect(await authorShown()).toBe(shown)
  })
})
