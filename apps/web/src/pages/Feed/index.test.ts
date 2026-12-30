// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PostAuthor } from './FeedPostCard'

const mocks = vi.hoisted(() => ({
  avatarUrl: () => '',
  fetchFeed: vi.fn(),
  fetchFollowedTags: async () => [],
  fetchTimeline: async () => ({ entries: [] }),
  fetchUserSettings: vi.fn(),
  query: { tab: 'mine' } as Record<string, string>,
}))
vi.mock('preact-iso', () => ({
  useLocation: () => ({ path: '/feed', query: mocks.query, route: () => {} }),
}))
vi.mock('./useTimelineLive', () => ({ useTimelineLive: () => {} }))
vi.mock('../../state/auth', () => ({ auth: { value: { token: 't', user: 'fredrik' } } }))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<object>()), ...mocks }))
vi.mock('./ArticleDrafts', () => ({ ArticleDrafts: () => null }))
vi.mock('./FeedPostCard', () => ({
  FeedPostCard: ({ author }: { author: PostAuthor }) => h('article', {}, author.displayName),
}))

import { Feed } from './index'

const root = document.createElement('div')
const open = async () => {
  act(() => render(h(QueryClientProvider, { client: new QueryClient() }, h(Feed, {})), root))
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
  }
}
const authorShown = async () => {
  await open()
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

describe('the empty timeline', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.query = { embed: '1' }
    mocks.fetchUserSettings.mockResolvedValue({ display_name: null })
  })

  afterEach(() => {
    act(() => render(null, root))
    vi.useRealTimers()
  })

  it('links to the tab where accounts are followed, by its name', async () => {
    await open()
    const link = root.querySelector('.feed-empty a')
    const tab = [...root.querySelectorAll('[role="tab"]')].at(-1)
    expect(link?.textContent).toBe(tab?.textContent)
    expect(link?.getAttribute('href')).toBe('/feed?embed=1&tab=manage')
  })
})
