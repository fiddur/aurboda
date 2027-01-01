// @vitest-environment jsdom
import type { ChallengeStanding, PublicChallenge as PublicChallengeData } from '@aurboda/api-spec'

import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test, vi } from 'vitest'

const fetchStandings = vi.hoisted(() => vi.fn())
vi.mock('../../state/auth', () => ({ auth: { value: {} } }))
vi.mock('../../state/api', () => ({ fetchPublicChallengeStandings: fetchStandings }))
vi.mock('./ChallengeThread', () => ({ challengeThreadKey: () => ['thread'], ChallengeThread: () => null }))
vi.mock('./ChallengeView', () => ({
  ChallengeView: ({ failed, loading }: { failed: boolean; loading: boolean }) =>
    h('div', {}, loading ? 'loading' : failed ? 'failed' : 'loaded'),
}))

import { PublicChallenge } from './PublicChallenge'

const root = document.createElement('div')
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))

afterEach(() => {
  onlineManager.setOnline(true)
  act(() => render(null, root))
})

test('offline, the standings are said not to be loaded, instead of an empty leaderboard', async () => {
  fetchStandings.mockRejectedValueOnce(new Error('Network Error'))
  fetchStandings.mockResolvedValue([] satisfies ChallengeStanding[])
  onlineManager.setOnline(false)
  // As in state/queryClient.ts.
  const client = new QueryClient({
    defaultOptions: { queries: { networkMode: 'always', refetchOnReconnect: true, retry: false } },
  })
  const challenge = {
    share_url: 'https://home.example/u/freja/steps',
    spec: { aggregation: 'sum', pattern: 'steps', source_type: 'metric', unit: 'steps' },
  } as PublicChallengeData
  const page = h(PublicChallenge, { challenge, slug: 'steps', username: 'freja' })
  act(() => render(h(QueryClientProvider, { client }, page), root))
  await settle()
  expect(root.textContent).toContain('failed')

  onlineManager.setOnline(true)
  await settle()
  expect(root.textContent).toContain('loaded')
})
