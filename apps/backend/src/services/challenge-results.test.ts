import type { ChallengeStanding } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { ChallengePostInput, ChallengeRecord, FeedPostRecord } from '../db/index.ts'

import { auditError } from './audit-log.ts'
import {
  buildChallengeResultPost,
  challengeWinners,
  computeChallengeResult,
  MAX_ANNOUNCE_AGE_MS,
  MAX_ANNOUNCEMENTS_PER_SWEEP,
  publishFinishedChallengeResults,
  RESULT_GRACE_MS,
  resultPostVisibility,
  STALE_ACCEPT_AFTER_MS,
} from './challenge-results.ts'
import { buildChallengeObjectUrl } from './share-urls.ts'

vi.mock('./audit-log.ts', () => ({ auditError: vi.fn() }))

const standing = (
  name: string,
  total: number,
  status: ChallengeStanding['status'] = 'active',
  stale = false,
): ChallengeStanding => ({
  buckets: [],
  display_name: name,
  identity_base_url: `https://h.example/u/${name}`,
  last_updated: null,
  stale,
  status,
  total,
})

const challenge = (overrides: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  announce_winner: true,
  banner_updated_at: null,
  created_at: new Date('2026-08-01T00:00:00Z'),
  end_ts: new Date('2026-08-31T22:00:00Z'),
  id: 'c1',
  is_public: true,
  join_token: 'jt',
  name: 'August steps',
  result_published_at: null,
  slug: 'aug',
  spec: {
    activity_type_id: null,
    aggregation: 'sum',
    bucket_size: 'auto',
    filter_field: null,
    filter_value: null,
    measure: null,
    pattern: 'steps',
    scorecard: null,
    source_type: 'metric',
    unit: 'steps',
  },
  start_ts: new Date('2026-07-31T22:00:00Z'),
  timezone: 'Europe/Stockholm',
  updated_at: new Date('2026-08-01T00:00:00Z'),
  ...overrides,
})

describe('computeChallengeResult', () => {
  test('ranks active scorers, podium is ranks 1–3, winner is rank 1', () => {
    const result = computeChallengeResult(
      [standing('bob', 200), standing('alice', 300), standing('carol', 100), standing('dan', 50)],
      { aggregation: 'sum', unit: 'steps' },
    )
    expect(result?.podium.map((e) => [e.display_name, e.rank, e.total])).toEqual([
      ['alice', 1, 300],
      ['bob', 2, 200],
      ['carol', 3, 100],
    ])
    expect(result?.member_count).toBe(4)
    expect(result?.unit).toBe('steps')
    expect(challengeWinners(result!).map((e) => e.display_name)).toEqual(['alice'])
  })

  test('equal totals share a rank (competition ranking) and a tie for first means several winners', () => {
    const result = computeChallengeResult(
      [standing('a', 100), standing('b', 100), standing('c', 90), standing('d', 80)],
      { aggregation: 'sum', unit: 'km' },
    )
    expect(result?.podium.map((e) => [e.display_name, e.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ])
    expect(challengeWinners(result!).map((e) => e.display_name)).toEqual(['a', 'b'])
  })

  test('ignores withdrawn members and leaves zero-scorers off the podium (still counted as members)', () => {
    const result = computeChallengeResult(
      [standing('gone', 999, 'withdrawn'), standing('alice', 10), standing('zero', 0)],
      { aggregation: 'sum', unit: 'steps' },
    )
    expect(result?.podium.map((e) => e.display_name)).toEqual(['alice'])
    expect(result?.member_count).toBe(2)
  })

  test('is null when nobody scored', () => {
    expect(
      computeChallengeResult([standing('a', 0), standing('b', 0)], { aggregation: 'sum', unit: 'steps' }),
    ).toBeNull()
    expect(computeChallengeResult([], { aggregation: 'sum', unit: 'steps' })).toBeNull()
  })

  test('an improvement ranks by percent and names its scoring; one without a start value has no score', () => {
    const result = computeChallengeResult(
      [
        { ...standing('new', 0), baseline: null },
        { ...standing('odd', 12), baseline: null },
        { ...standing('up', 14.52), baseline: 62 },
        { ...standing('down', -3), baseline: 50 },
      ],
      { aggregation: 'pct_change', unit: '%' },
    )
    expect(result).toMatchObject({ aggregation: 'pct_change', member_count: 4, unit: '%' })
    expect(result?.podium.map((e) => [e.display_name, e.rank, e.total])).toEqual([['up', 1, 14.52]])
  })

  test('caps a mass tie so the post cannot bloat', () => {
    const many = Array.from({ length: 30 }, (_, i) => standing(`m${i}`, 5))
    expect(computeChallengeResult(many, { aggregation: 'sum', unit: 'steps' })?.podium).toHaveLength(10)
  })
})

describe('buildChallengeResultPost', () => {
  test('carries the canonical link + result, no message, visibility from the challenge', () => {
    const result = computeChallengeResult([standing('alice', 1)], { aggregation: 'sum', unit: 'steps' })!
    const post = buildChallengeResultPost(challenge(), result, 'https://aurboda.net', 'host')
    expect(post).toEqual({
      challenge: { name: 'August steps', result, url: 'https://aurboda.net/u/host/aug' },
      challenge_uri: buildChallengeObjectUrl('https://aurboda.net', 'host', 'aug'),
      message: null,
      visibility: 'public',
    })
  })

  test("an unlisted challenge's result stays off the public outbox (followers only)", () => {
    expect(resultPostVisibility(challenge({ is_public: false }))).toBe('followers')
  })
})

describe('publishFinishedChallengeResults', () => {
  const now = new Date('2026-09-01T12:00:00Z')
  const post = { id: 'p1' } as FeedPostRecord

  const deps = (overrides: Partial<Parameters<typeof publishFinishedChallengeResults>[0]> = {}) => {
    const created: { user: string; input: ChallengePostInput }[] = []
    const delivered: string[] = []
    const claimed: string[] = []
    const base = {
      claim: vi.fn(async (_user: string, id: string) => {
        claimed.push(id)
        return true
      }),
      createPost: vi.fn(async (user: string, input: ChallengePostInput) => {
        created.push({ input, user })
        return post
      }),
      deliver: vi.fn((_user: string, p: FeedPostRecord) => {
        delivered.push(p.id)
      }),
      listAwaiting: vi.fn(async () => [challenge()]),
      listUsers: vi.fn(async () => ['host']),
      now: () => now,
      standings: vi.fn(async () => [standing('alice', 300), standing('bob', 200)]),
      webHost: 'https://aurboda.net',
      ...overrides,
    }
    return { ...base, claimed, created, delivered }
  }

  test('asks for challenges that ended at least the grace period ago but not longer than the max age', async () => {
    const d = deps()
    await publishFinishedChallengeResults(d)
    expect(d.listAwaiting).toHaveBeenCalledWith('host', {
      endedAfter: new Date(now.getTime() - MAX_ANNOUNCE_AGE_MS),
      endedBefore: new Date(now.getTime() - RESULT_GRACE_MS),
    })
  })

  test('announces at most MAX_ANNOUNCEMENTS_PER_SWEEP posts per run, across users', async () => {
    const many = Array.from({ length: MAX_ANNOUNCEMENTS_PER_SWEEP }, (_, i) => challenge({ id: `c${i}` }))
    const d = deps({
      listAwaiting: vi.fn(async () => many),
      listUsers: vi.fn(async () => ['a', 'b']),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(MAX_ANNOUNCEMENTS_PER_SWEEP)
    expect(d.created).toHaveLength(MAX_ANNOUNCEMENTS_PER_SWEEP)
    // The second user's challenges were never even listed — they wait for the next tick.
    expect(d.listUsers).toHaveBeenCalledTimes(1)
    expect(d.listAwaiting).toHaveBeenCalledTimes(1)
    expect(d.claimed).toHaveLength(MAX_ANNOUNCEMENTS_PER_SWEEP)
  })

  test('claims, posts the result to the host feed and hands it to delivery', async () => {
    const d = deps()
    expect(await publishFinishedChallengeResults(d)).toBe(1)
    expect(d.claimed).toEqual(['c1'])
    expect(d.created).toHaveLength(1)
    expect(d.created[0].user).toBe('host')
    expect(d.created[0].input.challenge.result?.podium[0].display_name).toBe('alice')
    expect(d.delivered).toEqual(['p1'])
  })

  test('enters the result post into the thread, and a thread failure does not undo the post', async () => {
    const admitted: string[] = []
    const d = deps({
      admitToThread: vi.fn(async (_user: string, p: FeedPostRecord) => {
        admitted.push(p.id)
      }),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(1)
    expect(admitted).toEqual(['p1'])

    const failing = deps({ admitToThread: vi.fn(async () => Promise.reject(new Error('db down'))) })
    expect(await publishFinishedChallengeResults(failing)).toBe(1)
    expect(failing.delivered).toEqual(['p1'])
  })

  test('does not post when another sweep already claimed the challenge', async () => {
    const d = deps({ claim: vi.fn(async () => false) })
    expect(await publishFinishedChallengeResults(d)).toBe(0)
    expect(d.created).toHaveLength(0)
  })

  test('claims but posts nothing when nobody scored', async () => {
    const d = deps({ standings: vi.fn(async () => [standing('alice', 0)]) })
    expect(await publishFinishedChallengeResults(d)).toBe(0)
    expect(d.claimed).toEqual(['c1'])
    expect(d.created).toHaveLength(0)
  })

  test('a stale member (failed remote fetch, last-known data) holds the announcement back, unclaimed', async () => {
    // Ended 7 h ago: past the grace period, well inside the stale-acceptance window.
    const recent = challenge({ end_ts: new Date(now.getTime() - 7 * 60 * 60 * 1000) })
    const d = deps({
      listAwaiting: vi.fn(async () => [recent]),
      standings: vi.fn(async () => [standing('alice', 300), standing('bob', 0, 'active', true)]),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(0)
    expect(d.claimed).toEqual([])
    expect(d.created).toHaveLength(0)
  })

  test('a withdrawn stale member does not hold the announcement back', async () => {
    const recent = challenge({ end_ts: new Date(now.getTime() - 7 * 60 * 60 * 1000) })
    const d = deps({
      listAwaiting: vi.fn(async () => [recent]),
      standings: vi.fn(async () => [standing('alice', 300), standing('gone', 0, 'withdrawn', true)]),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(1)
  })

  test('after STALE_ACCEPT_AFTER_MS a stale member is accepted with last-known data', async () => {
    const old = challenge({ end_ts: new Date(now.getTime() - STALE_ACCEPT_AFTER_MS) })
    const d = deps({
      listAwaiting: vi.fn(async () => [old]),
      standings: vi.fn(async () => [standing('alice', 300), standing('bob', 100, 'active', true)]),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(1)
    expect(d.created[0].input.challenge.result?.podium.map((e) => e.display_name)).toEqual(['alice', 'bob'])
  })

  test('a failed standings fetch leaves the challenge unclaimed for the next sweep and continues', async () => {
    const d = deps({
      listAwaiting: vi.fn(async () => [challenge({ id: 'broken' }), challenge({ id: 'fine' })]),
      standings: vi.fn(async (_user: string, c: ChallengeRecord) => {
        if (c.id === 'broken') throw new Error('remote down')
        return [standing('alice', 1)]
      }),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(1)
    expect(d.claimed).toEqual(['fine'])
  })

  test('one user failing to list does not stop the others', async () => {
    const d = deps({
      listAwaiting: vi.fn(async (user: string) => {
        if (user === 'bad') throw new Error('db gone')
        return [challenge()]
      }),
      listUsers: vi.fn(async () => ['bad', 'host']),
    })
    expect(await publishFinishedChallengeResults(d)).toBe(1)
    expect(d.created[0].user).toBe('host')
  })

  describe('finish notices', () => {
    const finishDeps = (overrides: Partial<Parameters<typeof publishFinishedChallengeResults>[0]> = {}) => {
      const finishClaimed: string[] = []
      const notified: { challenge: string; standings: ChallengeStanding[] }[] = []
      const d = deps({
        claimFinish: vi.fn(async (_user: string, id: string) => {
          finishClaimed.push(id)
          return true
        }),
        listAwaitingFinish: vi.fn(async () => [challenge()]),
        notifyFinished: vi.fn(async (_user: string, c: ChallengeRecord, s: ChallengeStanding[]) => {
          notified.push({ challenge: c.id, standings: s })
        }),
        ...overrides,
      })
      return { ...d, finishClaimed, notified }
    }

    test('a challenge without announce_winner is only in the finish list: notified, no post', async () => {
      const quiet = challenge({ announce_winner: false, id: 'quiet' })
      const d = finishDeps({
        listAwaiting: vi.fn(async () => []),
        listAwaitingFinish: vi.fn(async () => [quiet]),
      })
      expect(await publishFinishedChallengeResults(d)).toBe(0)
      expect(d.finishClaimed).toEqual(['quiet'])
      expect(d.notified.map((n) => n.challenge)).toEqual(['quiet'])
      expect(d.claimed).toEqual([])
      expect(d.created).toHaveLength(0)
    })

    test('a challenge in both lists fetches standings once, notifies and posts', async () => {
      const d = finishDeps()
      expect(await publishFinishedChallengeResults(d)).toBe(1)
      expect(d.standings).toHaveBeenCalledTimes(1)
      expect(d.notified).toEqual([
        { challenge: 'c1', standings: [standing('alice', 300), standing('bob', 200)] },
      ])
      expect(d.claimed).toEqual(['c1'])
    })

    test('works through both lists oldest end first', async () => {
      const older = challenge({ end_ts: new Date('2026-08-30T22:00:00Z'), id: 'older' })
      const d = finishDeps({ listAwaitingFinish: vi.fn(async () => [challenge(), older]) })
      await publishFinishedChallengeResults(d)
      expect(d.finishClaimed).toEqual(['older', 'c1'])
    })

    test('a stale member defers both the notice and the post', async () => {
      const recent = challenge({ end_ts: new Date(now.getTime() - 7 * 60 * 60 * 1000) })
      const d = finishDeps({
        listAwaiting: vi.fn(async () => [recent]),
        listAwaitingFinish: vi.fn(async () => [recent]),
        standings: vi.fn(async () => [standing('alice', 300), standing('bob', 0, 'active', true)]),
      })
      expect(await publishFinishedChallengeResults(d)).toBe(0)
      expect(d.finishClaimed).toEqual([])
      expect(d.notified).toEqual([])
      expect(d.claimed).toEqual([])
    })

    test('a lost finish claim does not notify', async () => {
      const d = finishDeps({ claimFinish: vi.fn(async () => false) })
      expect(await publishFinishedChallengeResults(d)).toBe(1)
      expect(d.notified).toEqual([])
    })

    test('a failing notice is audited and the post still happens', async () => {
      vi.mocked(auditError).mockClear()
      const d = finishDeps({ notifyFinished: vi.fn(async () => Promise.reject(new Error('push down'))) })
      expect(await publishFinishedChallengeResults(d)).toBe(1)
      expect(d.created).toHaveLength(1)
      expect(auditError).toHaveBeenCalledWith('host', 'data', 'Challenge finish notices failed', {
        challenge_id: 'c1',
        error: 'Error: push down',
      })
    })
  })
})
