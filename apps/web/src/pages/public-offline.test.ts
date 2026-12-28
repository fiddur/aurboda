// @vitest-environment jsdom
import type { ComponentChild } from 'preact'

import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const api = vi.hoisted(() => ({
  avatarUrl: () => '',
  fetchChallengeThreadAsViewer: vi.fn(),
  fetchJoinedChallenge: vi.fn(),
  fetchPublicChallengeStandings: vi.fn(),
  fetchPublicPosts: vi.fn(),
  fetchPublicProfile: vi.fn(),
  fetchPublicResource: vi.fn(),
  leaveChallenge: vi.fn(),
}))
vi.mock('preact-iso', () => ({
  useLocation: () => ({ route: vi.fn() }),
  useRoute: () => ({ params: { id: 'c1', username: 'freja' }, query: {} }),
}))
vi.mock('../state/auth', () => ({ auth: { value: {} } }))
vi.mock('../state/api', () => api)
vi.mock('./Challenges/ChallengeThread', () => ({ ChallengeThread: () => null }))
vi.mock('./Challenges/ChallengeView', () => ({ ChallengeView: () => null }))
vi.mock('./Feed/FeedPostCard', () => ({ FeedPostCard: () => null }))
vi.mock('./Feed/ChallengeRace', () => ({ ChallengeRace: () => h('p', {}, 'the race') }))

import { JoinedChallenge } from './Challenges/JoinedChallenge'
import { LiveArticleChallenge } from './Feed/ArticleChallengeBlock'
import { PublicProfile } from './PublicProfile'

const root = document.createElement('div')
const show = async (page: ComponentChild) => {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })
  act(() => render(null, root))
  act(() => render(h(QueryClientProvider, { client }, page), root))
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))
  }
  return root.textContent
}

beforeEach(() => vi.resetAllMocks())
afterEach(() => {
  onlineManager.setOnline(true)
  act(() => render(null, root))
})

describe('what could not be loaded is not said to be missing', () => {
  test('the posts of a profile', async () => {
    api.fetchPublicProfile.mockResolvedValue({ display_name: 'Freja', success: true })
    api.fetchPublicPosts.mockRejectedValue(new Error('failed'))
    expect(await show(h(PublicProfile, {}))).toContain('The posts could not be loaded')
    expect(root.textContent).not.toContain('no public posts')

    api.fetchPublicPosts.mockResolvedValue({ next_cursor: null, posts: [], success: true })
    expect(await show(h(PublicProfile, {}))).toContain('This user has no public posts.')
  })

  test('a joined challenge, offline', async () => {
    onlineManager.setOnline(false)
    expect(await show(h(JoinedChallenge, {}))).toContain('The challenge could not be loaded')
    expect(root.textContent).not.toContain('You are not in this challenge')
  })

  test('the standings of a challenge in an article', async () => {
    const url = `${window.location.origin}/u/freja/steps`
    api.fetchPublicResource.mockResolvedValue({
      challenge: {
        spec: { aggregation: 'sum', metric: 'steps', unit: 'steps' },
        end_ts: '2026-12-31T00:00:00.000Z',
        name: 'Steps',
        share_url: url,
        start_ts: '2026-12-01T00:00:00.000Z',
        timezone: 'UTC',
      },
      type: 'challenge',
    })
    api.fetchPublicChallengeStandings.mockRejectedValue(new Error('failed'))
    expect(await show(h(LiveArticleChallenge, { url }))).toContain('The standings could not be loaded.')
    expect(root.textContent).not.toContain('the race')

    api.fetchPublicChallengeStandings.mockResolvedValue([])
    expect(await show(h(LiveArticleChallenge, { url }))).toContain('the race')
  })
})
