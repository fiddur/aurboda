/**
 * Integration test for challenge standings aggregation: a local member computed
 * in-process plus a remote member fetched (mocked) from a data endpoint, with
 * TTL caching. Runs against a real PostgreSQL via testcontainers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'

import type * as FederationModule from './challenge-federation.ts'

import { _setDbForUser, createChallenge, insertTimeSeries, upsertChallengeMember } from '../db/index.ts'
import { createRolePool } from '../db/pool.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { fetchMemberData } from './challenge-federation.ts'
import { getChallengeStandings } from './challenge-standings.ts'

vi.mock('./challenge-federation.ts', async (importActual) => {
  const actual = await importActual<typeof FederationModule>()
  return { ...actual, fetchMemberData: vi.fn() }
})

const CONTAINER_TIMEOUT = 120_000

describe('getChallengeStandings integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    vi.mocked(fetchMemberData).mockReset()
  })

  test('aggregates a local member (in-process) and a remote member (fetched + cached)', async () => {
    const user = getTestUser()

    // Local member's data: 2 days of resting_heart_rate (queryable from any source).
    await insertTimeSeries(user, [
      { metric: 'resting_heart_rate', source: 'manual', time: new Date('2026-06-01T08:00:00Z'), value: 50 },
      { metric: 'resting_heart_rate', source: 'manual', time: new Date('2026-06-02T08:00:00Z'), value: 60 },
    ])

    const challenge = await createChallenge(user, {
      announce_winner: true,
      end_ts: new Date('2026-06-03T00:00:00Z'),
      is_public: true,
      name: 'RHR sum',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'resting_heart_rate',
        source_type: 'metric',
        unit: 'bpm',
      },
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })

    await upsertChallengeMember(user, challenge.id, {
      display_name: user,
      identity_base_url: `https://local/u/${user}`,
      kind: 'local',
      local_user: user,
    })
    await upsertChallengeMember(user, challenge.id, {
      data_endpoint_url: 'https://remote.example/challenge-data/u/tok',
      display_name: 'remote-bob',
      identity_base_url: 'https://remote.example/u/bob',
      kind: 'remote',
    })

    // The remote instance reports when *its* data last changed — not "now".
    const remoteReported = '2026-06-02T07:15:00.000Z'
    vi.mocked(fetchMemberData).mockResolvedValue({
      buckets: [
        { bucket_start: '2026-06-01T00:00:00.000Z', value: 100 },
        { bucket_start: '2026-06-02T00:00:00.000Z', value: 200 },
      ],
      display_name: 'remote-bob',
      last_updated: remoteReported,
      success: true,
      total: 300,
      unit: 'bpm',
    })

    const standings = await getChallengeStandings(user, challenge)

    // Sorted by total desc: remote (300) before local (110).
    expect(standings.map((s) => s.display_name)).toEqual(['remote-bob', user])
    expect(standings[0].total).toBe(300)
    expect(standings[1].total).toBe(110)
    // The local member joined first, so it keeps join_order 0 though it ranks second.
    expect(standings.map((s) => s.join_order)).toEqual([1, 0])
    // last_updated reflects when each member's own data last changed, not the
    // request time. Remote: the reported value. Local: the points were written
    // moments ago, so their `updated_at` — not the 2026 sample times — is it.
    expect(standings[0].last_updated).toBe(remoteReported)
    expect(Date.now() - new Date(standings[1].last_updated!).getTime()).toBeLessThan(60_000)
    // Minimal projection — only bucket_start + value per bucket.
    for (const s of standings) {
      for (const b of s.buckets) expect(Object.keys(b).sort()).toEqual(['bucket_start', 'value'])
    }
    expect(vi.mocked(fetchMemberData)).toHaveBeenCalledTimes(1)

    // Second call within TTL uses the cache — no second remote fetch, and the
    // member-reported timestamp survives the round-trip through the cache.
    const again = await getChallengeStandings(user, challenge)
    const cachedBob = again.find((s) => s.display_name === 'remote-bob')
    expect(cachedBob?.total).toBe(300)
    expect(cachedBob?.last_updated).toBe(remoteReported)
    expect(vi.mocked(fetchMemberData)).toHaveBeenCalledTimes(1)
  })

  test('a local member whose account is deleted is left out, one that cannot be read is stale', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'resting_heart_rate', source: 'manual', time: new Date('2026-06-01T08:00:00Z'), value: 50 },
    ])
    const challenge = await createChallenge(user, {
      announce_winner: true,
      end_ts: new Date('2026-06-03T00:00:00Z'),
      is_public: true,
      name: 'RHR sum',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'resting_heart_rate',
        source_type: 'metric',
        unit: 'bpm',
      },
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    const uri = new URL(inject('pgAdminUri')!)
    uri.pathname = '/aurboda_gone'
    _setDbForUser('gone', createRolePool({ connectionString: uri.toString(), max: 1 }))
    _setDbForUser('broken', {
      query: async () => {
        throw new Error('too many connections')
      },
    } as never)
    for (const local_user of ['gone', user, 'broken']) {
      await upsertChallengeMember(user, challenge.id, {
        display_name: local_user,
        identity_base_url: `https://local/u/${local_user}`,
        kind: 'local',
        local_user,
      })
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    const standings = await getChallengeStandings(user, challenge)

    expect(
      standings.map(({ display_name, join_order, stale, total }) => [display_name, join_order, stale, total]),
    ).toEqual([
      [user, 1, false, 50],
      ['broken', 2, true, 0],
    ])
    expect(logged).toHaveBeenCalledTimes(1)
    logged.mockRestore()
  })

  test('a remote member with no data reports last_updated=null (#843)', async () => {
    const user = getTestUser()
    const challenge = await createChallenge(user, {
      announce_winner: true,
      end_ts: new Date('2026-06-03T00:00:00Z'),
      is_public: true,
      name: 'Steps',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'steps',
        source_type: 'metric',
        unit: 'steps',
      },
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    await upsertChallengeMember(user, challenge.id, {
      data_endpoint_url: 'https://remote.example/challenge-data/u/tok',
      display_name: 'zero-bob',
      identity_base_url: 'https://remote.example/u/bob',
      kind: 'remote',
    })

    // A member on 0 has no contributing data point → null, not a stamped "now".
    vi.mocked(fetchMemberData).mockResolvedValue({
      buckets: [],
      display_name: 'zero-bob',
      last_updated: null,
      success: true,
      total: 0,
      unit: 'steps',
    })

    const standings = await getChallengeStandings(user, challenge)
    expect(standings[0].total).toBe(0)
    expect(standings[0].last_updated).toBeNull()
    expect(standings[0].stale).toBe(false)
  })

  test('caches a failed remote fetch for the TTL (no per-call re-fetch storm)', async () => {
    const user = getTestUser()
    const challenge = await createChallenge(user, {
      announce_winner: true,
      end_ts: new Date('2026-06-03T00:00:00Z'),
      is_public: true,
      name: 'Flaky',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'steps',
        source_type: 'metric',
        unit: 'steps',
      },
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    await upsertChallengeMember(user, challenge.id, {
      data_endpoint_url: 'https://remote.example/challenge-data/u/tok',
      display_name: 'hangs',
      identity_base_url: 'https://remote.example/u/hangs',
      kind: 'remote',
    })

    // Endpoint always fails — it must still be cached so the TTL bounds fan-out.
    vi.mocked(fetchMemberData).mockRejectedValue(new Error('timeout'))

    const first = await getChallengeStandings(user, challenge)
    expect(first[0].stale).toBe(true)
    expect(first[0].total).toBe(0)
    expect(vi.mocked(fetchMemberData)).toHaveBeenCalledTimes(1)

    // Within the TTL the failed member is NOT re-fetched (the bug this guards).
    await getChallengeStandings(user, challenge)
    expect(vi.mocked(fetchMemberData)).toHaveBeenCalledTimes(1)
  })

  test("buckets a local member's data in the challenge's timezone", async () => {
    const user = getTestUser()
    // 00:30 on 2 June in Stockholm (CEST), still 1 June in UTC.
    await insertTimeSeries(user, [
      { metric: 'resting_heart_rate', source: 'manual', time: new Date('2026-06-01T22:30:00Z'), value: 50 },
    ])
    const challenge = await createChallenge(user, {
      announce_winner: false,
      end_ts: new Date('2026-06-02T22:00:00Z'),
      is_public: true,
      name: 'RHR sum',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'resting_heart_rate',
        source_type: 'metric',
        unit: 'bpm',
      },
      start_ts: new Date('2026-05-31T22:00:00Z'),
      timezone: 'Europe/Stockholm',
    })
    await upsertChallengeMember(user, challenge.id, {
      display_name: user,
      identity_base_url: `https://local/u/${user}`,
      kind: 'local',
      local_user: user,
    })

    const [standing] = await getChallengeStandings(user, challenge)

    expect(standing.buckets).toEqual([{ bucket_start: '2026-06-01T22:00:00.000Z', value: 50 }])
  })
})
