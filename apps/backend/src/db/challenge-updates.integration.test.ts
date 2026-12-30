import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { ChallengeSpecFields } from './challenges.ts'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  type ChallengeUpdatesState,
  deleteChallengeUpdates,
  listEnabledChallengeUpdates,
  saveChallengeUpdates,
  setChallengeUpdatesEnabled,
} from './challenge-updates.ts'
import {
  createChallenge,
  createChallengeParticipation,
  deleteChallengeParticipation,
  listRunningChangeChallenges,
  listRunningChangeParticipations,
  upsertChallengeMember,
} from './challenges.ts'
import { query } from './connection.ts'

const CONTAINER_TIMEOUT = 120_000

const URL_A = 'https://host.example/u/host/a'
const now = new Date('2026-06-05T10:00:00.123Z')

const spec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'pct_change',
  bucket_size: 'auto',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'vo2_max',
  scorecard: null,
  source_type: 'metric',
  unit: '%',
}

const state: ChallengeUpdatesState = {
  best: { chest: 61.2 },
  changed_at: new Date('2026-06-05T09:00:00.456Z'),
  failed_at: new Date('2026-06-05T09:30:00.789Z'),
  failed_attempts: 2,
  last_posted_at: null,
  pending: { chest: 64 },
  spec_key: 'key',
  stamp: 'stamp',
}

describe('challenge updates integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is off until it is switched on, and switching on again keeps when that was', async () => {
    const user = getTestUser()
    expect(await listEnabledChallengeUpdates(user)).toEqual([])
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    await setChallengeUpdatesEnabled(user, URL_A, true, new Date('2026-06-06T10:00:00Z'))
    expect(await listEnabledChallengeUpdates(user)).toEqual([
      {
        best: {},
        challenge_url: URL_A,
        changed_at: null,
        enabled_at: now,
        failed_at: null,
        failed_attempts: 0,
        last_posted_at: null,
        pending: null,
        spec_key: null,
        stamp: null,
      },
    ])
  })

  test('switching off forgets all but the day of the last post', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    const [record] = await listEnabledChallengeUpdates(user)
    expect(await saveChallengeUpdates(user, record, { ...state, last_posted_at: now })).toBe(true)
    await setChallengeUpdatesEnabled(user, URL_A, false, now)
    expect(await listEnabledChallengeUpdates(user)).toEqual([])

    const later = new Date('2026-06-05T12:00:00Z')
    await setChallengeUpdatesEnabled(user, URL_A, true, later)
    expect(await listEnabledChallengeUpdates(user)).toMatchObject([
      { best: {}, enabled_at: later, last_posted_at: now, pending: null, spec_key: null, stamp: null },
    ])
  })

  test('switching off what was never on leaves it off', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, false, now)
    expect(await listEnabledChallengeUpdates(user)).toEqual([])
  })

  test('keeps what is saved', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    const [record] = await listEnabledChallengeUpdates(user)
    expect(await saveChallengeUpdates(user, record, state)).toBe(true)
    expect(await listEnabledChallengeUpdates(user)).toEqual([
      { ...state, challenge_url: URL_A, enabled_at: now },
    ])
  })

  test('of several that claim the same post one gets it', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    const [record] = await listEnabledChallengeUpdates(user)
    const claim = (ms: number) =>
      saveChallengeUpdates(user, record, { ...state, last_posted_at: new Date(now.getTime() + ms) })
    expect((await Promise.all([claim(1), claim(2), claim(3)])).filter(Boolean)).toHaveLength(1)
  })

  test('a save after it was switched off, or off and on, changes nothing', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    const [record] = await listEnabledChallengeUpdates(user)
    await setChallengeUpdatesEnabled(user, URL_A, false, now)
    expect(await saveChallengeUpdates(user, record, state)).toBe(false)
    await setChallengeUpdatesEnabled(user, URL_A, true, new Date(now.getTime() + 1))
    expect(await saveChallengeUpdates(user, record, state)).toBe(false)
    expect((await listEnabledChallengeUpdates(user))[0].best).toEqual({})
  })

  test('is deleted by address', async () => {
    const user = getTestUser()
    await setChallengeUpdatesEnabled(user, URL_A, true, now)
    await deleteChallengeUpdates(user, URL_A)
    expect(await listEnabledChallengeUpdates(user)).toEqual([])
  })

  describe('the challenges it is for', () => {
    const window = { endedAfter: new Date('2026-06-05T09:00:00Z'), startedBefore: now }
    const running = { end_ts: new Date('2026-06-08T00:00:00Z'), start_ts: new Date('2026-06-01T00:00:00Z') }

    const join = (user: string, slug: string, extra: Partial<typeof running> = {}, aggregation = 'change') =>
      createChallengeParticipation(user, {
        ...running,
        challenge_url: `https://host.example/u/host/${slug}`,
        host_identity: 'https://host.example/u/host',
        name: slug,
        spec: { ...spec, aggregation: aggregation as ChallengeSpecFields['aggregation'] },
        timezone: 'UTC',
        ...extra,
      })

    test('joined: running, scored by improvement and not left', async () => {
      const user = getTestUser()
      await join(user, 'points')
      await join(user, 'percent', {}, 'pct_change')
      await join(user, 'total', {}, 'sum')
      await join(user, 'ahead', { start_ts: new Date('2026-06-06T00:00:00Z') })
      await join(user, 'over', { end_ts: new Date('2026-06-05T08:59:00Z') })
      await join(user, 'just-over', { end_ts: new Date('2026-06-05T09:30:00Z') })
      const left = await join(user, 'withdrawn')
      await query(user, `UPDATE challenge_participations SET status = 'withdrawn' WHERE id = $1`, [left.id])
      const names = (await listRunningChangeParticipations(user, window)).map(({ name }) => name)
      expect(names.toSorted()).toEqual(['just-over', 'percent', 'points'])
    })

    test('hosted: only those the host takes part in', async () => {
      const user = getTestUser()
      const host = async (name: string, extra: Partial<typeof running> = {}, member = true) => {
        const challenge = await createChallenge(user, {
          ...running,
          announce_winner: false,
          is_public: false,
          name,
          spec,
          timezone: 'UTC',
          ...extra,
        })
        if (member) {
          await upsertChallengeMember(user, challenge.id, {
            display_name: user,
            identity_base_url: `https://host.example/u/${user}`,
            kind: 'local',
            local_user: user,
          })
        }
      }
      await host('mine')
      await host('not in it', {}, false)
      await host('over', { end_ts: new Date('2026-06-02T00:00:00Z') })
      expect((await listRunningChangeChallenges(user, window)).map(({ name }) => name)).toEqual(['mine'])
    })

    test('leaving one forgets its updates and no others', async () => {
      const user = getTestUser()
      const a = await join(user, 'a')
      const b = await join(user, 'b')
      for (const { challenge_url } of [a, b]) {
        await setChallengeUpdatesEnabled(user, challenge_url, true, now)
      }
      expect(await deleteChallengeParticipation(user, a.id)).toBe(true)
      expect((await listEnabledChallengeUpdates(user)).map((r) => r.challenge_url)).toEqual([b.challenge_url])
    })
  })
})
