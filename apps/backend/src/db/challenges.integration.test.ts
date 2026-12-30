import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { ChallengeSpecFields } from './challenges.ts'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { upsertChallengeBanner } from './challenge-banner.ts'
import { getParticipationByObjectUri, updateParticipationThreadState } from './challenge-thread-copy.ts'
import {
  createChallenge,
  createChallengeParticipation,
  deleteChallenge,
  deleteChallengeParticipation,
  getChallengeById,
  getChallengeBySlug,
  getChallengeMemberByIdentity,
  getLeftChallengeToken,
  getParticipationById,
  getParticipationByToken,
  getParticipationByUrl,
  listChallengeMembers,
  listChallengeParticipations,
  listChallenges,
  listChallengesAwaitingFinishNotice,
  listChallengesAwaitingResult,
  listLeftChallengeUrls,
  listParticipationsAwaitingFinishNotice,
  listPublicChallenges,
  markChallengeFinishNotified,
  markChallengeMemberActorVerified,
  markChallengeResultPublished,
  markParticipationFinishNotified,
  removeChallengeMember,
  updateChallenge,
  updateChallengeMemberCache,
  updateChallengeParticipationSnapshot,
  upsertChallengeMember,
} from './challenges.ts'
import { query } from './connection.ts'
import { createSharedDashboard } from './shared-dashboards.ts'

const CONTAINER_TIMEOUT = 120_000

const spec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'sum',
  bucket_size: '1d',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'steps',
  scorecard: null,
  source_type: 'metric',
  unit: 'steps',
}

const sampleInput = (name: string, isPublic = false, announceWinner = true) => ({
  announce_winner: announceWinner,
  end_ts: new Date('2026-06-08T00:00:00Z'),
  is_public: isPublic,
  name,
  spec,
  start_ts: new Date('2026-06-01T00:00:00Z'),
  timezone: 'Europe/Stockholm',
})

describe('Challenges integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('creates with a slug + join_token and round-trips by slug', async () => {
    const user = getTestUser()
    const created = await createChallenge(user, sampleInput('Step war'))

    expect(created.slug).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(created.join_token).toBeTruthy()
    expect(created.spec).toEqual(spec)
    expect(created.start_ts.toISOString()).toBe('2026-06-01T00:00:00.000Z')
    expect(created.announce_winner).toBe(true)
    expect(created.result_published_at).toBeNull()

    const bySlug = await getChallengeBySlug(user, created.slug)
    expect(bySlug?.id).toBe(created.id)
    expect(await getChallengeBySlug(user, 'nope')).toBeNull()
  })

  test('reports banner_updated_at once a banner is set', async () => {
    const user = getTestUser()
    const created = await createChallenge(user, sampleInput('Bannered'))
    expect(created.banner_updated_at).toBeNull()
    expect((await getChallengeBySlug(user, created.slug))?.banner_updated_at).toBeNull()

    await upsertChallengeBanner(user, created.id, 'image/webp', Buffer.from([1, 2, 3]))
    expect((await getChallengeBySlug(user, created.slug))?.banner_updated_at).toBeInstanceOf(Date)
    expect((await listChallenges(user))[0].banner_updated_at).toBeInstanceOf(Date)
    expect((await updateChallenge(user, created.id, { name: 'Renamed' }))?.banner_updated_at).toBeInstanceOf(
      Date,
    )
  })

  test('slug does not collide with a shared dashboard slug', async () => {
    const user = getTestUser()
    const dash = await createSharedDashboard(user, {
      config: { sections: [], version: 1 },
      is_private: false,
      is_public: false,
      name: 'D',
    })
    // Create several challenges; none should ever reuse the dashboard's slug.
    const slugs = new Set<string>([dash.slug])
    for (let i = 0; i < 5; i++) {
      const c = await createChallenge(user, sampleInput(`C${i}`))
      expect(slugs.has(c.slug)).toBe(false)
      slugs.add(c.slug)
    }
  })

  test('lists all and public-only', async () => {
    const user = getTestUser()
    await createChallenge(user, sampleInput('pub', true))
    await createChallenge(user, sampleInput('priv', false))
    expect((await listChallenges(user)).length).toBe(2)
    const pub = await listPublicChallenges(user)
    expect(pub.map((c) => c.name)).toEqual(['pub'])
  })

  test('updates spec + visibility, deletes', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('x'))
    const updated = await updateChallenge(user, c.id, {
      is_public: true,
      spec: {
        ...spec,
        aggregation: 'count',
        unit: 'sessions',
        pattern: 'exercise',
        source_type: 'activity_type',
      },
    })
    expect(updated?.slug).toBe(c.slug)
    expect(updated?.is_public).toBe(true)
    expect(updated?.spec.aggregation).toBe('count')
    expect(updated?.spec.source_type).toBe('activity_type')

    expect(await deleteChallenge(user, c.id)).toBe(true)
    expect(await getChallengeBySlug(user, c.slug)).toBeNull()
  })

  test('upserts members (idempotent by identity), caches data, removes', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('m'))

    const m1 = await upsertChallengeMember(user, c.id, {
      display_name: 'alice',
      identity_base_url: 'https://aurboda.net/u/alice',
      kind: 'local',
      local_user: 'alice',
    })
    // Re-join with a new display name updates the same row.
    const m1b = await upsertChallengeMember(user, c.id, {
      display_name: 'Alice A.',
      identity_base_url: 'https://aurboda.net/u/alice',
      kind: 'local',
      local_user: 'alice',
    })
    expect(m1b.id).toBe(m1.id)

    await upsertChallengeMember(user, c.id, {
      data_endpoint_url: 'https://foo.bar/challenge-data/tok',
      display_name: 'bob',
      identity_base_url: 'https://foo.bar/u/bob',
      kind: 'remote',
    })

    let members = await listChallengeMembers(user, c.id)
    expect(members.length).toBe(2)
    expect(members.find((m) => m.identity_base_url.includes('alice'))?.display_name).toBe('Alice A.')

    const reportedUpdate = new Date('2026-06-02T09:30:00.000Z')
    await updateChallengeMemberCache(user, m1.id, {
      baseline: 62,
      breakdown: [{ baseline: 60, current: 72, id: 'chest' }],
      buckets: [{ bucket_start: '2026-06-01T00:00:00.000Z', value: 1000 }],
      current: 71.5,
      dataLastUpdated: reportedUpdate,
      error: null,
      stamp: 'stamp-1',
      total: 1000,
    })
    members = await listChallengeMembers(user, c.id)
    const cached = members.find((m) => m.id === m1.id)
    expect(cached?.cached_total).toBe(1000)
    expect(cached).toMatchObject({
      cache_stamp: 'stamp-1',
      cached_baseline: 62,
      cached_breakdown: [{ baseline: 60, current: 72, id: 'chest' }],
      cached_current: 71.5,
    })
    expect(cached?.cached_buckets).toEqual([{ bucket_start: '2026-06-01T00:00:00.000Z', value: 1000 }])
    expect(cached?.last_fetched_at).not.toBeNull()
    // data_last_updated is the member-reported data time, independent of the fetch time.
    expect(cached?.data_last_updated?.toISOString()).toBe(reportedUpdate.toISOString())

    expect(await removeChallengeMember(user, c.id, m1.id)).toBe(true)
    expect((await listChallengeMembers(user, c.id)).length).toBe(1)
  })

  test('stores a member actor, and a re-registration without one clears it', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('actor'))
    const member = await upsertChallengeMember(user, c.id, {
      actor: 'https://foo.bar/users/bob',
      data_endpoint_url: 'https://foo.bar/api/public/bob/challenge-entries/tok',
      display_name: 'bob',
      identity_base_url: 'https://foo.bar/u/bob',
      kind: 'remote',
    })
    expect(member.actor).toBe('https://foo.bar/users/bob')
    expect((await getChallengeMemberByIdentity(user, c.id, 'https://foo.bar/u/bob'))?.actor).toBe(
      'https://foo.bar/users/bob',
    )

    const again = await upsertChallengeMember(user, c.id, {
      data_endpoint_url: 'https://foo.bar/api/public/bob/challenge-entries/tok2',
      display_name: 'bob',
      identity_base_url: 'https://foo.bar/u/bob',
      kind: 'remote',
    })
    expect(again.id).toBe(member.id)
    expect(again.actor).toBeNull()
    expect((await listChallengeMembers(user, c.id))[0].actor).toBeNull()
  })

  test('a verified actor is stamped, kept on the same actor, cleared on another', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('verified'))
    const remote = {
      data_endpoint_url: 'https://foo.bar/api/public/bob/challenge-entries/tok',
      display_name: 'bob',
      identity_base_url: 'https://foo.bar/u/bob',
      kind: 'remote' as const,
    }
    const member = await upsertChallengeMember(user, c.id, remote)
    expect(member.actor_verified_at).toBeNull()

    const verified = await markChallengeMemberActorVerified(user, member.id, 'https://foo.bar/users/bob')
    expect(verified?.actor).toBe('https://foo.bar/users/bob')
    expect(verified?.actor_verified_at).toBeInstanceOf(Date)
    const replaced = await markChallengeMemberActorVerified(user, member.id, 'https://foo.bar/users/x')
    expect(replaced?.actor).toBe('https://foo.bar/users/x')
    const kept = await markChallengeMemberActorVerified(user, member.id, 'https://foo.bar/users/bob')

    const same = await upsertChallengeMember(user, c.id, { ...remote, actor: 'https://foo.bar/users/bob' })
    expect(same.actor_verified_at).toEqual(kept?.actor_verified_at)
    const other = await upsertChallengeMember(user, c.id, { ...remote, actor: 'https://foo.bar/users/eve' })
    expect(other.actor).toBe('https://foo.bar/users/eve')
    expect(other.actor_verified_at).toBeNull()
    expect(
      await markChallengeMemberActorVerified(user, '00000000-0000-4000-8000-000000000000', 'x'),
    ).toBeNull()
  })

  test("a participation remembers its host's thread and finds itself by object id while active", async () => {
    const user = getTestUser()
    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://host.example/u/freja/nov',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://host.example/u/freja',
      name: 'Nov',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect(p).toMatchObject({
      challenge_object_uri: null,
      host_actor_uri: null,
      thread_attendees: [],
      thread_audiences: [],
      thread_synced_at: null,
      thread_url: null,
    })
    const objectUri = 'https://host.example/users/freja/challenges/nov'
    const synced = new Date('2026-06-02T00:00:00Z')
    const updated = await updateParticipationThreadState(user, p.id, {
      challenge_object_uri: objectUri,
      host_actor_uri: 'https://host.example/users/freja',
      thread_attendees: ['https://a.example/users/a'],
      thread_audiences: ['participants'],
      thread_synced_at: synced,
      thread_url: `${objectUri}/thread`,
    })
    expect(updated).toMatchObject({
      challenge_object_uri: objectUri,
      thread_attendees: ['https://a.example/users/a'],
      thread_audiences: ['participants'],
      thread_synced_at: synced,
      thread_url: `${objectUri}/thread`,
    })
    expect((await getParticipationByObjectUri(user, objectUri))?.id).toBe(p.id)
    expect(
      (await updateParticipationThreadState(user, p.id, { thread_synced_at: null }))?.thread_synced_at,
    ).toBeNull()
    expect((await updateParticipationThreadState(user, p.id, {}))?.thread_url).toBe(`${objectUri}/thread`)

    await query(user, `UPDATE challenge_participations SET status = 'withdrawn' WHERE id = $1`, [p.id])
    expect(await getParticipationByObjectUri(user, objectUri)).toBeNull()
  })

  test('cascade deletes members with the challenge', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('casc'))
    await upsertChallengeMember(user, c.id, {
      display_name: 'a',
      identity_base_url: 'https://x/u/a',
      kind: 'local',
      local_user: 'a',
    })
    await deleteChallenge(user, c.id)
    expect((await listChallengeMembers(user, c.id)).length).toBe(0)
  })

  test('gets a challenge by id and reports missing ones', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('byid'))
    expect((await getChallengeById(user, c.id))?.slug).toBe(c.slug)
    expect(await getChallengeById(user, '00000000-0000-0000-0000-000000000000')).toBeNull()
  })

  test('finds a member by identity (for the register-back hijack guard)', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('byidentity'))
    await upsertChallengeMember(user, c.id, {
      display_name: 'alice',
      identity_base_url: 'https://aurboda.net/u/alice',
      kind: 'local',
      local_user: 'alice',
    })
    const found = await getChallengeMemberByIdentity(user, c.id, 'https://aurboda.net/u/alice')
    expect(found?.kind).toBe('local')
    expect(await getChallengeMemberByIdentity(user, c.id, 'https://other/u/x')).toBeNull()
  })

  test('a guarded update only writes while no active remote member has joined', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('remote'))
    const other = await createChallenge(user, sampleInput('other'))
    const guarded = { unlessRemoteMember: true }
    await upsertChallengeMember(user, c.id, {
      display_name: 'host',
      identity_base_url: 'https://aurboda.net/u/host',
      kind: 'local',
      local_user: 'host',
    })
    expect((await updateChallenge(user, c.id, { timezone: 'UTC' }, guarded))?.timezone).toBe('UTC')

    const remote = await upsertChallengeMember(user, c.id, {
      data_endpoint_url: 'https://foo.bar/challenge-data/tok',
      display_name: 'bob',
      identity_base_url: 'https://foo.bar/u/bob',
      kind: 'remote',
    })
    const moved = new Date('2026-06-02T00:00:00Z')
    expect(await updateChallenge(user, c.id, { start_ts: moved }, guarded)).toBeNull()
    expect((await getChallengeById(user, c.id))?.start_ts).toEqual(c.start_ts)
    expect((await updateChallenge(user, c.id, { name: 'Renamed' }))?.name).toBe('Renamed')
    expect((await updateChallenge(user, other.id, { start_ts: moved }, guarded))?.start_ts).toEqual(moved)

    await query(user, `UPDATE challenge_members SET status = 'withdrawn' WHERE id = $1`, [remote.id])
    expect((await updateChallenge(user, c.id, { start_ts: moved }, guarded))?.start_ts).toEqual(moved)
  })

  test('looks up + deletes a participation by url (join idempotency support)', async () => {
    const user = getTestUser()
    const url = 'https://aurboda.net/u/alice/byurl1'
    const p = await createChallengeParticipation(user, {
      challenge_url: url,
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://aurboda.net/u/alice',
      name: 'C',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect((await getParticipationByUrl(user, url))?.id).toBe(p.id)
    expect(await getParticipationByUrl(user, 'https://aurboda.net/u/alice/nope')).toBeNull()

    expect(await deleteChallengeParticipation(user, p.id)).toBe(true)
    expect(await getParticipationByUrl(user, url)).toBeNull()
    expect(await deleteChallengeParticipation(user, p.id)).toBe(false)
  })

  test('stores a participation under its canonical challenge url', async () => {
    const user = getTestUser()
    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://Aurboda.NET/u/alice/canon/?embed=1#top',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://aurboda.net/u/alice',
      name: 'C',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect(p.challenge_url).toBe('https://aurboda.net/u/alice/canon')
    expect((await getParticipationByUrl(user, 'https://aurboda.net/u/alice/canon'))?.id).toBe(p.id)
  })

  test('leaving tombstones the challenge url; rejoining clears it, leaving again re-records it', async () => {
    const user = getTestUser()
    const url = 'https://aurboda.net/u/alice/left-and-back'
    const join = async () =>
      createChallengeParticipation(user, {
        challenge_url: url,
        end_ts: new Date('2026-06-08T00:00:00Z'),
        host_identity: 'https://aurboda.net/u/alice',
        name: 'C',
        spec,
        start_ts: new Date('2026-06-01T00:00:00Z'),
        timezone: 'UTC',
      })

    const first = await join()
    expect(await listLeftChallengeUrls(user)).toEqual([])

    expect(await deleteChallengeParticipation(user, first.id)).toBe(true)
    expect(await listLeftChallengeUrls(user)).toEqual([url])

    const second = await join()
    expect(await listLeftChallengeUrls(user)).toEqual([])

    expect(await deleteChallengeParticipation(user, second.id)).toBe(true)
    expect(await listLeftChallengeUrls(user)).toEqual([url])
  })

  test("the tombstone keeps the left participation's data token until a rejoin clears it", async () => {
    const user = getTestUser()
    const url = 'https://peer.example/u/alice/left-token'
    const join = async () =>
      createChallengeParticipation(user, {
        challenge_url: url,
        end_ts: new Date('2026-06-08T00:00:00Z'),
        host_identity: 'https://peer.example/u/alice',
        name: 'C',
        protocol: 'quantpub',
        spec,
        start_ts: new Date('2026-06-01T00:00:00Z'),
        timezone: 'UTC',
      })

    expect(await getLeftChallengeToken(user, url)).toBeNull()
    const first = await join()
    expect(await deleteChallengeParticipation(user, first.id)).toBe(true)
    expect(await getLeftChallengeToken(user, url)).toBe(first.data_token)

    const second = await join()
    expect(await getLeftChallengeToken(user, url)).toBeNull()
    expect(await deleteChallengeParticipation(user, second.id)).toBe(true)
    expect(await getLeftChallengeToken(user, url)).toBe(second.data_token)
  })

  test('a participation keeps the protocol it was joined over; none given is null', async () => {
    const user = getTestUser()
    const input = {
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://peer.example/u/alice',
      name: 'C',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    }
    const quant = await createChallengeParticipation(user, {
      ...input,
      challenge_url: 'https://peer.example/u/alice/proto-q',
      protocol: 'quantpub',
    })
    const legacy = await createChallengeParticipation(user, {
      ...input,
      challenge_url: 'https://peer.example/u/alice/proto-a',
      protocol: 'aurboda',
    })
    const old = await createChallengeParticipation(user, {
      ...input,
      challenge_url: 'https://peer.example/u/alice/proto-none',
    })
    expect(quant.protocol).toBe('quantpub')
    expect((await getParticipationById(user, quant.id))?.protocol).toBe('quantpub')
    expect((await getParticipationById(user, legacy.id))?.protocol).toBe('aurboda')
    expect((await getParticipationById(user, old.id))?.protocol).toBeNull()
  })

  test('updateChallengeParticipationSnapshot patches only the given fields', async () => {
    const user = getTestUser()
    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://peer.example/u/alice/snapshot',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://peer.example/u/alice',
      name: 'Old name',
      protocol: 'aurboda',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect(p.host_checked_at).toBeNull()

    const nextSpec: ChallengeSpecFields = {
      ...spec,
      aggregation: 'max',
      filter_field: 'sets.exercise',
      filter_value: 'Push-ups',
      measure: 'max_reps',
      pattern: 'Strength',
      scorecard: null,
      source_type: 'activity_type',
      unit: 'reps',
    }
    const updated = await updateChallengeParticipationSnapshot(user, p.id, {
      end_ts: new Date('2026-06-15T00:00:00Z'),
      name: 'New name',
      spec: nextSpec,
      start_ts: new Date('2026-06-02T00:00:00Z'),
      timezone: 'Europe/Stockholm',
    })
    expect(updated).toMatchObject({
      data_token: p.data_token,
      end_ts: new Date('2026-06-15T00:00:00Z'),
      host_checked_at: null,
      name: 'New name',
      protocol: 'aurboda',
      spec: nextSpec,
      start_ts: new Date('2026-06-02T00:00:00Z'),
      timezone: 'Europe/Stockholm',
    })

    const checkedAt = new Date('2026-06-03T12:00:00Z')
    const checked = await updateChallengeParticipationSnapshot(user, p.id, { host_checked_at: checkedAt })
    expect(checked?.host_checked_at).toEqual(checkedAt)
    expect(checked?.name).toBe('New name')
    expect(await getParticipationById(user, p.id)).toEqual(checked)

    expect(await updateChallengeParticipationSnapshot(user, p.id, {})).toEqual(checked)
    expect(
      await updateChallengeParticipationSnapshot(user, '00000000-0000-0000-0000-000000000000', { name: 'x' }),
    ).toBeNull()
  })

  test('a rolled-back join (tombstone: false) leaves the challenge discoverable', async () => {
    const user = getTestUser()
    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://aurboda.net/u/alice/rejected-join',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://aurboda.net/u/alice',
      name: 'C',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect(await deleteChallengeParticipation(user, p.id, { tombstone: false })).toBe(true)
    expect(await listLeftChallengeUrls(user)).toEqual([])
    expect(await deleteChallengeParticipation(user, p.id, { tombstone: false })).toBe(false)
  })

  test('creates a participation with a data token and looks it up', async () => {
    const user = getTestUser()
    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://aurboda.net/u/alice/abc123',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://aurboda.net/u/alice',
      name: 'Step war',
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'Europe/Stockholm',
    })

    expect(p.data_token).toBeTruthy()
    expect((await listChallengeParticipations(user)).length).toBe(1)
    const byToken = await getParticipationByToken(user, p.data_token)
    expect(byToken?.id).toBe(p.id)
    expect(byToken?.spec).toEqual(spec)
    expect(await getParticipationByToken(user, 'missing')).toBeNull()
  })

  test('a measure spec (filter + max) round-trips on a challenge and a participation', async () => {
    const user = getTestUser()
    const pushUps: ChallengeSpecFields = {
      ...spec,
      aggregation: 'max',
      filter_field: 'sets.exercise',
      filter_value: 'Push-ups',
      measure: 'max_reps',
      pattern: 'strength',
      scorecard: null,
      source_type: 'activity_type',
      unit: 'reps',
    }
    const c = await createChallenge(user, { ...sampleInput('Most push-ups in a set'), spec: pushUps })
    expect(c.spec).toEqual(pushUps)
    expect((await getChallengeById(user, c.id))?.spec).toEqual(pushUps)

    const total: ChallengeSpecFields = { ...pushUps, aggregation: 'sum', measure: 'total_reps' }
    expect((await updateChallenge(user, c.id, { spec: total }))?.spec).toEqual(total)
    expect((await updateChallenge(user, c.id, { spec }))?.spec).toEqual(spec)

    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://aurboda.net/u/alice/pushups',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://aurboda.net/u/alice',
      name: 'Most push-ups in a set',
      spec: pushUps,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'Europe/Stockholm',
    })
    expect(p.spec).toEqual(pushUps)
    expect((await getParticipationByToken(user, p.data_token))?.spec).toEqual(pushUps)
  })

  test('a scorecard round-trips on a challenge and a participation, and is cleared by another spec', async () => {
    const user = getTestUser()
    const cardOf = (name: string): ChallengeSpecFields => ({
      ...spec,
      aggregation: 'change',
      pattern: 'scorecard',
      scorecard: {
        areas: [
          {
            id: 'heart',
            name: 'Heart',
            rows: [
              {
                better: 'higher',
                id: 'vo2',
                name: 'VO2 max',
                reference: { female: 30, male: 50 },
                source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
                window_months: 12,
              },
            ],
          },
        ],
        name,
      },
      source_type: 'scorecard',
      unit: 'points',
    })
    const c = await createChallenge(user, { ...sampleInput('Tests'), spec: cardOf('First') })
    expect((await getChallengeById(user, c.id))?.spec).toEqual(cardOf('First'))
    expect((await updateChallenge(user, c.id, { spec: cardOf('Second') }))?.spec).toEqual(cardOf('Second'))
    expect((await getChallengeById(user, c.id))?.spec).toEqual(cardOf('Second'))
    expect((await updateChallenge(user, c.id, { spec }))?.spec).toEqual(spec)

    const p = await createChallengeParticipation(user, {
      challenge_url: 'https://peer.example/u/alice/tests',
      end_ts: new Date('2026-06-08T00:00:00Z'),
      host_identity: 'https://peer.example/u/alice',
      name: 'Tests',
      spec: cardOf('First'),
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })
    expect((await getParticipationById(user, p.id))?.spec).toEqual(cardOf('First'))
    const renamed = await updateChallengeParticipationSnapshot(user, p.id, { spec: cardOf('Second') })
    expect(renamed?.spec).toEqual(cardOf('Second'))
    expect((await updateChallengeParticipationSnapshot(user, p.id, { spec }))?.spec).toEqual(spec)
    expect((await getParticipationById(user, p.id))?.spec).toEqual(spec)
  })

  test('a spec stored without the measure columns reads back with nulls', async () => {
    const user = getTestUser()
    const inserted = await query<{ id: string }>(
      user,
      `INSERT INTO challenges (slug, name, source_type, pattern, aggregation, unit, start_ts, end_ts, timezone, join_token)
       VALUES ('oldstyle', 'Old', 'metric', 'steps', 'sum', 'steps', NOW(), NOW() + INTERVAL '1 day', 'UTC', 'tok')
       RETURNING id`,
    )
    const c = await getChallengeById(user, inserted.rows[0].id)
    expect(c?.spec).toMatchObject({ filter_field: null, filter_value: null, measure: null })

    await query(
      user,
      `INSERT INTO challenge_participations (challenge_url, host_identity, name, source_type, pattern, aggregation, unit, start_ts, end_ts, timezone, data_token)
       VALUES ('https://x.test/u/a/old', 'https://x.test/u/a', 'Old', 'metric', 'steps', 'sum', 'steps', NOW(), NOW() + INTERVAL '1 day', 'UTC', 'oldtoken')`,
    )
    expect((await getParticipationByToken(user, 'oldtoken'))?.spec).toMatchObject({
      filter_field: null,
      filter_value: null,
      measure: null,
    })
  })

  test('announce_winner is stored, patchable, and drives the pending-result list', async () => {
    const user = getTestUser()
    const quiet = await createChallenge(user, sampleInput('quiet', false, false))
    expect(quiet.announce_winner).toBe(false)
    const loud = await createChallenge(user, sampleInput('loud'))

    // Both ended (2026-06-08) inside the window; only the announcing one is listed.
    const window = {
      endedAfter: new Date('2026-06-05T00:00:00Z'),
      endedBefore: new Date('2026-06-09T00:00:00Z'),
    }
    expect((await listChallengesAwaitingResult(user, window)).map((c) => c.id)).toEqual([loud.id])
    // Neither has ended before an earlier upper bound.
    expect(
      await listChallengesAwaitingResult(user, { ...window, endedBefore: new Date('2026-06-07T00:00:00Z') }),
    ).toEqual([])
    // Ended too long ago (before the lower bound): never announced retroactively.
    expect(
      await listChallengesAwaitingResult(user, { ...window, endedAfter: new Date('2026-06-08T00:00:00Z') }),
    ).toEqual([])

    const patched = await updateChallenge(user, quiet.id, { announce_winner: true })
    expect(patched?.announce_winner).toBe(true)
    expect((await listChallengesAwaitingResult(user, window)).map((c) => c.id).sort()).toEqual(
      [loud.id, quiet.id].sort(),
    )
  })

  test('markChallengeResultPublished claims once and drops the challenge from the pending list', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('done'))
    const window = {
      endedAfter: new Date('2026-06-05T00:00:00Z'),
      endedBefore: new Date('2026-06-09T00:00:00Z'),
    }
    expect(await markChallengeResultPublished(user, c.id)).toBe(true)
    expect(await markChallengeResultPublished(user, c.id)).toBe(false)
    expect((await getChallengeById(user, c.id))?.result_published_at).toBeInstanceOf(Date)
    expect(await listChallengesAwaitingResult(user, window)).toEqual([])
  })

  const finishWindow = {
    endedAfter: new Date('2026-06-05T00:00:00Z'),
    endedBefore: new Date('2026-06-09T00:00:00Z'),
  }

  test('listChallengesAwaitingFinishNotice lists ended challenges inside the window, whatever announce_winner says', async () => {
    const user = getTestUser()
    const loud = await createChallenge(user, sampleInput('loud'))
    const quiet = await createChallenge(user, sampleInput('quiet', false, false))
    const running = await createChallenge(user, {
      ...sampleInput('running'),
      end_ts: new Date('2026-06-20T00:00:00Z'),
    })

    expect((await listChallengesAwaitingFinishNotice(user, finishWindow)).map((c) => c.id).sort()).toEqual(
      [loud.id, quiet.id].sort(),
    )
    expect((await listChallengesAwaitingFinishNotice(user, finishWindow)).map((c) => c.id)).not.toContain(
      running.id,
    )
    expect(
      await listChallengesAwaitingFinishNotice(user, {
        ...finishWindow,
        endedBefore: new Date('2026-06-07T00:00:00Z'),
      }),
    ).toEqual([])
    expect(
      await listChallengesAwaitingFinishNotice(user, {
        ...finishWindow,
        endedAfter: new Date('2026-06-08T00:00:00Z'),
      }),
    ).toEqual([])

    await markChallengeResultPublished(user, loud.id)
    expect((await listChallengesAwaitingFinishNotice(user, finishWindow)).map((c) => c.id).sort()).toEqual(
      [loud.id, quiet.id].sort(),
    )
  })

  test('markChallengeFinishNotified claims once and drops the challenge from the finish list', async () => {
    const user = getTestUser()
    const c = await createChallenge(user, sampleInput('done'))
    expect(await markChallengeFinishNotified(user, c.id)).toBe(true)
    expect(await markChallengeFinishNotified(user, c.id)).toBe(false)
    expect(await listChallengesAwaitingFinishNotice(user, finishWindow)).toEqual([])
    expect((await listChallengesAwaitingResult(user, finishWindow)).map((x) => x.id)).toEqual([c.id])
  })

  const participate = (user: string, slug: string, endTs = new Date('2026-06-08T00:00:00Z')) =>
    createChallengeParticipation(user, {
      challenge_url: `https://host.example/u/freja/${slug}`,
      end_ts: endTs,
      host_identity: 'https://host.example/u/freja',
      name: slug,
      spec,
      start_ts: new Date('2026-06-01T00:00:00Z'),
      timezone: 'UTC',
    })

  test('listParticipationsAwaitingFinishNotice lists active participations that ended inside the window', async () => {
    const user = getTestUser()
    const ended = await participate(user, 'ended')
    const withdrawn = await participate(user, 'withdrawn')
    await query(user, `UPDATE challenge_participations SET status = 'withdrawn' WHERE id = $1`, [
      withdrawn.id,
    ])
    await participate(user, 'running', new Date('2026-06-20T00:00:00Z'))
    await participate(user, 'old', new Date('2026-06-01T00:00:00Z'))

    expect((await listParticipationsAwaitingFinishNotice(user, finishWindow)).map((p) => p.id)).toEqual([
      ended.id,
    ])
    expect(
      await listParticipationsAwaitingFinishNotice(user, {
        ...finishWindow,
        endedBefore: new Date('2026-06-07T00:00:00Z'),
      }),
    ).toEqual([])
  })

  test('markParticipationFinishNotified claims once and drops the participation from the list', async () => {
    const user = getTestUser()
    const p = await participate(user, 'claimed')
    expect(await markParticipationFinishNotified(user, p.id)).toBe(true)
    expect(await markParticipationFinishNotified(user, p.id)).toBe(false)
    expect(await listParticipationsAwaitingFinishNotice(user, finishWindow)).toEqual([])
  })
})
