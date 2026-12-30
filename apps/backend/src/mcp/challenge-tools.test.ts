import { beforeEach, describe, expect, test, vi } from 'vitest'

import type {
  ChallengeMemberRecord,
  ChallengeParticipationRecord,
  ChallengeParticipationSnapshotPatch,
  ChallengePatch,
  ChallengeRecord,
  ChallengeThreadEntryRecord,
} from '../db/index.ts'
import type { McpServer } from './helpers.ts'

const db = vi.hoisted(() => ({
  countChallengeThreadEntries: vi.fn(async () => 0),
  countVisibleChallengeThreadEntries: vi.fn(async () => 0),
  createReplyPost: vi.fn(),
  deleteChallengeThreadEntry: vi.fn(async () => null),
  deleteFeedPostWithQuotes: vi.fn(),
  getChallengePostFollows: vi.fn(async () => new Map<string, boolean>()),
  getChallengeThreadEntryById: vi.fn<
    (user: string, id: string) => Promise<ChallengeThreadEntryRecord | null>
  >(async () => null),
  setChallengePostFollow: vi.fn(async () => {}),
  getFeedPostById: vi.fn(async () => null),
  getProfileAvatarVersion: vi.fn(async () => null),
  getUserSettings: vi.fn(async () => null),
  upsertChallengeThreadEntry: vi.fn(async () => null),
  deleteChallengeBanner: vi.fn(async () => true),
  listEnabledChallengeUpdates: vi.fn<(user: string) => Promise<{ challenge_url: string }[]>>(async () => []),
  setChallengeUpdatesEnabled: vi.fn(async () => {}),
  deleteChallengeParticipation: vi.fn(async () => true),
  getChallengeById: vi.fn<(user: string, id: string) => Promise<ChallengeRecord | null>>(),
  getChallengeBySlug: vi.fn<(user: string, slug: string) => Promise<ChallengeRecord | null>>(),
  getChallengeMemberByIdentity: vi.fn(async () => null),
  getChallengeThreadEntryByObjectUri: vi.fn(async () => null),
  getParticipationByUrl: vi.fn(async () => null),
  deleteThreadCopyEntry: vi.fn(async () => 0),
  getParticipationById: vi.fn<(user: string, id: string) => Promise<ChallengeParticipationRecord | null>>(
    async () => null,
  ),
  getParticipationByObjectUri: vi.fn(async () => null),
  getThreadCopyEntryById: vi.fn(async () => null),
  getThreadCopyEntryByObjectUri: vi.fn(async () => null),
  listThreadCopy: vi.fn(async () => []),
  replaceThreadCopy: vi.fn(async () => {}),
  updateParticipationThreadState: vi.fn(async () => null),
  upsertThreadCopyEntry: vi.fn(),
  isMissingDatabase: () => false,
  listChallengeMembers: vi.fn<(user: string, challengeId: string) => Promise<ChallengeMemberRecord[]>>(
    async () => [],
  ),
  listChallenges: vi.fn<(user: string) => Promise<ChallengeRecord[]>>(async () => []),
  removeChallengeMember: vi.fn(async () => true),
  listChallengeThreadRepliers: vi.fn(async () => []),
  listChallengeThreadReplies: vi.fn(async () => []),
  listChallengeThreadTopLevel: vi.fn(async () => []),
  listChallengeParticipations: vi.fn<(user: string) => Promise<ChallengeParticipationRecord[]>>(),
  updateChallengeParticipationSnapshot:
    vi.fn<
      (
        user: string,
        id: string,
        patch: ChallengeParticipationSnapshotPatch,
      ) => Promise<ChallengeParticipationRecord | null>
    >(),
  setChallengeThreadEntryHidden:
    vi.fn<
      (
        user: string,
        challengeId: string,
        id: string,
        hidden: boolean,
      ) => Promise<ChallengeThreadEntryRecord | null>
    >(),
  updateChallenge:
    vi.fn<
      (
        user: string,
        id: string,
        patch: ChallengePatch,
        options?: { unlessRemoteMember?: boolean },
      ) => Promise<ChallengeRecord | null>
    >(),
}))

vi.mock('../db/index.ts', () => db)

const { registerChallengeTools } = await import('./challenge-tools.ts')

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const challenge: ChallengeRecord = {
  announce_winner: false,
  banner_updated_at: null,
  created_at: new Date('2026-10-01T00:00:00Z'),
  end_ts: new Date('2026-11-01T00:00:00Z'),
  id: '00000000-0000-4000-8000-000000000001',
  is_public: true,
  join_token: 'jt',
  name: 'Push-ups',
  result_published_at: null,
  slug: 'abc',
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
  start_ts: new Date('2026-10-01T00:00:00Z'),
  timezone: 'UTC',
  updated_at: new Date('2026-10-01T00:00:00Z'),
}

const setup = (deps: Parameters<typeof registerChallengeTools>[2] = { webHost: 'https://aurboda.test' }) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => tools.set(name, handler),
  } as unknown as McpServer
  registerChallengeTools(server, 'alice', deps)
  const call = async (name: string, params: Record<string, unknown> = {}) =>
    (await tools.get(name)!(params)).content[0]!.text
  return { call }
}

const memberId = '00000000-0000-4000-8000-0000000000a1'

const withdrawnMember: ChallengeMemberRecord = {
  actor: null,
  actor_verified_at: null,
  cache_stamp: null,
  cached_baseline: null,
  cached_breakdown: null,
  cached_buckets: null,
  cached_current: null,
  cached_total: null,
  challenge_id: challenge.id,
  data_endpoint_url: null,
  data_last_updated: null,
  display_name: 'bob',
  id: memberId,
  identity_base_url: 'https://aurboda.test/u/bob',
  joined_at: new Date('2026-10-02T00:00:00Z'),
  kind: 'local',
  last_error: null,
  last_fetched_at: null,
  local_user: 'bob',
  status: 'withdrawn',
}

describe('hosted challenge read tools', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.getChallengeById.mockReset()
  })

  test('get_challenge answers a hosted challenge', async () => {
    db.getChallengeById.mockResolvedValue(challenge)
    const body = JSON.parse(await setup().call('get_challenge', { id: challenge.id }))
    expect(body).toEqual(
      expect.objectContaining({
        id: challenge.id,
        name: 'Push-ups',
        share_url: 'https://aurboda.test/u/alice/abc',
      }),
    )
  })

  test('get_challenge lists the members of a hosted challenge', async () => {
    db.getChallengeById.mockResolvedValue(challenge)
    db.listChallengeMembers.mockResolvedValue([withdrawnMember])
    expect(JSON.parse(await setup().call('get_challenge', { id: challenge.id, view: 'members' }))).toEqual([
      {
        display_name: 'bob',
        id: memberId,
        identity_base_url: 'https://aurboda.test/u/bob',
        status: 'withdrawn',
      },
    ])
  })

  test('get_challenge answers the standings and the bucket size', async () => {
    db.getChallengeById.mockResolvedValue(challenge)
    db.listChallengeMembers.mockResolvedValue([withdrawnMember])
    expect(JSON.parse(await setup().call('get_challenge', { id: challenge.id, view: 'standings' }))).toEqual({
      effective_bucket_size: '1d',
      members: [
        {
          buckets: [],
          display_name: 'bob',
          identity_base_url: 'https://aurboda.test/u/bob',
          join_order: 0,
          last_updated: null,
          stale: false,
          status: 'withdrawn',
          total: 0,
        },
      ],
    })
  })

  test.each([true, undefined])('get_challenge passes refresh (%s) on to the standings', async (refresh) => {
    db.getChallengeById.mockResolvedValue(challenge)
    const justFetched: ChallengeMemberRecord = {
      ...withdrawnMember,
      kind: 'remote',
      last_fetched_at: new Date(),
      local_user: null,
      status: 'active',
    }
    db.listChallengeMembers.mockResolvedValue([justFetched])
    const args = { id: challenge.id, refresh, view: 'standings' }
    const { members } = JSON.parse(await setup().call('get_challenge', args)) as {
      members: { stale: boolean }[]
    }
    // Asked again, it has no address to ask, so what was fetched is stale.
    expect(members.map(({ stale }) => stale)).toEqual([refresh === true])
  })

  test.each([undefined, 'challenge', 'members', 'standings'])(
    'get_challenge (view %s) is a tool error for a challenge the user does not host',
    async (view) => {
      db.getChallengeById.mockResolvedValue(null)
      expect(await setup().call('get_challenge', { id: challenge.id, view })).toBe('Challenge not found')
      expect(db.listChallengeMembers).not.toHaveBeenCalled()
    },
  )
})

describe('get_challenge', () => {
  const challenge_url = 'https://aurboda.test/u/bob/abc'
  const exactlyOne = 'Give exactly one of id, participation_id and challenge_url.'

  beforeEach(() => vi.clearAllMocks())

  test.each([
    [{}, exactlyOne],
    [{ view: 'members' }, exactlyOne],
    [{ challenge_url, id: challenge.id }, exactlyOne],
    [{ challenge_url, id: challenge.id, participation_id: memberId }, exactlyOne],
    [{ challenge_url, view: 'standings' }, 'challenge_url does not take view.'],
    [
      { participation_id: memberId, refresh: true, view: 'members' },
      'participation_id does not take refresh or view.',
    ],
    [{ participation_id: memberId, view: 'own_tests' }, 'participation_id does not take view.'],
    [{ id: challenge.id, view: 'own_tests' }, 'view "own_tests" is taken only with challenge_url.'],
    [{ id: challenge.id, refresh: true }, 'view "challenge" does not take refresh.'],
    [{ id: challenge.id, refresh: true, view: 'members' }, 'view "members" does not take refresh.'],
  ])('refuses %j before it reads anything', async (params, message) => {
    expect(await setup().call('get_challenge', params)).toBe(message)
    expect(db.getChallengeById).not.toHaveBeenCalled()
    expect(db.getChallengeBySlug).not.toHaveBeenCalled()
    expect(db.getParticipationById).not.toHaveBeenCalled()
  })

  test('reads a joined challenge by its participation', async () => {
    db.getParticipationById.mockResolvedValue(null)
    expect(await setup().call('get_challenge', { participation_id: memberId })).toBe(
      'Participation not found',
    )
    expect(db.getParticipationById).toHaveBeenCalledWith('alice', memberId)
  })

  test('needs federation for a challenge the user does not host', async () => {
    const { call } = setup({})
    const message = 'Federation is not configured on this server'
    expect(await call('get_challenge', { participation_id: memberId })).toBe(message)
    expect(await call('get_challenge', { challenge_url })).toBe(message)
    expect(await call('get_challenge', { challenge_url, view: 'own_tests' })).toBe(message)
  })

  test('has own tests only in an assessment challenge the user hosts or has joined', async () => {
    db.getChallengeBySlug.mockResolvedValueOnce(challenge)
    const own = { challenge_url: 'https://aurboda.test/u/alice/abc', view: 'own_tests' }
    expect(await setup().call('get_challenge', own)).toBe(
      'That challenge has no tests: it is not an assessment',
    )
    db.getParticipationByUrl.mockResolvedValueOnce(null)
    db.listChallengeParticipations.mockResolvedValueOnce([])
    expect(await setup().call('get_challenge', { challenge_url, view: 'own_tests' })).toBe(
      'You neither host nor have joined that challenge',
    )
  })
})

describe('remove_challenge_member', () => {
  beforeEach(() => vi.clearAllMocks())

  test('removes the member from the hosted challenge', async () => {
    expect(
      JSON.parse(await setup().call('remove_challenge_member', { id: challenge.id, member_id: memberId })),
    ).toEqual({ id: memberId, removed: true })
    expect(db.removeChallengeMember).toHaveBeenCalledWith('alice', challenge.id, memberId)
  })

  test('is a tool error for a member that is not there', async () => {
    db.removeChallengeMember.mockResolvedValueOnce(false)
    expect(await setup().call('remove_challenge_member', { id: challenge.id, member_id: memberId })).toBe(
      'Member not found',
    )
  })
})

describe('leave_challenge', () => {
  const participationId = '00000000-0000-4000-8000-0000000000b1'
  const deps = { apiBaseUrl: 'https://aurboda.test/api', webHost: 'https://aurboda.test' }

  beforeEach(() => vi.clearAllMocks())

  test('leaves a challenge on this instance and forgets the participation', async () => {
    db.getParticipationById.mockResolvedValueOnce({
      challenge_object_uri: null,
      challenge_url: 'https://aurboda.test/u/bob/abc',
      created_at: new Date('2026-10-02T00:00:00Z'),
      data_token: 'tok',
      end_ts: challenge.end_ts,
      host_actor_uri: null,
      host_checked_at: null,
      host_identity: 'https://aurboda.test/u/bob',
      id: participationId,
      name: 'Push-ups',
      protocol: 'aurboda',
      spec: challenge.spec,
      start_ts: challenge.start_ts,
      status: 'active',
      thread_attendees: [],
      thread_audiences: [],
      thread_synced_at: null,
      thread_url: null,
      timezone: 'UTC',
    })
    expect(
      JSON.parse(await setup(deps).call('leave_challenge', { participation_id: participationId })),
    ).toEqual({
      id: participationId,
      left: true,
    })
    expect(db.getChallengeBySlug).toHaveBeenCalledWith('bob', 'abc')
    expect(db.deleteChallengeParticipation).toHaveBeenCalledWith('alice', participationId)
  })

  test('is a tool error for a participation the user does not have', async () => {
    expect(await setup(deps).call('leave_challenge', { participation_id: participationId })).toBe(
      'Participation not found',
    )
    expect(db.deleteChallengeParticipation).not.toHaveBeenCalled()
  })

  test('needs federation configured', async () => {
    expect(
      await setup({ webHost: 'https://aurboda.test' }).call('leave_challenge', {
        participation_id: participationId,
      }),
    ).toBe('Federation is not configured on this server')
  })
})

describe('remove_challenge_banner', () => {
  beforeEach(() => {
    db.deleteChallengeBanner.mockClear()
    db.getChallengeById.mockReset()
  })

  test('deletes the banner and returns the re-read challenge', async () => {
    db.getChallengeById.mockResolvedValue(challenge)
    const { call } = setup()
    const body = JSON.parse(await call('remove_challenge_banner', { id: challenge.id }))
    expect(db.deleteChallengeBanner).toHaveBeenCalledWith('alice', challenge.id)
    expect(body.id).toBe(challenge.id)
    expect(body.banner_url).toBeNull()
  })

  test('errors without deleting when the challenge is not found', async () => {
    db.getChallengeById.mockResolvedValue(null)
    const { call } = setup()
    expect(await call('remove_challenge_banner', { id: challenge.id })).toContain('Challenge not found')
    expect(db.deleteChallengeBanner).not.toHaveBeenCalled()
  })
})

describe('update_challenge', () => {
  const changedSpec = {
    aggregation: 'sum',
    bucket_size: 'auto',
    pattern: 'distance',
    source_type: 'metric',
    unit: 'km',
  }

  let remoteMember = false

  beforeEach(() => {
    remoteMember = false
    db.getChallengeById.mockReset().mockResolvedValue(challenge)
    db.updateChallenge.mockReset().mockImplementation(async (_user, _id, patch, options) =>
      options?.unlessRemoteMember && remoteMember
        ? null
        : {
            ...challenge,
            spec: patch.spec ?? challenge.spec,
            timezone: patch.timezone ?? challenge.timezone,
          },
    )
  })

  test('refuses a spec change once a remote member has joined', async () => {
    remoteMember = true
    const { call } = setup()
    expect(await call('update_challenge', { id: challenge.id, spec: changedSpec })).toContain(
      "The scoring can't change once someone from another instance has joined",
    )
  })

  test('refuses a date or timezone change once a remote member has joined', async () => {
    remoteMember = true
    const { call } = setup()
    for (const change of [
      { start_ts: '2026-10-02T00:00:00.000Z' },
      { end_ts: '2026-11-15T00:00:00.000Z' },
      { timezone: 'Europe/Stockholm' },
    ]) {
      expect(await call('update_challenge', { id: challenge.id, ...change })).toContain(
        "The dates and timezone can't change once someone from another instance has joined",
      )
    }
  })

  test('changes the spec and timezone while no remote member has joined', async () => {
    const { call } = setup()
    const body = JSON.parse(
      await call('update_challenge', { id: challenge.id, spec: changedSpec, timezone: 'Europe/Stockholm' }),
    )
    expect(body.spec.pattern).toBe('distance')
    expect(body.timezone).toBe('Europe/Stockholm')
    expect(db.setChallengeUpdatesEnabled).not.toHaveBeenCalled()
  })

  describe('announce_updates', () => {
    const improvement = {
      ...challenge,
      spec: { ...challenge.spec, aggregation: 'pct_change' as const, pattern: 'vo2_max' },
    }
    const participation = {
      ...improvement,
      challenge_url: 'https://host.example/u/bob/abc',
      host_identity: 'https://host.example/u/bob',
      id: memberId,
    } as unknown as ChallengeParticipationRecord

    beforeEach(() => {
      db.setChallengeUpdatesEnabled.mockClear()
      db.getParticipationById.mockReset().mockResolvedValue(participation)
      db.listEnabledChallengeUpdates.mockReset().mockResolvedValue([])
    })

    test('switches the posts of the host by id', async () => {
      const challenge_url = 'https://aurboda.test/u/alice/abc'
      db.updateChallenge.mockResolvedValue(improvement)
      db.listEnabledChallengeUpdates.mockResolvedValue([{ challenge_url }])
      const { call } = setup()
      const body = JSON.parse(await call('update_challenge', { announce_updates: true, id: challenge.id }))
      expect(body.announce_updates).toBe(true)
      expect(db.setChallengeUpdatesEnabled).toHaveBeenCalledWith(
        'alice',
        challenge_url,
        true,
        expect.any(Date),
      )
    })

    test('switches the posts of a member by participation_id, and reads no hosted challenge', async () => {
      db.listEnabledChallengeUpdates.mockResolvedValue([{ challenge_url: participation.challenge_url }])
      db.getChallengeById.mockClear()
      const { call } = setup()
      const body = JSON.parse(
        await call('update_challenge', { announce_updates: true, participation_id: memberId }),
      )
      expect(body).toMatchObject({ announce_updates: true, challenge_url: participation.challenge_url })
      expect(db.setChallengeUpdatesEnabled).toHaveBeenCalledWith(
        'alice',
        participation.challenge_url,
        true,
        expect.any(Date),
      )
      expect(db.getChallengeById).not.toHaveBeenCalled()
      db.getParticipationById.mockResolvedValue(null)
      expect(await call('update_challenge', { announce_updates: true, participation_id: memberId })).toBe(
        'Participation not found',
      )
    })

    test('has no effect in a challenge scored by a total', async () => {
      const { call } = setup()
      const body = JSON.parse(await call('update_challenge', { announce_updates: true, id: challenge.id }))
      expect(body.announce_updates).toBe(false)
      expect(db.setChallengeUpdatesEnabled).not.toHaveBeenCalled()
    })

    test.each([
      [{ announce_updates: true }, 'Give exactly one of id and participation_id.'],
      [
        { announce_updates: true, id: challenge.id, participation_id: memberId },
        'Give exactly one of id and participation_id.',
      ],
      [{ participation_id: memberId }, 'participation_id needs announce_updates.'],
      [
        { announce_updates: true, name: 'New', participation_id: memberId },
        'participation_id does not take name.',
      ],
    ])('refuses %j and changes nothing', async (params, message) => {
      expect(await setup().call('update_challenge', params)).toBe(message)
      expect(db.setChallengeUpdatesEnabled).not.toHaveBeenCalled()
      expect(db.updateChallenge).not.toHaveBeenCalled()
    })
  })
})

describe('get_challenge by challenge_url', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('reads the challenge behind a link without joining it', async () => {
    db.getChallengeBySlug.mockResolvedValue(challenge)
    const { call } = setup()
    const body = JSON.parse(await call('get_challenge', { challenge_url: 'https://aurboda.test/u/bob/abc' }))
    expect(db.getChallengeBySlug).toHaveBeenCalledWith('bob', 'abc')
    expect(body).toMatchObject({
      host_handle: '@bob@aurboda.test',
      name: 'Push-ups',
      share_url: 'https://aurboda.test/u/bob/abc',
    })
  })

  test('says why a link cannot be read', async () => {
    db.getChallengeBySlug.mockResolvedValue(null)
    const { call } = setup()
    expect(await call('get_challenge', { challenge_url: 'https://aurboda.test/u/bob/abc' })).toContain(
      'Challenge not found',
    )
  })
})

describe('list_challenges', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('kind joined lists the participations, a challenge on this instance as the host has it now', async () => {
    const joined: ChallengeParticipationRecord = {
      challenge_url: 'https://aurboda.test/u/bob/abc',
      created_at: new Date('2026-10-02T00:00:00Z'),
      data_token: 'tok',
      end_ts: new Date('2026-10-20T00:00:00Z'),
      host_checked_at: null,
      challenge_object_uri: null,
      host_actor_uri: null,
      thread_attendees: [],
      thread_audiences: [],
      thread_synced_at: null,
      thread_url: null,
      host_identity: 'https://aurboda.test/u/bob',
      id: 'p1',
      name: 'Old name',
      protocol: 'aurboda',
      spec: challenge.spec,
      start_ts: challenge.start_ts,
      status: 'active',
      timezone: 'UTC',
    }
    db.listChallengeParticipations.mockResolvedValue([joined])
    db.getChallengeBySlug.mockResolvedValue(challenge)
    db.updateChallengeParticipationSnapshot.mockImplementation(async (_user, _id, patch) => ({
      ...joined,
      ...patch,
      host_checked_at: null,
      challenge_object_uri: null,
      host_actor_uri: null,
      thread_attendees: [],
      thread_audiences: [],
      thread_synced_at: null,
      thread_url: null,
    }))
    const { call } = setup()
    const body = JSON.parse(await call('list_challenges', { kind: 'joined' }))
    expect(db.updateChallengeParticipationSnapshot).toHaveBeenCalledWith('alice', 'p1', {
      end_ts: challenge.end_ts,
      name: 'Push-ups',
    })
    expect(body).toEqual([
      expect.objectContaining({ end_ts: '2026-11-01T00:00:00.000Z', id: 'p1', name: 'Push-ups' }),
    ])
  })
})

describe('list_challenges of other kinds', () => {
  beforeEach(() => vi.clearAllMocks())

  test('lists the hosted ones without a kind', async () => {
    db.listChallenges.mockResolvedValue([challenge])
    const { call } = setup()
    const hosted = await call('list_challenges')
    expect(JSON.parse(hosted)).toEqual([expect.objectContaining({ id: challenge.id, name: 'Push-ups' })])
    expect(await call('list_challenges', { kind: 'hosted' })).toBe(hosted)
    expect(db.listChallenges).toHaveBeenCalledWith('alice')
  })

  test('kind open asks for the open challenges of the followed', async () => {
    const discoverChallenges = vi.fn(async () => ({ challenges: [], peers_unreachable: 1 }))
    expect(JSON.parse(await setup({ discoverChallenges }).call('list_challenges', { kind: 'open' }))).toEqual(
      {
        challenges: [],
        peers_unreachable: 1,
      },
    )
    expect(discoverChallenges).toHaveBeenCalledWith('alice')
    expect(db.listChallenges).not.toHaveBeenCalled()
  })

  test.each(['joined', 'open'])('kind %s needs federation', async (kind) => {
    expect(await setup({}).call('list_challenges', { kind })).toBe(
      'Federation is not configured on this server',
    )
  })
})

describe('challenge thread tools', () => {
  const entryId = '00000000-0000-4000-8000-0000000000e1'
  const entry: ChallengeThreadEntryRecord = {
    actor_uri: 'https://aurboda.test/api/users/carol',
    audience: 'public',
    avatar_url: null,
    challenge_id: challenge.id,
    content: '<p>Hi</p>',
    created_at: new Date('2026-10-02T00:00:00Z'),
    display_name: 'Carol',
    edited_at: null,
    handle: '@carol@aurboda.test',
    hidden_at: new Date('2026-10-03T00:00:00Z'),
    id: entryId,
    images: [],
    in_reply_to_uri: null,
    kind: 'comment',
    object_uri: 'https://aurboda.test/api/users/carol/feed/1',
    published_at: new Date('2026-10-02T00:00:00Z'),
    root_entry_id: null,
    url: null,
  }

  beforeEach(() => {
    db.getChallengeBySlug.mockReset().mockResolvedValue(challenge)
    db.setChallengeThreadEntryHidden.mockReset().mockResolvedValue(entry)
  })

  test('get_challenge_thread reads the host view of an own challenge', async () => {
    const { call } = setup()
    const body = JSON.parse(
      await call('get_challenge_thread', { challenge_url: 'https://aurboda.test/u/alice/abc' }),
    )
    expect(db.getChallengeBySlug).toHaveBeenCalledWith('alice', 'abc')
    expect(body).toEqual({
      entries: [],
      next_cursor: null,
      total: 0,
      viewer: { audiences: ['public', 'participants'], can_comment: true, role: 'host' },
    })
  })

  test('get_challenge_thread on another server needs a participation there', async () => {
    const { call } = setup()
    expect(
      await call('get_challenge_thread', { challenge_url: 'https://elsewhere.test/u/bob/abc' }),
    ).toContain('Join this challenge')
  })

  test('set_challenge_comment_hidden is for the host, or an admin', async () => {
    const url = 'https://aurboda.test/u/bob/abc'
    const hide = { challenge_url: url, entry_id: entryId, hidden: true }
    expect(await setup().call('set_challenge_comment_hidden', hide)).toContain('Only the host')
    expect(db.setChallengeThreadEntryHidden).not.toHaveBeenCalled()

    const onAdminUse = vi.fn()
    const admin = setup({ isAdmin: async () => true, onAdminUse, webHost: 'https://aurboda.test' })
    const body = JSON.parse(await admin.call('set_challenge_comment_hidden', hide))
    expect(db.setChallengeThreadEntryHidden).toHaveBeenCalledWith('bob', challenge.id, entryId, true)
    expect(body).toMatchObject({ hidden: true, id: entryId, kind: 'comment' })
    expect(onAdminUse).toHaveBeenCalledTimes(1)
  })

  test("reading a thread, and hiding in an own challenge, do not count as using the admin's say", async () => {
    const onAdminUse = vi.fn()
    const admin = setup({ isAdmin: async () => true, onAdminUse, webHost: 'https://aurboda.test' })
    await admin.call('get_challenge_thread', { challenge_url: 'https://aurboda.test/u/bob/abc' })
    await admin.call('set_challenge_comment_hidden', {
      challenge_url: 'https://aurboda.test/u/alice/abc',
      entry_id: entryId,
      hidden: true,
    })
    expect(db.setChallengeThreadEntryHidden).toHaveBeenCalledWith('alice', challenge.id, entryId, true)
    expect(onAdminUse).not.toHaveBeenCalled()
  })

  test('set_challenge_comment_hidden clears the hide on an own challenge', async () => {
    db.setChallengeThreadEntryHidden.mockResolvedValue({ ...entry, hidden_at: null })
    const body = JSON.parse(
      await setup().call('set_challenge_comment_hidden', {
        challenge_url: 'https://aurboda.test/u/alice/abc',
        entry_id: entryId,
        hidden: false,
      }),
    )
    expect(db.setChallengeThreadEntryHidden).toHaveBeenCalledWith('alice', challenge.id, entryId, false)
    expect(body.hidden).toBe(false)
  })

  test('set_challenge_post_follow stores the choice for a top-level post, for a participant', async () => {
    db.getChallengeThreadEntryById.mockResolvedValueOnce(entry)
    const url = 'https://aurboda.test/u/alice/abc'
    expect(
      JSON.parse(
        await setup().call('set_challenge_post_follow', {
          challenge_url: url,
          entry_id: entryId,
          following: false,
        }),
      ),
    ).toEqual({ following: false })
    expect(db.setChallengePostFollow).toHaveBeenCalledWith('alice', entry.object_uri, false)
  })

  test('set_challenge_post_follow refuses a visitor, a reply and an unknown entry', async () => {
    db.setChallengePostFollow.mockClear()
    const params = { entry_id: entryId, following: true }
    expect(
      await setup().call('set_challenge_post_follow', {
        ...params,
        challenge_url: 'https://aurboda.test/u/bob/abc',
      }),
    ).toContain('Only the host and members')
    db.getChallengeThreadEntryById.mockResolvedValueOnce({ ...entry, root_entry_id: entryId })
    const own = { ...params, challenge_url: 'https://aurboda.test/u/alice/abc' }
    expect(await setup().call('set_challenge_post_follow', own)).toContain('Only a top-level post')
    expect(await setup().call('set_challenge_post_follow', own)).toContain('not found')
    expect(db.setChallengePostFollow).not.toHaveBeenCalled()
  })

  test('the thread tools need a configured web host', async () => {
    const { call } = setup({})
    const params = { audience: 'public', challenge_url: 'https://aurboda.test/u/alice/abc', message: 'Hi' }
    expect(await call('add_challenge_comment', params)).toContain('not configured')
  })
})
