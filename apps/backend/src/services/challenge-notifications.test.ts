import type { ChallengeStanding } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { ChallengeMemberRecord, ChallengeParticipationRecord, ChallengeRecord } from '../db/index.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import { auditError } from './audit-log.ts'
import {
  challengeFinishedNotice,
  challengeJoinedNotice,
  challengePlacing,
  type FinishedParticipationsDeps,
  notifyChallengeJoined,
  notifyFinishedParticipations,
  notifyHostedChallengeFinished,
  ordinal,
} from './challenge-notifications.ts'
import {
  MAX_ANNOUNCE_AGE_MS,
  MAX_ANNOUNCEMENTS_PER_SWEEP,
  RESULT_GRACE_MS,
  STALE_ACCEPT_AFTER_MS,
} from './challenge-results.ts'

vi.mock('./audit-log.ts', () => ({ auditError: vi.fn() }))

const WEB = 'https://aurboda.net'
const HOUR = 60 * 60 * 1000

const standing = (
  identity: string,
  total: number,
  status: ChallengeStanding['status'] = 'active',
  stale = false,
): ChallengeStanding => ({
  buckets: [],
  display_name: identity.split('/').at(-1) ?? identity,
  identity_base_url: identity,
  last_updated: null,
  stale,
  status,
  total,
})

const spec = {
  activity_type_id: null,
  aggregation: 'sum' as const,
  bucket_size: 'auto' as const,
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'distance',
  scorecard: null,
  source_type: 'metric' as const,
  unit: 'km',
}

const challenge = (overrides: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  announce_winner: false,
  banner_updated_at: null,
  created_at: new Date('2026-08-01T00:00:00Z'),
  end_ts: new Date('2026-08-31T22:00:00Z'),
  id: 'c1',
  is_public: true,
  join_token: 'jt',
  name: 'August run',
  result_published_at: null,
  slug: 'aug run',
  spec,
  start_ts: new Date('2026-07-31T22:00:00Z'),
  timezone: 'Europe/Stockholm',
  updated_at: new Date('2026-08-01T00:00:00Z'),
  ...overrides,
})

const member = (overrides: Partial<ChallengeMemberRecord> = {}): ChallengeMemberRecord => ({
  actor: null,
  actor_verified_at: null,
  cache_stamp: null,
  cached_baseline: null,
  cached_breakdown: null,
  cached_buckets: null,
  cached_current: null,
  cached_total: null,
  challenge_id: 'c1',
  data_endpoint_url: null,
  data_last_updated: null,
  display_name: 'Bob',
  id: 'm1',
  identity_base_url: 'https://other.example/u/bob',
  joined_at: new Date('2026-08-02T00:00:00Z'),
  kind: 'remote',
  last_error: null,
  last_fetched_at: null,
  local_user: null,
  status: 'active',
  ...overrides,
})

const collectRaised = () => {
  const raised: [string, RaiseNotificationInput][] = []
  const raiseBestEffort = vi.fn(async (user: string, input: RaiseNotificationInput) => {
    raised.push([user, input])
  })
  return { raised, raiseBestEffort }
}

describe('challengePlacing', () => {
  const standings = [
    standing('a', 50),
    standing('b', 40),
    standing('c', 40),
    standing('d', 10),
    standing('gone', 99, 'withdrawn'),
  ]

  test('ranks active members by competition ranking, withdrawn members left out', () => {
    expect(challengePlacing(standings, 'a', 'sum')).toEqual({
      member_count: 4,
      rank: 1,
      tied: false,
      total: 50,
    })
    expect(challengePlacing(standings, 'd', 'sum')).toEqual({
      member_count: 4,
      rank: 4,
      tied: false,
      total: 10,
    })
  })

  test('marks a tie', () => {
    expect(challengePlacing(standings, 'b', 'sum')).toEqual({
      member_count: 4,
      rank: 2,
      tied: true,
      total: 40,
    })
    expect(challengePlacing(standings, 'c', 'sum')).toMatchObject({ rank: 2, tied: true })
  })

  test('of an improvement: no placing without a start value, and none of those tie with a score of 0', () => {
    const improvement = [
      { ...standing('new', 0), baseline: null },
      { ...standing('same', 0), baseline: 40 },
      { ...standing('up', 14.52), baseline: 62 },
    ]
    expect(challengePlacing(improvement, 'new', 'pct_change')).toBeNull()
    expect(challengePlacing(improvement, 'same', 'pct_change')).toEqual({
      member_count: 3,
      rank: 2,
      tied: false,
      total: 0,
    })
  })

  test('is null for a withdrawn member or someone not in the challenge', () => {
    expect(challengePlacing(standings, 'gone', 'sum')).toBeNull()
    expect(challengePlacing(standings, 'nobody', 'sum')).toBeNull()
  })
})

describe('ordinal', () => {
  test.each([
    [1, '1st'],
    [2, '2nd'],
    [3, '3rd'],
    [4, '4th'],
    [11, '11th'],
    [12, '12th'],
    [13, '13th'],
    [21, '21st'],
    [22, '22nd'],
    [101, '101st'],
    [111, '111th'],
  ])('%i is %s', (n, expected) => {
    expect(ordinal(n)).toBe(expected)
  })
})

describe('challengeJoinedNotice', () => {
  test('names the member and the challenge, links to the challenge and keys on the identity', () => {
    expect(challengeJoinedNotice('alice', challenge(), member())).toEqual({
      data: {
        challenge_id: 'c1',
        identity_base_url: 'https://other.example/u/bob',
        kind: 'remote',
        member_id: 'm1',
      },
      dedupe_key: 'challenge_joined:c1:https://other.example/u/bob',
      link: '/u/alice/aug%20run',
      title: 'Bob joined August run',
      type: 'challenge_joined',
    })
  })

  test('a rejoin, a new member row with the same identity, has the same key', () => {
    const first = challengeJoinedNotice('alice', challenge(), member({ id: 'm1' }))
    const rejoin = challengeJoinedNotice('alice', challenge(), member({ id: 'm2' }))
    expect(rejoin.dedupe_key).toBe(first.dedupe_key)
  })
})

describe('notifyChallengeJoined', () => {
  test('tells the host', async () => {
    const { raised, raiseBestEffort } = collectRaised()
    await notifyChallengeJoined(raiseBestEffort)('alice', challenge(), member())
    expect(raised.map(([user, input]) => [user, input.type])).toEqual([['alice', 'challenge_joined']])
  })

  test('says nothing when the host is the member', async () => {
    const { raised, raiseBestEffort } = collectRaised()
    await notifyChallengeJoined(raiseBestEffort)(
      'alice',
      challenge(),
      member({ kind: 'local', local_user: 'alice' }),
    )
    expect(raised).toEqual([])
  })
})

describe('challengeFinishedNotice', () => {
  const base = {
    aggregation: 'sum' as const,
    challengeUrl: `${WEB}/u/alice/aug`,
    link: '/u/alice/aug',
    name: 'August run',
    unit: 'km',
  }

  test('gives the placing, rounded to one decimal', () => {
    expect(
      challengeFinishedNotice({ ...base, placing: { member_count: 7, rank: 2, tied: false, total: 42.46 } }),
    ).toEqual({
      body: 'You placed 2nd of 7 with 42.5 km.',
      data: { challenge_url: `${WEB}/u/alice/aug`, member_count: 7, rank: 2, total: 42.46, unit: 'km' },
      dedupe_key: `challenge_finished:${WEB}/u/alice/aug`,
      link: '/u/alice/aug',
      title: 'August run has ended',
      type: 'challenge_finished',
    })
  })

  test('writes an improvement in percent', () => {
    expect(
      challengeFinishedNotice({
        ...base,
        aggregation: 'pct_change',
        placing: { member_count: 3, rank: 2, tied: false, total: 14.23 },
        unit: '%',
      }).body,
    ).toBe('You placed 2nd of 3 with +14.2%.')
  })

  test('says tied on a tie', () => {
    expect(
      challengeFinishedNotice({ ...base, placing: { member_count: 3, rank: 1, tied: true, total: 10 } }).body,
    ).toBe('You placed tied 1st of 3 with 10 km.')
  })

  test('points to the standings without a placing', () => {
    expect(challengeFinishedNotice({ ...base, placing: null })).toMatchObject({
      body: 'The final standings are on the challenge page.',
      data: { member_count: null, rank: null, total: null },
    })
  })
})

describe('notifyHostedChallengeFinished', () => {
  test('tells the host and every active local member, each with their own placing', async () => {
    const { raised, raiseBestEffort } = collectRaised()
    const members = [
      member({ id: 'h', identity_base_url: `${WEB}/u/alice`, kind: 'local', local_user: 'alice' }),
      member({ id: 'l', identity_base_url: `${WEB}/u/carol`, kind: 'local', local_user: 'carol' }),
      member({ id: 'w', kind: 'local', local_user: 'dave', status: 'withdrawn' }),
      member({ id: 'r' }),
    ]
    await notifyHostedChallengeFinished({ listMembers: async () => members, raiseBestEffort, webHost: WEB })(
      'alice',
      challenge(),
      [
        standing(`${WEB}/u/alice`, 30),
        standing(`${WEB}/u/carol`, 40),
        standing('https://other.example/u/bob', 5),
      ],
    )

    expect(raised.map(([user]) => user)).toEqual(['alice', 'carol'])
    expect(raised[0]![1]).toMatchObject({
      body: 'You placed 2nd of 3 with 30 km.',
      dedupe_key: `challenge_finished:${WEB}/u/alice/aug%20run`,
      link: '/u/alice/aug%20run',
      title: 'August run has ended',
    })
    expect(raised[1]![1]).toMatchObject({ body: 'You placed 1st of 3 with 40 km.' })
  })

  test('tells the host without a placing when the host did not take part', async () => {
    const { raised, raiseBestEffort } = collectRaised()
    await notifyHostedChallengeFinished({ listMembers: async () => [], raiseBestEffort, webHost: WEB })(
      'alice',
      challenge(),
      [],
    )
    expect(raised.map(([user, input]) => [user, input.body])).toEqual([
      ['alice', 'The final standings are on the challenge page.'],
    ])
  })
})

describe('notifyFinishedParticipations', () => {
  const now = new Date('2026-09-01T12:00:00Z')
  const remoteUrl = 'https://host.example/u/freja/aug'

  const participation = (
    overrides: Partial<ChallengeParticipationRecord> = {},
  ): ChallengeParticipationRecord => ({
    challenge_object_uri: null,
    challenge_url: remoteUrl,
    created_at: new Date('2026-08-01T00:00:00Z'),
    data_token: 'tok',
    end_ts: new Date(now.getTime() - 7 * HOUR),
    host_actor_uri: null,
    host_checked_at: null,
    host_identity: 'https://host.example/u/freja',
    id: 'p1',
    name: 'Stored name',
    protocol: 'aurboda',
    spec,
    start_ts: new Date('2026-08-01T00:00:00Z'),
    status: 'active',
    thread_attendees: [],
    thread_audiences: [],
    thread_synced_at: null,
    thread_url: null,
    timezone: 'UTC',
    ...overrides,
  })

  const hostView = (standings: ChallengeStanding[] | undefined, endTs = participation().end_ts) => ({
    challenge: { end_ts: endTs.toISOString(), name: 'August run' },
    standings,
  })

  const deps = (overrides: Partial<FinishedParticipationsDeps> = {}) => {
    const { raised, raiseBestEffort } = collectRaised()
    const claimed: string[] = []
    const base: FinishedParticipationsDeps = {
      claim: vi.fn(async (_user: string, id: string) => {
        claimed.push(id)
        return true
      }),
      listAwaiting: vi.fn(async () => [participation()]),
      listUsers: vi.fn(async () => ['bob']),
      now: () => now,
      raiseBestEffort,
      readHost: vi.fn(async () =>
        hostView([standing(`${WEB}/u/bob`, 12), standing('https://x.example/u/y', 20)]),
      ),
      updateEnd: vi.fn(async () => null),
      webHost: WEB,
      ...overrides,
    }
    return { ...base, claimed, raised }
  }

  test('asks for participations that ended in the result sweep’s window', async () => {
    const d = deps()
    await notifyFinishedParticipations(d)
    expect(d.listAwaiting).toHaveBeenCalledWith('bob', {
      endedAfter: new Date(now.getTime() - MAX_ANNOUNCE_AGE_MS),
      endedBefore: new Date(now.getTime() - RESULT_GRACE_MS),
    })
  })

  test('tells the member where they placed, by the host’s standings', async () => {
    const d = deps()
    await notifyFinishedParticipations(d)
    expect(d.claimed).toEqual(['p1'])
    expect(d.raised).toEqual([
      [
        'bob',
        {
          body: 'You placed 2nd of 2 with 12 km.',
          data: { challenge_url: remoteUrl, member_count: 2, rank: 2, total: 12, unit: 'km' },
          dedupe_key: `challenge_finished:${remoteUrl}`,
          link: '/challenges/joined/p1',
          title: 'August run has ended',
          type: 'challenge_finished',
        },
      ],
    ])
  })

  test('only claims a challenge hosted here: the host side tells local members', async () => {
    const d = deps({
      listAwaiting: vi.fn(async () => [participation({ challenge_url: `${WEB}/u/alice/aug` })]),
    })
    await notifyFinishedParticipations(d)
    expect(d.claimed).toEqual(['p1'])
    expect(d.readHost).not.toHaveBeenCalled()
    expect(d.raised).toEqual([])
  })

  test('waits for a host that cannot be read, then tells the member without a placing', async () => {
    const early = deps({ readHost: vi.fn(async () => null) })
    await notifyFinishedParticipations(early)
    expect(early.claimed).toEqual([])
    expect(early.raised).toEqual([])

    const late = deps({
      listAwaiting: vi.fn(async () => [
        participation({ end_ts: new Date(now.getTime() - STALE_ACCEPT_AFTER_MS) }),
      ]),
      readHost: vi.fn(async () => null),
    })
    await notifyFinishedParticipations(late)
    expect(late.claimed).toEqual(['p1'])
    expect(late.raised[0]![1]).toMatchObject({
      body: 'The final standings are on the challenge page.',
      title: 'Stored name has ended',
    })
  })

  test('waits while a member of the host’s standings is stale', async () => {
    const d = deps({ readHost: vi.fn(async () => hostView([standing(`${WEB}/u/bob`, 12, 'active', true)])) })
    await notifyFinishedParticipations(d)
    expect(d.claimed).toEqual([])
    expect(d.raised).toEqual([])
  })

  test('follows a host that moved the end, without claiming', async () => {
    const later = new Date('2026-09-10T00:00:00Z')
    const d = deps({ readHost: vi.fn(async () => hostView([], later)) })
    await notifyFinishedParticipations(d)
    expect(d.updateEnd).toHaveBeenCalledWith('bob', 'p1', later)
    expect(d.claimed).toEqual([])
    expect(d.raised).toEqual([])
  })

  test('raises nothing when another sweep claimed it first', async () => {
    const d = deps({ claim: vi.fn(async () => false) })
    await notifyFinishedParticipations(d)
    expect(d.raised).toEqual([])
  })

  test('reads at most MAX_ANNOUNCEMENTS_PER_SWEEP hosts per sweep', async () => {
    const many = Array.from({ length: MAX_ANNOUNCEMENTS_PER_SWEEP + 5 }, (_, i) =>
      participation({ id: `p${i}` }),
    )
    const d = deps({ listAwaiting: vi.fn(async () => many), listUsers: vi.fn(async () => ['bob', 'carol']) })
    await notifyFinishedParticipations(d)
    expect(d.readHost).toHaveBeenCalledTimes(MAX_ANNOUNCEMENTS_PER_SWEEP)
    expect(d.listAwaiting).toHaveBeenCalledTimes(1)
  })

  test('audits a user whose participations cannot be listed and goes on to the next', async () => {
    vi.mocked(auditError).mockClear()
    const d = deps({
      listAwaiting: vi.fn(async (user: string) => {
        if (user === 'bad') throw new Error('db gone')
        return [participation()]
      }),
      listUsers: vi.fn(async () => ['bad', 'bob']),
    })
    await notifyFinishedParticipations(d)
    expect(auditError).toHaveBeenCalledWith(
      'bad',
      'data',
      'Challenge finish sweep could not list participations',
      {
        error: 'Error: db gone',
      },
    )
    expect(d.raised.map(([user]) => user)).toEqual(['bob'])
  })

  test('audits a participation that fails and goes on to the next', async () => {
    vi.mocked(auditError).mockClear()
    const d = deps({
      listAwaiting: vi.fn(async () => [participation({ id: 'broken' }), participation({ id: 'fine' })]),
      readHost: vi.fn(async (p: ChallengeParticipationRecord) => {
        if (p.id === 'broken') throw new Error('boom')
        return hostView([standing(`${WEB}/u/bob`, 12)])
      }),
    })
    await notifyFinishedParticipations(d)
    expect(auditError).toHaveBeenCalledWith('bob', 'data', 'Challenge finish notice failed', {
      error: 'Error: boom',
      participation_id: 'broken',
    })
    expect(d.claimed).toEqual(['fine'])
  })
})
