// @vitest-environment jsdom
import type { ChallengePreview } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'fake-token' as string | undefined } },
  joinChallengeByUrl: vi.fn(),
  previewChallenge: vi.fn(),
  query: {} as Record<string, string>,
}))

// react-query's own build imports React, which only the bundler maps to Preact.
vi.mock('@tanstack/react-query', () => ({
  useMutation: ({ mutationFn }: { mutationFn: () => unknown }) => ({ mutate: () => mutationFn() }),
  useQuery: ({ enabled, queryFn }: { enabled: boolean; queryFn: () => unknown }) => ({
    data: enabled ? queryFn() : undefined,
  }),
}))
vi.mock('preact-iso', () => ({ useLocation: () => ({ query: mocks.query }) }))
vi.mock('../../state/auth', () => ({ auth: mocks.auth }))
vi.mock('../../state/api', () => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  joinChallengeByUrl: mocks.joinChallengeByUrl,
  previewChallenge: mocks.previewChallenge,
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
const show = () => render(h(ChallengeJoin, {}), root)
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('ChallengeJoin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.value.token = 'fake-token'
    mocks.previewChallenge.mockReturnValue(preview)
  })

  afterEach(() => render(null, root))

  test.each([
    ['a link', { challenge: url }],
    ['an old link with confirm=1', { challenge: url, confirm: '1' }],
  ])('%s shows the challenge and joins only on the click', async (_label, query) => {
    mocks.query = query
    show()
    await settle()
    expect(root.querySelector('h1')?.textContent).toBe('December steps')
    expect(mocks.joinChallengeByUrl).not.toHaveBeenCalled()

    root.querySelector('button')?.click()
    expect(mocks.joinChallengeByUrl).toHaveBeenCalledExactlyOnceWith(url)
  })

  test('an improvement says what joining shares, other challenges do not', async () => {
    mocks.query = { challenge: url }
    show()
    await settle()
    expect(root.querySelector('.challenge-sharing-note')).toBeNull()
    render(null, root)

    mocks.previewChallenge.mockReturnValue({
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
