import type {
  Challenge,
  ChallengeParticipation,
  ChallengeSpec,
  ChallengeStanding,
  PublicChallenge,
} from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  challengeCardPicks,
  challengeCardTitle,
  challengeCardView,
  defaultChallengeUrl,
  findChallengeCardTarget,
} from './challengeCard'

const ORIGIN = 'https://qs.example'
const now = new Date('2026-11-15T12:00:00.000Z')

const spec: ChallengeSpec = {
  aggregation: 'sum',
  bucket_size: 'auto',
  pattern: 'steps',
  source_type: 'metric',
  unit: 'steps',
}

const hostedChallenge = (
  slug: string,
  start: string,
  end: string,
  over: Partial<Challenge> = {},
): Challenge => ({
  announce_winner: true,
  announcement_pending: false,
  created_at: '2026-10-01T00:00:00.000Z',
  end_ts: end,
  id: `00000000-0000-4000-8000-${slug.padStart(12, '0')}`,
  name: `Hosted ${slug}`,
  share_url: `${ORIGIN}/u/freja/${slug}`,
  slug,
  spec,
  start_ts: start,
  timezone: 'UTC',
  updated_at: '2026-10-01T00:00:00.000Z',
  visibility: 'unlisted',
  ...over,
})

const participation = (
  id: string,
  url: string,
  start: string,
  end: string,
  over: Partial<ChallengeParticipation> = {},
): ChallengeParticipation => ({
  challenge_url: url,
  created_at: '2026-10-01T00:00:00.000Z',
  end_ts: end,
  host_identity: 'https://other.example/u/eva',
  id: `00000000-0000-4000-9000-${id.padStart(12, '0')}`,
  name: `Joined ${id}`,
  spec,
  start_ts: start,
  status: 'active',
  timezone: 'UTC',
  ...over,
})

const ongoingLate = hostedChallenge('late', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
const ongoingSoon = participation(
  '1',
  'https://other.example/u/eva/soon',
  '2026-11-01T00:00:00.000Z',
  '2026-11-20T00:00:00.000Z',
)
const upcoming = participation(
  '2',
  'https://other.example/u/eva/next',
  '2026-12-01T00:00:00.000Z',
  '2027-01-01T00:00:00.000Z',
)
const endedOld = hostedChallenge('old', '2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')
const endedRecent = participation(
  '3',
  'https://other.example/u/eva/oct',
  '2026-10-01T00:00:00.000Z',
  '2026-11-01T00:00:00.000Z',
)
const withdrawn = participation(
  '4',
  'https://other.example/u/eva/gone',
  '2026-11-01T00:00:00.000Z',
  '2026-11-18T00:00:00.000Z',
  { status: 'withdrawn' },
)

describe('challengeCardPicks', () => {
  test('ongoing ending soonest, then upcoming, then ended most recent first', () => {
    const picks = challengeCardPicks([endedOld, ongoingLate], [upcoming, endedRecent, ongoingSoon], now)
    expect(picks.map((p) => [p.name, p.status])).toEqual([
      ['Joined 1', 'ongoing'],
      ['Hosted late', 'ongoing'],
      ['Joined 2', 'upcoming'],
      ['Joined 3', 'ended'],
      ['Hosted old', 'ended'],
    ])
    expect(picks[1].url).toBe(`${ORIGIN}/u/freja/late`)
    expect(picks[1].source).toEqual({ challenge: ongoingLate, kind: 'hosted' })
    expect(picks[0].detail).toMatch(/^steps · sum · /)
  })

  test('leaves withdrawn participations out', () => {
    const picks = challengeCardPicks([], [withdrawn, ongoingSoon], now)
    expect(picks.map((p) => p.name)).toEqual(['Joined 1'])
  })

  test('drops a challenge whose URL is not an http(s) URL', () => {
    const odd = participation('5', 'not a url', '2026-11-01T00:00:00.000Z', '2026-11-19T00:00:00.000Z')
    expect(challengeCardPicks([], [odd], now)).toEqual([])
  })

  test('defaultChallengeUrl is the first pick, or undefined with none', () => {
    expect(defaultChallengeUrl(challengeCardPicks([ongoingLate], [upcoming], now))).toBe(
      `${ORIGIN}/u/freja/late`,
    )
    expect(defaultChallengeUrl([])).toBeUndefined()
  })
})

describe('findChallengeCardTarget', () => {
  test('a hosted challenge: its user and slug, linking to its page', () => {
    expect(findChallengeCardTarget(`${ORIGIN}/u/freja/late`, [ongoingLate], [], ORIGIN)).toEqual({
      href: ongoingLate.share_url,
      kind: 'hosted',
      slug: 'late',
      username: 'freja',
    })
  })

  test('matches the canonical form: a trailing slash or query on the stored URL still matches', () => {
    expect(
      findChallengeCardTarget(`${ORIGIN}/u/freja/late/?ref=x#top`, [ongoingLate], [], ORIGIN)?.kind,
    ).toBe('hosted')
    expect(
      findChallengeCardTarget('https://other.example/u/eva/soon/', [], [ongoingSoon], ORIGIN)?.kind,
    ).toBe('joined')
  })

  test('decodes an encoded user and slug', () => {
    const encoded = hostedChallenge('x', '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', {
      share_url: `${ORIGIN}/u/fr%C3%A9ja/l%C3%B6p`,
    })
    expect(findChallengeCardTarget(encoded.share_url, [encoded], [], ORIGIN)).toMatchObject({
      slug: 'löp',
      username: 'fréja',
    })
  })

  test('a joined remote challenge links to the joined page here', () => {
    expect(findChallengeCardTarget(ongoingSoon.challenge_url, [ongoingLate], [ongoingSoon], ORIGIN)).toEqual({
      href: `/challenges/joined/${ongoingSoon.id}`,
      kind: 'joined',
      participation: ongoingSoon,
    })
  })

  test('a joined challenge hosted on this server links to its own page', () => {
    const local = participation(
      '6',
      `${ORIGIN}/u/anna/run`,
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
    )
    expect(findChallengeCardTarget(local.challenge_url, [], [local], ORIGIN)?.href).toBe(local.challenge_url)
  })

  test('null once you left (withdrawn) or it is gone', () => {
    expect(findChallengeCardTarget(withdrawn.challenge_url, [], [withdrawn], ORIGIN)).toBeNull()
    expect(
      findChallengeCardTarget(`${ORIGIN}/u/freja/deleted`, [ongoingLate], [ongoingSoon], ORIGIN),
    ).toBeNull()
    expect(findChallengeCardTarget('not a url', [ongoingLate], [ongoingSoon], ORIGIN)).toBeNull()
  })
})

const publicChallenge: PublicChallenge = {
  effective_bucket_size: '1d',
  end_ts: '2026-12-01T00:00:00.000Z',
  host_identity: `${ORIGIN}/u/freja`,
  join_token: 'jt',
  members: [],
  name: 'November steps',
  profile_url: `${ORIGIN}/u/freja`,
  share_url: `${ORIGIN}/u/freja/nov`,
  spec,
  start_ts: '2026-11-01T00:00:00.000Z',
  timezone: 'UTC',
  visibility: 'public',
}

const standing = (name: string, total: number, over: Partial<ChallengeStanding> = {}): ChallengeStanding => ({
  buckets: [{ bucket_start: '2026-11-01T00:00:00.000Z', value: total }],
  display_name: name,
  identity_base_url: `${ORIGIN}/u/${name}`,
  last_updated: null,
  stale: false,
  status: 'active',
  total,
  ...over,
})

const standings = [
  standing('a', 500),
  standing('gone', 900, { status: 'withdrawn' }),
  standing('b', 500),
  standing('c', 300),
  standing('d', 0),
]

describe('challengeCardView', () => {
  const afterEnd = new Date('2026-12-02T00:00:00.000Z')

  test('while running: no medals, not finished, no join link, the window in the spec line', () => {
    const { view, finished } = challengeCardView(publicChallenge, standings, now)
    expect(finished).toBe(false)
    expect(view.link).toBeNull()
    expect(view.rows.map((r) => r.medal)).toEqual([undefined, undefined, undefined, undefined])
    expect(view.specLabel).toMatch(/^steps · sum \(steps\) · .+ – .+$/)
  })

  test('once ended: ties share a medal (1, 1, 3), a zero total gets none, and it is finished', () => {
    const { view, finished } = challengeCardView(publicChallenge, standings, afterEnd)
    expect(finished).toBe(true)
    expect(view.rows.map((r) => [r.name, r.rank, r.medal])).toEqual([
      ['a', 1, '🏆'],
      ['b', 1, '🏆'],
      ['c', 3, '🥉'],
      ['d', 4, undefined],
    ])
  })

  test('ended with nothing logged: not finished, no medals', () => {
    const { view, finished } = challengeCardView(
      publicChallenge,
      [standing('a', 0), standing('b', 0)],
      afterEnd,
    )
    expect(finished).toBe(false)
    expect(view.rows.every((r) => r.medal === undefined)).toBe(true)
  })
})

describe('challengeCardTitle', () => {
  test("the configured title, else the challenge's name, else Challenge", () => {
    expect(challengeCardTitle({ title: 'Office steps' }, 'November steps')).toBe('Office steps')
    expect(challengeCardTitle({ title: '  ' }, 'November steps')).toBe('November steps')
    expect(challengeCardTitle({}, 'November steps')).toBe('November steps')
    expect(challengeCardTitle({})).toBe('Challenge')
  })
})
