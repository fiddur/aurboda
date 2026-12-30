// @vitest-environment jsdom
import type { ChallengePreview, ScorecardDefinition, ScorecardRow } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'fake-token' as string | undefined } },
  fetchCustomMetrics: vi.fn(),
  fetchExerciseCatalogEntry: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchScorecard: vi.fn(),
  joinChallengeByUrl: vi.fn(),
  previewChallenge: vi.fn(),
  query: {} as Record<string, string>,
  setScorecard: vi.fn(),
}))

vi.mock('preact-iso', () => ({ useLocation: () => ({ query: mocks.query }) }))
vi.mock('../../state/auth', () => ({ auth: mocks.auth }))
vi.mock('../../state/api', () => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  fetchCustomMetrics: mocks.fetchCustomMetrics,
  fetchExerciseCatalogEntry: mocks.fetchExerciseCatalogEntry,
  fetchMetricCatalog: mocks.fetchMetricCatalog,
  fetchScorecard: mocks.fetchScorecard,
  joinChallengeByUrl: mocks.joinChallengeByUrl,
  previewChallenge: mocks.previewChallenge,
  setScorecard: mocks.setScorecard,
}))

import { ChallengeJoin } from './Join'

const url = 'https://peer.example/u/alice/abc'
const preview = {
  end_ts: '2026-12-31T00:00:00.000Z',
  host_handle: '@alice@peer.example',
  host_identity: 'https://peer.example/u/alice',
  name: 'December steps',
  share_url: url,
  spec: { aggregation: 'sum', bucket_size: '1d', pattern: 'steps', source_type: 'metric', unit: 'steps' },
  start_ts: '2026-12-01T00:00:00.000Z',
  timezone: 'UTC',
} as unknown as ChallengePreview

const root = document.createElement('div')
const show = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(ChallengeJoin, {})), root))
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))))
const buttons = () => [...root.querySelectorAll('button')].map((b) => b.textContent)
const click = async (text: string) => {
  act(() => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!.click())
  await settle()
}

const card: ScorecardDefinition = {
  areas: [
    {
      id: 'heart',
      name: 'Heart',
      rows: [
        {
          better: 'higher',
          id: 'vo2',
          name: 'VO2 max',
          reference: { value: 50 },
          source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
          window_months: 12,
        },
      ],
    },
  ],
  name: 'Our tests',
}
const assessment = {
  ...preview,
  end_ts: '2099-12-31T00:00:00.000Z',
  spec: {
    aggregation: 'change',
    bucket_size: 'auto',
    pattern: 'scorecard',
    scorecard: card,
    source_type: 'scorecard',
    unit: 'points',
  },
}

describe('ChallengeJoin', () => {
  beforeEach(() => {
    document.body.append(root)
    vi.clearAllMocks()
    mocks.auth.value.token = 'fake-token'
    mocks.previewChallenge.mockResolvedValue(preview)
    // Never settles, so that no test navigates.
    mocks.joinChallengeByUrl.mockReturnValue(new Promise(() => {}))
    mocks.fetchScorecard.mockResolvedValue({ restorable: false, scorecard: null })
    mocks.fetchCustomMetrics.mockResolvedValue([])
    mocks.fetchExerciseCatalogEntry.mockResolvedValue({ name: 'Dead Hang' })
    mocks.fetchMetricCatalog.mockResolvedValue({
      entries: [{ display_name: 'Grip strength (left)', name: 'grip_strength_left', unit: 'kg' }],
    })
  })

  afterEach(() => {
    render(null, root)
    root.remove()
  })

  test.each([
    ['a link', { challenge: url }],
    ['an old link with confirm=1', { challenge: url, confirm: '1' }],
  ])('%s shows the challenge and joins only on the click', async (_label, query) => {
    mocks.query = query
    show()
    await settle()
    expect(root.querySelector('h1')?.textContent).toBe('December steps')
    expect(mocks.joinChallengeByUrl).not.toHaveBeenCalled()

    await click('Join')
    expect(mocks.joinChallengeByUrl).toHaveBeenCalledExactlyOnceWith(url, {})
  })

  test('an improvement says what joining shares, other challenges do not', async () => {
    mocks.query = { challenge: url }
    show()
    await settle()
    expect(root.querySelector('.challenge-sharing-note')).toBeNull()
    render(null, root)

    mocks.previewChallenge.mockResolvedValue({
      ...preview,
      spec: { ...preview.spec, aggregation: 'pct_change', pattern: 'strength_score', unit: '%' },
    })
    show()
    await settle()
    const note = root.querySelector('.challenge-sharing-note')
    expect(note?.textContent).toContain('your start value and your current value of Strength Score')
    const button = root.querySelector('button')!
    expect(note!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('an assessment shows its tests and what is shared, and can bring its scorecard along', async () => {
    mocks.query = { challenge: url }
    mocks.previewChallenge.mockResolvedValue(assessment)
    mocks.joinChallengeByUrl.mockResolvedValue({})
    mocks.setScorecard.mockRejectedValue(new Error('Server is away'))
    show()
    await settle()
    await settle()
    expect(root.querySelector('.challenge-card-tests')?.textContent).toBe(
      '1 test in 1 areaHeartVO2 max reads VO2 Max, latest · 100 points at 50 mL/kg/min',
    )
    expect(root.querySelector('.challenge-sharing-note')?.textContent).toContain('your points on each test')
    expect(buttons()).toEqual(['Join', 'Join and use this as my scorecard'])

    await click('Join and use this as my scorecard')
    expect(mocks.joinChallengeByUrl).toHaveBeenCalledExactlyOnceWith(url, { announce_updates: false })
    expect(mocks.setScorecard.mock.calls[0][0]).toEqual(card)
    expect(root.querySelector('[role=alert]')?.textContent).toBe(
      'You have joined, but the scorecard could not be saved: Server is away Go to the challenge',
    )
  })

  test.each([
    ['unlisted', true],
    ['public', false],
    [undefined, false],
  ])('posting improvements in a challenge that is %s starts as %s', async (visibility, checked) => {
    mocks.query = { challenge: url }
    mocks.previewChallenge.mockResolvedValue({ ...assessment, visibility })
    show()
    await settle()
    const box = root.querySelector<HTMLInputElement>('input[type=checkbox]')!
    expect(box.closest('label')!.textContent).toContain("Post in the challenge's thread when I improve")
    expect(box.checked).toBe(checked)
    act(() => box.click())
    await click('Join')
    expect(mocks.joinChallengeByUrl).toHaveBeenCalledExactlyOnceWith(url, { announce_updates: !checked })
  })

  test('there are no improvements to post in a challenge scored by a total', async () => {
    mocks.query = { challenge: url }
    mocks.previewChallenge.mockResolvedValue({
      ...preview,
      end_ts: assessment.end_ts,
      visibility: 'unlisted',
    })
    show()
    await settle()
    expect(root.querySelector('input')).toBeNull()
  })

  test('a test is shown with everything its points follow from, whatever the host named it', async () => {
    const [heart] = card.areas
    const [vo2] = heart.rows
    const rows: ScorecardRow[] = [
      { ...vo2, source: { metric: 'weight', pick: 'latest', type: 'metric' } },
      {
        ...vo2,
        id: 'grip',
        name: 'Grip strength',
        paired_source: { metric: 'body_fat', pick: 'latest', type: 'metric' },
        source: { metric: 'grip_strength_left', pick: 'best', type: 'metric' },
      },
      {
        ...vo2,
        id: 'hang',
        name: 'Hang',
        source: { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' },
      },
      { ...vo2, id: 'per_kg', name: 'Fitness', reference: { per: 'bodyweight', value: 0.5 } },
      { ...vo2, id: 'by_sex', name: 'Endurance', reference: { female: 40, male: 50 } },
      { ...vo2, id: 'unscored', name: 'Unscored', reference: undefined },
    ]
    mocks.query = { challenge: url }
    mocks.previewChallenge.mockResolvedValue({
      ...assessment,
      spec: { ...assessment.spec, scorecard: { ...card, areas: [{ ...heart, rows }] } },
    })
    show()
    await settle()
    await settle()
    expect([...root.querySelectorAll('.challenge-card-tests li li')].map((li) => li.textContent)).toEqual([
      'VO2 max reads Weight, latest · 100 points at 50 kg',
      'Grip strength reads Grip strength (left), best of 12 months; Body Fat, latest · 100 points at 50 kg',
      'Hang reads Longest time of Dead Hang · 100 points at 50 s',
      'Fitness reads VO2 Max, latest · 100 points at 0.5 × your bodyweight',
      'Endurance reads VO2 Max, latest · 100 points at 50 mL/kg/min for men, 40 mL/kg/min for women',
    ])
    expect(root.querySelector('.challenge-sharing-note')?.textContent).toContain(
      'Your results, bodyweight and sex can be worked out from the points.',
    )
  })

  test('the scorecard is not offered to someone who has one', async () => {
    mocks.query = { challenge: url }
    mocks.previewChallenge.mockResolvedValue(assessment)
    mocks.fetchScorecard.mockResolvedValue({ restorable: false, scorecard: { areas: [], name: 'Mine' } })
    show()
    await settle()
    await settle()
    expect(buttons()).toEqual(['Join'])
  })

  test('logged out, it reads nothing and links to login and back', async () => {
    mocks.auth.value.token = undefined
    mocks.query = { challenge: url, confirm: '1' }
    show()
    await settle()
    expect(mocks.previewChallenge).not.toHaveBeenCalled()
    expect(mocks.joinChallengeByUrl).not.toHaveBeenCalled()
    expect(root.querySelector('a')?.getAttribute('href')).toBe(
      `/login?next=${encodeURIComponent(`/challenges/join?challenge=${encodeURIComponent(url)}`)}`,
    )
  })
})
