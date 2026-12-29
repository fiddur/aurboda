// @vitest-environment jsdom
import type { Challenge, CreateChallengeBody } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token', user: 'maja' } },
  createChallenge: vi.fn(),
  discoverChallenges: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  listChallenges: vi.fn(),
  listMyChallengeParticipations: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../components/ShareChallengeDialog', () => ({ ShareChallengeDialog: () => null }))
vi.mock('../../components/MetricPicker', () => ({
  MetricPicker: ({ onChange, value }: { onChange: (v: string) => void; value: string }) =>
    h('input', {
      id: 'metric',
      onInput: (e: Event) => onChange((e.target as HTMLInputElement).value),
      value,
    }),
}))

import { Challenges } from './index'

const challengeOf = (body: CreateChallengeBody): Challenge =>
  ({
    announce_winner: true,
    announcement_pending: true,
    end_ts: body.end_ts,
    id: 'c1',
    name: body.name,
    share_url: 'https://aurboda.example/u/maja/challenge/c1',
    spec: body.spec,
    start_ts: body.start_ts,
    timezone: 'UTC',
    visibility: 'unlisted',
  }) as unknown as Challenge

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 5; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!
const panel = () => root.querySelector<HTMLElement>('.create-panel-body')!
const nameField = () => panel().querySelector('input')!
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(async () => {
  document.body.append(root)
  mocks.listChallenges.mockResolvedValue([])
  mocks.listMyChallengeParticipations.mockResolvedValue([])
  mocks.discoverChallenges.mockResolvedValue({ challenges: [], peers_unreachable: 0 })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([])
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.createChallenge.mockImplementation(async (body: CreateChallengeBody) => {
    const challenge = challengeOf(body)
    mocks.listChallenges.mockResolvedValue([challenge])
    return challenge
  })
  history.replaceState(null, '', '/challenges')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Challenges, null))), root))
  await settle()
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('Challenges', () => {
  it('opens the form from the header and keeps what was typed while it is closed', async () => {
    expect(panel().hidden).toBe(true)
    await click(button('+ New challenge'))
    expect(panel().hidden).toBe(false)
    expect(document.activeElement).toBe(nameField())

    type(nameField(), 'Step race')
    await click(button('Cancel'))
    expect(panel().hidden).toBe(true)
    await click(button('+ New challenge'))
    expect(nameField().value).toBe('Step race')
  })

  it('opens the form from the empty list', async () => {
    expect(root.querySelector('.challenges-empty')!.textContent).toBe(
      'No ongoing challenges. Join one by link above or start a new one.',
    )
    await click(button('start a new one'))
    expect(panel().hidden).toBe(false)
  })

  it('closes the form after creating, and shows the challenge and that it was created', async () => {
    await click(button('+ New challenge'))
    type(nameField(), 'Step race')
    type(panel().querySelector<HTMLInputElement>('#metric')!, 'steps')
    const unit = panel().querySelector<HTMLInputElement>('input[placeholder="e.g. steps"]')!
    type(unit, 'steps')
    await click(button('Create challenge'))

    expect(mocks.createChallenge).toHaveBeenCalledWith(expect.objectContaining({ name: 'Step race' }))
    expect(panel().hidden).toBe(true)
    expect(root.querySelector('[role="status"]')!.textContent).toBe('Created Step race')
    expect(root.querySelector('.challenge-row-name')!.textContent).toBe('Step race')
    expect(nameField().value).toBe('')
  })
})
