// @vitest-environment jsdom
import type { PublicChallenge as PublicChallengeData } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ComponentChildren, type FunctionComponent, h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' as string | undefined, user: 'jonas' } },
  fetchJoinedChallenge: vi.fn(),
  fetchPublicChallengeStandings: vi.fn(),
  joinChallengeByUrl: vi.fn(),
  listChallenges: vi.fn(),
  listMyChallengeParticipations: vi.fn(),
  updateChallenge: vi.fn(),
  updateChallengeParticipation: vi.fn(),
}))
vi.mock('preact-iso', () => ({
  useLocation: () => ({ route: vi.fn() }),
  useRoute: () => ({ params: { id: 'p1' } }),
}))
vi.mock('../../state/auth', () => mocks)
vi.mock('../../state/api', () => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  ...mocks,
}))
vi.mock('./OwnTests', () => ({ OwnTests: () => null }))
vi.mock('./ChallengeView', () => ({
  ChallengeView: ({ actions }: { actions: ComponentChildren }) => h('nav', {}, actions),
}))
vi.mock('./ChallengeThread', () => ({
  ChallengeThread: ({ updates }: { updates?: ComponentChildren }) => h('section', {}, updates),
  challengeThreadKey: () => ['thread'],
}))

import { JoinedChallenge } from './JoinedChallenge'
import { PublicChallenge } from './PublicChallenge'

const LABEL = "Post in the challenge's thread when I improve"
const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
const share_url = `${window.location.origin}/u/maja/strong`
const challenge = {
  end_ts: at(5),
  name: 'Strong',
  share_url,
  spec: { aggregation: 'pct_change', pattern: 'strength_score', source_type: 'metric', unit: '%' },
  start_ts: at(-5),
  timezone: 'UTC',
} as unknown as PublicChallengeData
const participation = { ...challenge, announce_updates: false, challenge_url: share_url, id: 'p1' }

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const show = async <P extends object>(component: FunctionComponent<P>, props: P) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(component, props)), root))
  await settle()
}
const showPublic = (more: object = {}) =>
  show(PublicChallenge, { challenge: { ...challenge, ...more }, slug: 'strong', username: 'maja' })
const box = () => root.querySelector<HTMLInputElement>('section input')
const click = async () => {
  act(() => box()!.click())
  await settle()
}
const members = (...names: string[]) =>
  names.map((name) => ({ identity_base_url: `${window.location.origin}/u/${name}`, status: 'active' }))

beforeEach(() => {
  document.body.append(root)
  vi.clearAllMocks()
  mocks.auth.value = { token: 'token', user: 'jonas' }
  mocks.fetchPublicChallengeStandings.mockResolvedValue(members('maja', 'jonas'))
  mocks.listMyChallengeParticipations.mockResolvedValue([participation])
  mocks.listChallenges.mockResolvedValue([{ ...challenge, announce_updates: true, id: 'c1' }])
  mocks.updateChallenge.mockResolvedValue({})
  mocks.updateChallengeParticipation.mockResolvedValue(undefined)
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

describe('the page of a challenge', () => {
  test('a member switches their own posts', async () => {
    await showPublic()
    expect(root.querySelector('section label')!.textContent).toBe(LABEL)
    expect(box()!.checked).toBe(false)

    mocks.listMyChallengeParticipations.mockResolvedValue([{ ...participation, announce_updates: true }])
    await click()
    expect(mocks.updateChallengeParticipation).toHaveBeenCalledExactlyOnceWith('p1', {
      announce_updates: true,
    })
    expect(mocks.updateChallenge).not.toHaveBeenCalled()
    expect(box()!.checked).toBe(true)
  })

  test('the host switches theirs', async () => {
    mocks.auth.value.user = 'maja'
    await showPublic()
    expect(box()!.checked).toBe(true)
    await click()
    expect(mocks.updateChallenge).toHaveBeenCalledExactlyOnceWith('c1', { announce_updates: false })
    expect(mocks.updateChallengeParticipation).not.toHaveBeenCalled()
  })

  test('a choice that is not saved is said, and taken back', async () => {
    mocks.updateChallengeParticipation.mockRejectedValue(new Error('away'))
    await showPublic()
    await click()
    expect(root.querySelector('[role=alert]')!.textContent).toBe('The choice could not be saved. Try again.')
    expect(box()!.checked).toBe(false)
  })

  test('is not there for a visitor, who joins on the page that has the choice', async () => {
    mocks.fetchPublicChallengeStandings.mockResolvedValue(members('maja'))
    await showPublic()
    expect(box()).toBeNull()
    const join = [...root.querySelectorAll('a')].find((a) => a.textContent === 'Join')!
    expect(join.getAttribute('href')).toBe(`/challenges/join?challenge=${encodeURIComponent(share_url)}`)
  })

  test.each([
    ['a total', { spec: { ...challenge.spec, aggregation: 'sum' } }],
    ['a challenge that has ended', { end_ts: at(-1) }],
  ])('is not there in %s', async (_, more) => {
    await showPublic(more)
    expect(box()).toBeNull()
  })
})

test('the page of a joined challenge on another server has the switch too', async () => {
  mocks.fetchJoinedChallenge.mockResolvedValue({ participation, success: true })
  await show(JoinedChallenge, {})
  expect(box()!.checked).toBe(false)
  mocks.fetchJoinedChallenge.mockResolvedValue({
    participation: { ...participation, announce_updates: true },
    success: true,
  })
  await click()
  expect(mocks.updateChallengeParticipation).toHaveBeenCalledExactlyOnceWith('p1', { announce_updates: true })
  expect(box()!.checked).toBe(true)
})
