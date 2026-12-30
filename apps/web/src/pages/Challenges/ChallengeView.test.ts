// @vitest-environment jsdom
import type { ChallengeStanding, PublicChallenge } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../components/charts/TrendLineChart', () => ({ TrendLineChart: () => null }))

import { ChallengeView } from './ChallengeView'

const challenge: PublicChallenge = {
  banner_url: null,
  effective_bucket_size: '1d',
  end_ts: '2026-07-01T00:00:00.000Z',
  host_identity: 'https://aurboda.example/u/freja',
  join_token: 'made-up',
  members: [],
  name: 'June steps',
  profile_url: 'https://aurboda.example/u/freja',
  share_url: 'https://aurboda.example/u/freja/june-steps',
  spec: { aggregation: 'sum', bucket_size: '1d', pattern: 'steps', source_type: 'metric', unit: 'steps' },
  start_ts: '2026-06-01T00:00:00.000Z',
  timezone: 'UTC',
  visibility: 'public',
}

const freja: ChallengeStanding = {
  buckets: [],
  display_name: 'freja',
  identity_base_url: 'https://aurboda.example/u/freja',
  last_updated: null,
  stale: false,
  status: 'active',
  total: 0,
}

const shown = (props: {
  challenge?: PublicChallenge
  failed?: boolean
  loading?: boolean
  standings?: ChallengeStanding[]
}): HTMLElement => {
  const box = document.createElement('div')
  act(() =>
    render(
      h(ChallengeView, {
        actions: null,
        attribution: null,
        challenge,
        loading: false,
        standings: undefined,
        ...props,
      }),
      box,
    ),
  )
  return box
}

describe('ChallengeView', () => {
  it('says that the standings could not be loaded, instead of an empty leaderboard', () => {
    const box = shown({ failed: true })
    expect(box.querySelector('[role=alert]')?.textContent).toContain('The standings could not be loaded')
    expect(box.querySelector('table')).toBeNull()
  })

  it('shows an improvement in percent with where it started, and no place on the podium without one', () => {
    const ended: PublicChallenge = {
      ...challenge,
      spec: { ...challenge.spec, aggregation: 'pct_change', pattern: 'strength_score', unit: '%' },
    }
    const box = shown({
      challenge: ended,
      standings: [
        { ...freja, baseline: 62, current: 71, total: 14.5 },
        { ...freja, baseline: null, current: null, identity_base_url: 'https://aurboda.example/u/olle' },
      ],
    })
    expect(box.querySelector('.challenge-view-meta')?.textContent).toContain('Strength Score · improvement ·')
    const cells = (row: Element) => [...row.children].map((c) => c.textContent)
    const [first, second] = [...box.querySelectorAll('tbody tr')].map(cells)
    expect([first[0], first[2]]).toEqual(['🏆', '+14.5%62 → 71'])
    expect([second[0], second[2]]).toEqual(['2', '—No result yet'])
  })

  it('shows the leaderboard of standings that loaded', () => {
    const box = shown({ standings: [freja] })
    expect(box.querySelector('[role=alert]')).toBeNull()
    expect(box.querySelector('tbody')?.textContent).toContain('freja')
    expect(box.textContent).toContain('No data yet.')
  })
})
