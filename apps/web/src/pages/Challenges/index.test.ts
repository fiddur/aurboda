// @vitest-environment jsdom
import type { Challenge, CreateChallengeBody } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  auth: { value: { token: 'token', user: 'maja' } },
  createChallenge: vi.fn(),
  discoverChallenges: vi.fn(),
  fetchActivityFieldValues: vi.fn(),
  fetchActivityRecords: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchCustomMetrics: vi.fn(),
  fetchScorecard: vi.fn(),
  fetchScorecardTemplates: vi.fn(),
  joinChallengeByUrl: vi.fn(),
  listChallenges: vi.fn(),
  listMyChallengeParticipations: vi.fn(),
  previewChallenge: vi.fn(),
  updateChallenge: vi.fn(),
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
    announce_updates: body.announce_updates ?? false,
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

const test = (id: string, name: string, more = {}) => ({
  better: 'higher',
  id,
  name,
  reference: { value: 50 },
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...more,
})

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

const choose = async (label: string, value: string) => {
  const select = [...panel().querySelectorAll('label')]
    .find((l) => l.firstChild?.textContent === label)!
    .querySelector('select')!
  act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await settle()
}
const visit = async (url: string) => {
  render(null, root)
  history.replaceState(null, '', url)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Challenges, null))), root))
  await settle()
}
const created = () => mocks.createChallenge.mock.calls[0][0] as CreateChallengeBody

beforeEach(async () => {
  document.body.append(root)
  mocks.listChallenges.mockResolvedValue([])
  mocks.listMyChallengeParticipations.mockResolvedValue([])
  mocks.discoverChallenges.mockResolvedValue({ challenges: [], peers_unreachable: 0 })
  mocks.fetchActivityFieldValues.mockResolvedValue({ values: [{ value: 'Bench Press' }, { value: 'Plank' }] })
  mocks.fetchActivityRecords.mockImplementation(async (_type: string, query: { filter_value: string }) => ({
    records: (query.filter_value === 'Plank' ? ['max_time'] : ['e1rm', 'max_weight', 'max_reps']).map(
      (measure) => ({ measure }),
    ),
  }))
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([])
  mocks.fetchCustomMetrics.mockResolvedValue([])
  mocks.fetchScorecard.mockResolvedValue({ restorable: false, scorecard: null })
  mocks.fetchScorecardTemplates.mockResolvedValue([
    { areas: [{ id: 'a', name: 'A', rows: [test('vo2', 'VO2 max')] }], id: 'galpin', name: 'Galpin' },
  ])
  mocks.createChallenge.mockImplementation(async (body: CreateChallengeBody) => {
    const challenge = challengeOf(body)
    mocks.listChallenges.mockResolvedValue([challenge])
    return challenge
  })
  await visit('/challenges')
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

  it('starts from the strength score: named, and ready to create', async () => {
    await click(button('+ New challenge'))
    await click(button('Strength score'))
    expect(nameField().value).toBe('Strength improvement')
    await choose('Score', 'strength_score_chest')
    expect(nameField().value).toBe('Chest strength improvement')
    await click(button('Create challenge'))
    expect(created()).toMatchObject({
      name: 'Chest strength improvement',
      spec: {
        aggregation: 'pct_change',
        pattern: 'strength_score_chest',
        source_type: 'metric',
        unit: '%',
      },
    })
    expect(Date.parse(created().end_ts) - Date.parse(created().start_ts)).toBeGreaterThan(88 * 86_400_000)
  })

  it('starts from a fitness assessment: my scorecard, without the tests other servers do not have', async () => {
    mocks.fetchScorecard.mockResolvedValue({
      restorable: false,
      scorecard: {
        areas: [
          {
            id: 'mine',
            name: 'Mine',
            rows: [test('hang', 'Dead hang'), test('own', 'Garden run', { local_only: true })],
          },
        ],
        name: 'Family tests',
      },
    })
    await visit('/challenges?new=assessment')
    expect(nameField().value).toBe('Family tests')
    expect(panel().textContent).toContain(
      '1 test in 1 area. Left out, since other servers do not have them: Garden run.',
    )

    await click(button('Create challenge'))
    expect(created()).toMatchObject({
      name: 'Family tests',
      spec: {
        aggregation: 'change',
        scorecard: { areas: [{ id: 'mine', rows: [{ id: 'hang' }] }], name: 'Family tests' },
        source_type: 'scorecard',
        unit: 'points',
      },
    })
  })

  it('starts a fitness assessment from a template, and leaves nothing of it in Custom', async () => {
    await click(button('+ New challenge'))
    await click(button('Fitness assessment'))
    expect(nameField().value).toBe('Galpin')
    expect(button('Create challenge').disabled).toBe(false)

    await click(button('Custom'))
    expect(button('Create challenge').disabled).toBe(true)
  })

  it('starts from an exercise, and gives a hold its time', async () => {
    await click(button('+ New challenge'))
    await click(button('An exercise'))
    expect(nameField().value).toBe('')
    expect((button('Create challenge') as HTMLButtonElement).disabled).toBe(true)

    await choose('Exercise', 'Plank')
    expect(nameField().value).toBe('Plank improvement')
    await click(button('Create challenge'))
    expect(created().spec).toMatchObject({
      aggregation: 'pct_change',
      filter_field: 'sets.exercise',
      filter_value: 'Plank',
      measure: 'max_time',
      pattern: 'strength_training',
      unit: '%',
    })
  })

  it('offers to post improvements: by default when unlisted, not when public, and never for a total', async () => {
    const box = () =>
      [...panel().querySelectorAll('label')]
        .find((l) => l.textContent!.startsWith("Post in the challenge's thread when I improve"))
        ?.querySelector('input')
    const listed = (label: string) =>
      click(
        [...panel().querySelectorAll('label')]
          .find((l) => l.querySelector('strong')?.textContent === label)!
          .querySelector('input')!,
      )

    await click(button('+ New challenge'))
    expect(box()).toBeUndefined()
    await click(button('Strength score'))
    expect(box()!.checked).toBe(true)
    await listed('Public')
    expect(box()!.checked).toBe(false)
    await click(button('Create challenge'))
    expect(created()).toMatchObject({ announce_updates: false, visibility: 'public' })

    await click(button('+ New challenge'))
    await click(button('Strength score'))
    expect(box()!.checked).toBe(false)
    await click(box()!)
    await listed('Unlisted')
    await listed('Public')
    expect(box()!.checked).toBe(true)
  })

  it('switches the posts about improvements on a hosted row, only where they can be posted', async () => {
    const day = 86_400_000
    const at = (days: number) => new Date(Date.now() + days * day).toISOString()
    const strength = {
      aggregation: 'pct_change',
      pattern: 'strength_score',
      source_type: 'metric',
      unit: '%',
    }
    const hosted = (id: string, more: object) => ({
      ...challengeOf({ end_ts: at(5), name: id, spec: strength, start_ts: at(-5) } as CreateChallengeBody),
      id,
      ...more,
    })
    mocks.listChallenges.mockResolvedValue([
      hosted('running', {}),
      hosted('total', { spec: { ...strength, aggregation: 'sum' } }),
      hosted('over', { end_ts: at(-1) }),
    ])
    mocks.updateChallenge.mockResolvedValue({})
    await visit('/challenges')
    const toggles = [...root.querySelectorAll('.challenge-row')].flatMap((row) =>
      [...row.querySelectorAll('label')]
        .filter((l) => l.textContent === 'Post when I improve')
        .map((label) => ({
          input: label.querySelector('input')!,
          name: row.querySelector('a')!.textContent,
        })),
    )
    expect(toggles.map(({ name }) => name)).toEqual(['running'])
    expect(toggles[0].input.checked).toBe(false)
    await click(toggles[0].input)
    expect(mocks.updateChallenge).toHaveBeenCalledExactlyOnceWith('running', { announce_updates: true })
  })

  it('keeps a name of your own when the starting point changes', async () => {
    await click(button('+ New challenge'))
    type(nameField(), 'Spring lift')
    await click(button('Strength score'))
    expect(nameField().value).toBe('Spring lift')
  })

  it('shows what a starting point filled in as Custom, without a unit to type', async () => {
    await click(button('+ New challenge'))
    await click(button('Strength score'))
    await click(button('Custom'))
    expect(panel().querySelector<HTMLInputElement>('#metric')!.value).toBe('strength_score')
    expect(panel().querySelector('input[placeholder="e.g. steps"]')).toBeNull()
    await choose('Aggregation', 'sum')
    expect(panel().querySelector('input[placeholder="e.g. steps"]')).not.toBeNull()
  })

  it('says what you share yourself, where it is more than the values of the dates', async () => {
    await click(button('+ New challenge'))
    expect(panel().textContent).not.toContain('You take part yourself.')
    await click(button('Strength score'))
    expect(panel().textContent).toContain('You take part yourself. Shares your start value')
    await click(button('Custom'))
    await choose('Aggregation', 'sum')
    expect(panel().textContent).not.toContain('You take part yourself.')
  })

  it('opens filled in from a link, and drops it from the address', async () => {
    await visit('/challenges?new=exercise&exercise=Bench%20Press&measure=max_weight&embed=1')
    expect(panel().hidden).toBe(false)
    expect(nameField().value).toBe('Bench Press improvement')
    expect(location.pathname + location.search).toBe('/challenges?embed=1')
    await click(button('Create challenge'))
    expect(created().spec).toMatchObject({ filter_value: 'Bench Press', measure: 'max_weight' })
  })
})

describe('joining from the list', () => {
  const url = 'https://other.example/u/jonas/bench'
  const steps = { aggregation: 'sum', pattern: 'steps', source_type: 'metric', unit: 'steps' }
  const strength = { aggregation: 'pct_change', pattern: 'strength_score', source_type: 'metric', unit: '%' }
  const joinPage = `/challenges/join?challenge=${encodeURIComponent(url)}`
  const paste = async (preview: () => Promise<unknown>) => {
    mocks.previewChallenge.mockImplementation(preview)
    await visit('/challenges')
    type(root.querySelector<HTMLInputElement>('.challenges-join input')!, url)
    await click(root.querySelector<HTMLButtonElement>('.challenges-join button')!)
  }

  beforeEach(() => mocks.joinChallengeByUrl.mockReset().mockResolvedValue({}))

  it('joins by a pasted link', async () => {
    await paste(() => Promise.resolve({ spec: steps }))
    expect(mocks.joinChallengeByUrl).toHaveBeenCalledWith(url)
  })

  it('goes to the join page first when joining shares a start value', async () => {
    await paste(() => Promise.resolve({ spec: strength }))
    expect(mocks.joinChallengeByUrl).not.toHaveBeenCalled()
    expect(location.pathname + location.search).toBe(joinPage)
  })

  it('does not join by a link it cannot read, as it cannot say what joining shares', async () => {
    const alerted = vi.spyOn(window, 'alert').mockImplementation(() => {})
    await paste(() => Promise.reject(new Error('unreachable')))
    expect(mocks.joinChallengeByUrl).not.toHaveBeenCalled()
    expect(alerted).toHaveBeenCalledWith('unreachable')
    alerted.mockRestore()
  })

  it('links a discovered improvement challenge to the join page', async () => {
    const discovered = (spec: object) => ({
      ...challengeOf({
        end_ts: '2027-01-31T00:00:00Z',
        name: 'Bench',
        spec,
        start_ts: '2026-11-01T00:00:00Z',
      } as CreateChallengeBody),
      host_handle: '@jonas@other.example',
      host_identity: 'https://other.example/u/jonas',
      share_url: url,
    })
    mocks.discoverChallenges.mockResolvedValue({ challenges: [discovered(strength)], peers_unreachable: 0 })
    await visit('/challenges')
    const join = root.querySelector('.challenge-group-discover .btn-primary')
    expect(join?.getAttribute('href')).toBe(joinPage)
  })
})
