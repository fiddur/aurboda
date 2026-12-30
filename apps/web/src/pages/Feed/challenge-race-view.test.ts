import type { ChallengeStanding, PublicChallenge, QuantChallengeDocument } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { memberColor } from '../Challenges/member-colors'
import {
  asStructuredChallenge,
  challengeHost,
  liveRaceView,
  localChallengeRef,
  structuredRaceView,
} from './challenge-race-view'

const doc: QuantChallengeDocument = {
  endTime: '2026-12-01T00:00:00.000Z',
  host: { name: 'eva', url: 'https://other.example/u/eva' },
  kind: 'challenge',
  metric: 'steps',
  name: 'Eva’s steps',
  scoring: 'sum',
  startTime: '2026-11-01T00:00:00.000Z',
  timezone: 'UTC',
  unit: 'steps',
  url: 'https://other.example/u/eva/nov',
}

const publicChallenge: PublicChallenge = {
  effective_bucket_size: '1d',
  end_ts: '2026-12-01T00:00:00.000Z',
  host_identity: 'https://qs.example/u/freja',
  join_token: 'jt',
  members: [],
  name: 'November steps',
  profile_url: 'https://qs.example/u/freja',
  share_url: 'https://qs.example/u/freja/nov',
  spec: { aggregation: 'sum', bucket_size: 'auto', pattern: 'steps', source_type: 'metric', unit: 'steps' },
  start_ts: '2026-11-01T00:00:00.000Z',
  timezone: 'UTC',
  visibility: 'public',
}

const standing = (name: string, total: number, over: Partial<ChallengeStanding> = {}): ChallengeStanding => ({
  buckets: [{ bucket_start: '2026-11-01T00:00:00.000Z', value: total }],
  display_name: name,
  identity_base_url: `https://qs.example/u/${name}`,
  last_updated: null,
  stale: false,
  status: 'active',
  total,
  ...over,
})

describe('localChallengeRef', () => {
  const origin = 'https://qs.example'

  test('a challenge link on this instance gives its user and slug', () => {
    expect(localChallengeRef('https://qs.example/u/freja/nov', origin)).toEqual({
      slug: 'nov',
      username: 'freja',
    })
    expect(localChallengeRef('https://qs.example/u/fr%20eja/nov/?embed=1', origin)).toEqual({
      slug: 'nov',
      username: 'fr eja',
    })
  })

  test('another origin, another path or a broken URL is not local', () => {
    expect(localChallengeRef('https://other.example/u/freja/nov', origin)).toBeNull()
    expect(localChallengeRef('https://qs.example/challenges', origin)).toBeNull()
    expect(localChallengeRef('https://qs.example/u/freja/nov/extra', origin)).toBeNull()
    expect(localChallengeRef('not a url', origin)).toBeNull()
  })
})

describe('challengeHost', () => {
  test('the host of a link, or null', () => {
    expect(challengeHost('https://other.example/u/eva/nov')).toBe('other.example')
    expect(challengeHost('nope')).toBeNull()
  })
})

describe('structuredRaceView', () => {
  test('a resolved document without standings has no rows, no race and no as-of line', () => {
    const view = structuredRaceView(asStructuredChallenge(doc, undefined))
    expect(view).toMatchObject({
      link: 'https://other.example/u/eva/nov',
      name: 'Eva’s steps',
      rows: [],
      series: [],
      specLabel: 'steps · sum',
      totalHeader: 'Total',
    })
    expect(view.asOf).toBeUndefined()
    expect(view.xDomain[1].toISOString()).toBe('2026-11-30T23:59:59.999Z')
  })

  test('a peer-supplied non-http link is dropped', () => {
    expect(
      structuredRaceView(asStructuredChallenge({ ...doc, url: 'javascript:alert(1)' }, undefined)).link,
    ).toBeNull()
  })

  test('standings become ranked rows and an as-of line', () => {
    const view = structuredRaceView(
      asStructuredChallenge(doc, {
        asOf: '2026-11-03T12:00:00.000Z',
        bucket: '1d',
        challenge: doc.url,
        kind: 'standings',
        members: [
          {
            lastUpdated: null,
            name: 'eva',
            rank: 1,
            samples: [{ offset: 0, sum: 500 }],
            stale: true,
            total: 500,
            url: 'https://other.example/u/eva',
          },
        ],
      }),
    )
    expect(view.rows).toEqual([
      {
        color: memberColor(0),
        key: 'https://other.example/u/eva',
        name: 'eva',
        rank: 1,
        stale: true,
        total: '500 steps',
      },
    ])
    expect(view.series).toHaveLength(1)
    expect(view.asOf).toBe('2026-11-03T12:00:00.000Z')
  })
})

describe('liveRaceView', () => {
  test('active members ranked by total, equal totals sharing a rank, one race line each', () => {
    const view = liveRaceView(publicChallenge, [
      standing('freja', 1200),
      standing('olle', 1200),
      standing('eva', 300),
      standing('gone', 9000, { status: 'withdrawn' }),
    ])
    expect(view.rows.map((r) => [r.name, r.rank])).toEqual([
      ['freja', 1],
      ['olle', 1],
      ['eva', 3],
    ])
    expect(view.series).toHaveLength(3)
    expect(view.link).toBe('https://qs.example/u/freja/nov')
    expect(view.asOf).toBeUndefined()
  })

  test('a member keeps the colour of its joining order whatever its rank, on its line and its row', () => {
    const view = liveRaceView(publicChallenge, [
      standing('olle', 900, { join_order: 2 }),
      standing('eva', 500, { join_order: 1 }),
      standing('freja', 100, { join_order: 0 }),
    ])
    const expected = [
      ['olle', memberColor(2)],
      ['eva', memberColor(1)],
      ['freja', memberColor(0)],
    ]
    expect(view.rows.map((r) => [r.name, r.color])).toEqual(expected)
    expect(view.series.map((s) => [s.name, s.color])).toEqual(expected)
  })

  test('without a joining order (an older host) colours follow the leaderboard position', () => {
    const view = liveRaceView(publicChallenge, [standing('olle', 900), standing('eva', 500)])
    expect(view.rows.map((r) => r.color)).toEqual([memberColor(0), memberColor(1)])
    expect(view.series.map((s) => s.color)).toEqual([memberColor(0), memberColor(1)])
  })

  test('an improvement: ranked by percent, last without a start value, each with where it started', () => {
    const spec = {
      ...publicChallenge.spec,
      aggregation: 'pct_change' as const,
      pattern: 'strength_score',
      unit: '%',
    }
    const bucket = (value: number) => [{ bucket_start: '2026-11-01T00:00:00.000Z', value }]
    const view = liveRaceView({ ...publicChallenge, spec }, [
      standing('freja', 14.5, { baseline: 62, current: 71 }),
      standing('olle', -3.1, { baseline: 65, buckets: bucket(-3.1), current: 63 }),
      standing('eva', 0, { baseline: null, buckets: [], current: null }),
    ])
    expect(view.changeFormat?.(3)).toBe('+3%')
    expect(view.totalHeader).toBe('Change')
    expect(view.rows.map((r) => [r.name, r.rank, r.total, r.detail])).toEqual([
      ['freja', 1, '+14.5%', '62 → 71'],
      ['olle', 2, '−3.1%', '65 → 63'],
      ['eva', 3, '—', 'No result yet'],
    ])
    expect(view.series.map((s) => s.data.at(-1)?.value)).toEqual([14.5, -3.1])
  })

  test('no standings yet draws nothing', () => {
    const view = liveRaceView(publicChallenge, [])
    expect(view.rows).toEqual([])
    expect(view.series).toEqual([])
  })
})
