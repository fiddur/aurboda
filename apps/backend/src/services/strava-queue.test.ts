import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('./audit-log', () => ({
  auditError: vi.fn(),
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
}))

const processResult = {
  activity_id: 'act-1',
  activity_type: 'running',
  end_time: new Date('2024-06-15T08:00:00Z'),
  point_count: 42,
  start_time: new Date('2024-06-15T07:00:00Z'),
}

vi.mock('../integrations/strava/process', () => ({
  processStravaActivity: vi.fn(async (): Promise<typeof processResult | null> => processResult),
}))

import { processStravaActivity } from '../integrations/strava/process.ts'
import { createStravaQueue } from './strava-queue.ts'

const createMockBoss = () => ({
  createQueue: vi.fn().mockResolvedValue(undefined),
  getQueue: vi.fn(),
  send: vi.fn().mockResolvedValue('job-123'),
  work: vi.fn().mockResolvedValue(undefined),
})

describe('createStravaQueue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const mockDeps = {
    getAccessToken: vi.fn().mockResolvedValue('test-token'),
    getActivity: vi.fn(),
    getActivityStreams: vi.fn(),
    listActivities: vi.fn(),
    processDeps: {
      auditInfo: vi.fn(),
      insertActivity: vi.fn(),
      insertLocations: vi.fn(),
      insertRawRecord: vi.fn(),
      insertTimeSeries: vi.fn(),
      resolveOrCreateActivityType: vi.fn(async (_user: unknown, name: string) => name),
      softDeleteSupersededLocations: vi.fn(async () => 0),
      upsertActivityTrack: vi.fn(),
    },
    updateSyncState: vi.fn(),
  }

  test('a processed activity is reported to onActivityProcessed', async () => {
    vi.useFakeTimers()
    try {
      const boss = createMockBoss()
      const onActivityProcessed = vi.fn()
      const rateLimit = { reads_15min: 0, reads_daily: 0 }
      await createStravaQueue(boss as never, {
        ...mockDeps,
        getActivity: vi.fn().mockResolvedValue({ data: {}, rateLimit }),
        getActivityStreams: vi.fn().mockResolvedValue({ data: {}, rateLimit }),
        processDeps: { ...mockDeps.processDeps, onActivityProcessed },
      })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([
        { data: { request_type: 'fetch_activity', strava_activity_id: '7', user: 'alice' } },
      ])
      await vi.runAllTimersAsync()
      await run

      expect(onActivityProcessed).toHaveBeenCalledWith('alice', processResult)
    } finally {
      vi.useRealTimers()
    }
  })

  test('an activity deleted here is not reported to onActivityProcessed', async () => {
    vi.useFakeTimers()
    vi.mocked(processStravaActivity).mockResolvedValueOnce(null)
    try {
      const boss = createMockBoss()
      const onActivityProcessed = vi.fn()
      const rateLimit = { reads_15min: 0, reads_daily: 0 }
      await createStravaQueue(boss as never, {
        ...mockDeps,
        getActivity: vi.fn().mockResolvedValue({ data: {}, rateLimit }),
        getActivityStreams: vi.fn().mockResolvedValue({ data: {}, rateLimit }),
        processDeps: { ...mockDeps.processDeps, onActivityProcessed },
      })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([
        { data: { request_type: 'fetch_activity', strava_activity_id: '7', user: 'alice' } },
      ])
      await vi.runAllTimersAsync()
      await run

      expect(processStravaActivity).toHaveBeenCalled()
      expect(onActivityProcessed).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  test('a fetch job passes a 64-bit string id to the client exactly', async () => {
    const id = '9007199254740993'
    vi.useFakeTimers()
    try {
      const boss = createMockBoss()
      const rateLimit = { reads_15min: 0, reads_daily: 0 }
      const getActivity = vi.fn().mockResolvedValue({ data: {}, rateLimit })
      const getActivityStreams = vi.fn().mockResolvedValue({ data: {}, rateLimit })
      await createStravaQueue(boss as never, { ...mockDeps, getActivity, getActivityStreams })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([
        { data: { request_type: 'fetch_activity', strava_activity_id: id, user: 'alice' } },
      ])
      await vi.runAllTimersAsync()
      await run

      expect(getActivity).toHaveBeenCalledWith('test-token', id)
      expect(getActivityStreams).toHaveBeenCalledWith('test-token', id)
    } finally {
      vi.useRealTimers()
    }
  })

  test('a fetch job still queued with a numeric id is fetched by that id as a string', async () => {
    vi.useFakeTimers()
    try {
      const boss = createMockBoss()
      const rateLimit = { reads_15min: 0, reads_daily: 0 }
      const getActivity = vi.fn().mockResolvedValue({ data: {}, rateLimit })
      const getActivityStreams = vi.fn().mockResolvedValue({ data: {}, rateLimit })
      await createStravaQueue(boss as never, { ...mockDeps, getActivity, getActivityStreams })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([
        { data: { request_type: 'fetch_activity', strava_activity_id: 7, user: 'alice' } },
      ])
      await vi.runAllTimersAsync()
      await run

      expect(getActivity).toHaveBeenCalledWith('test-token', '7')
    } finally {
      vi.useRealTimers()
    }
  })

  test('a fetch job without an id is skipped', async () => {
    vi.useFakeTimers()
    try {
      const boss = createMockBoss()
      const getActivity = vi.fn()
      await createStravaQueue(boss as never, { ...mockDeps, getActivity })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([{ data: { request_type: 'fetch_activity', user: 'alice' } }])
      await vi.runAllTimersAsync()
      await run

      expect(getActivity).not.toHaveBeenCalled()
      expect(processStravaActivity).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  test('a list job enqueues the exact id_str of each activity', async () => {
    vi.useFakeTimers()
    try {
      const boss = createMockBoss()
      const rateLimit = { reads_15min: 0, reads_daily: 0 }
      const listActivities = vi.fn().mockResolvedValue({
        data: [
          { id: 9007199254740992, id_str: '9007199254740993', start_date: '2024-06-15T07:00:00Z' },
          { id: 12, start_date: '2024-06-14T07:00:00Z' },
        ],
        rateLimit,
      })
      await createStravaQueue(boss as never, { ...mockDeps, listActivities })
      const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
      const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

      const run = handler([{ data: { request_type: 'list_activities', user: 'alice' } }])
      await vi.runAllTimersAsync()
      await run

      const sent = boss.send.mock.calls.map((args) => args[1])
      expect(sent).toEqual([
        { request_type: 'fetch_activity', strava_activity_id: '9007199254740993', user: 'alice' },
        { request_type: 'fetch_activity', strava_activity_id: '12', user: 'alice' },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a job for a read-only account completes without fetching, and a list job frees the sync state', async () => {
    const boss = createMockBoss()
    const getActivity = vi.fn()
    const listActivities = vi.fn()
    const updateSyncState = vi.fn().mockResolvedValue(undefined)
    await createStravaQueue(boss as never, {
      ...mockDeps,
      getActivity,
      isReadOnly: async (user) => user === 'expired',
      listActivities,
      updateSyncState,
    })
    const mainCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync')
    const handler = mainCall?.[2] as (jobs: { data: unknown }[]) => Promise<void>

    await handler([
      { data: { request_type: 'fetch_activity', strava_activity_id: '7', user: 'expired' } },
      { data: { request_type: 'list_activities', user: 'expired' } },
    ])

    expect(mockDeps.getAccessToken).not.toHaveBeenCalled()
    expect(getActivity).not.toHaveBeenCalled()
    expect(listActivities).not.toHaveBeenCalled()
    expect(processStravaActivity).not.toHaveBeenCalled()
    expect(boss.send).not.toHaveBeenCalled()
    expect(updateSyncState).toHaveBeenCalledTimes(1)
    expect(updateSyncState).toHaveBeenCalledWith('expired', 'activities', { status: 'idle' })
  })

  test('creates main queue + dead-letter queue and registers both workers', async () => {
    const boss = createMockBoss()
    const queue = await createStravaQueue(boss as never, mockDeps)

    expect(queue).not.toBeNull()
    expect(queue.enqueueSync).toBeDefined()
    expect(queue.enqueueActivityFetch).toBeDefined()
    expect(boss.createQueue).toHaveBeenCalledWith('strava-sync')
    expect(boss.createQueue).toHaveBeenCalledWith('strava-sync-dead-letter')
    expect(boss.work).toHaveBeenCalledWith(
      'strava-sync',
      { batchSize: 1, pollingIntervalSeconds: 2 },
      expect.any(Function),
    )
    expect(boss.work).toHaveBeenCalledWith(
      'strava-sync-dead-letter',
      { batchSize: 1, pollingIntervalSeconds: 5 },
      expect.any(Function),
    )
  })

  test('enqueueSync sends incremental sync job with list retry limit and deadLetter', async () => {
    const boss = createMockBoss()
    const queue = await createStravaQueue(boss as never, mockDeps)

    await queue.enqueueSync('testuser', { after: 1718400000 })

    expect(boss.send).toHaveBeenCalledWith(
      'strava-sync',
      {
        list_params: { after: 1718400000 },
        request_type: 'list_activities',
        user: 'testuser',
      },
      expect.objectContaining({
        deadLetter: 'strava-sync-dead-letter',
        priority: 5,
        retryLimit: 10,
      }),
    )
  })

  test('enqueueSync sends full resync with backfill priority', async () => {
    const boss = createMockBoss()
    const queue = await createStravaQueue(boss as never, mockDeps)

    await queue.enqueueSync('testuser', { fullResync: true })

    expect(boss.send).toHaveBeenCalledWith(
      'strava-sync',
      {
        list_params: undefined,
        request_type: 'list_activities',
        user: 'testuser',
      },
      expect.objectContaining({
        deadLetter: 'strava-sync-dead-letter',
        priority: 10,
        retryLimit: 10,
      }),
    )
  })

  test('enqueueActivityFetch sends fetch job with fetch retry limit and deadLetter', async () => {
    const boss = createMockBoss()
    const queue = await createStravaQueue(boss as never, mockDeps)

    await queue.enqueueActivityFetch('testuser', '999', 1)

    expect(boss.send).toHaveBeenCalledWith(
      'strava-sync',
      {
        request_type: 'fetch_activity',
        strava_activity_id: '999',
        user: 'testuser',
      },
      expect.objectContaining({
        deadLetter: 'strava-sync-dead-letter',
        priority: 1,
        retryLimit: 3,
      }),
    )
  })

  test('getStatus returns queue counts from pg-boss', async () => {
    const boss = createMockBoss()
    boss.getQueue.mockResolvedValue({
      activeCount: 1,
      queuedCount: 42,
    })
    const queue = await createStravaQueue(boss as never, mockDeps)

    const status = await queue.getStatus()

    expect(boss.getQueue).toHaveBeenCalledWith('strava-sync')
    expect(status).toEqual({ active_count: 1, queued_count: 42 })
  })

  test('getStatus returns zero counts when queue not found', async () => {
    const boss = createMockBoss()
    boss.getQueue.mockResolvedValue(null)
    const queue = await createStravaQueue(boss as never, mockDeps)

    const status = await queue.getStatus()

    expect(status).toEqual({ active_count: 0, queued_count: 0 })
  })

  describe('dead-letter handler', () => {
    const getDeadLetterHandler = (boss: ReturnType<typeof createMockBoss>) => {
      const dlqCall = boss.work.mock.calls.find((args) => args[0] === 'strava-sync-dead-letter')
      if (!dlqCall) throw new Error('dead-letter worker not registered')
      return dlqCall[2] as (jobs: { data: unknown }[]) => Promise<void>
    }

    test('sets sync_state to error when a list_activities job dies', async () => {
      const boss = createMockBoss()
      const updateSyncState = vi.fn().mockResolvedValue(undefined)
      await createStravaQueue(boss as never, { ...mockDeps, updateSyncState })

      const handler = getDeadLetterHandler(boss)
      await handler([
        {
          data: {
            list_params: undefined,
            request_type: 'list_activities',
            user: 'testuser',
          },
        },
      ])

      expect(updateSyncState).toHaveBeenCalledWith(
        'testuser',
        'activities',
        expect.objectContaining({
          error_message: expect.stringContaining('Pagination stopped'),
          status: 'error',
        }),
      )
    })

    test('error message includes list_params for debugging', async () => {
      const boss = createMockBoss()
      const updateSyncState = vi.fn().mockResolvedValue(undefined)
      await createStravaQueue(boss as never, { ...mockDeps, updateSyncState })

      const handler = getDeadLetterHandler(boss)
      await handler([
        {
          data: {
            list_params: { before: 1700000000 },
            request_type: 'list_activities',
            user: 'testuser',
          },
        },
      ])

      const updates = updateSyncState.mock.calls[0][2] as { error_message: string }
      expect(updates.error_message).toContain('before')
      expect(updates.error_message).toContain('1700000000')
    })

    test('swallows updateSyncState failures to avoid DLQ retry loop', async () => {
      const boss = createMockBoss()
      const updateSyncState = vi.fn().mockRejectedValue(new Error('DB down'))
      await createStravaQueue(boss as never, { ...mockDeps, updateSyncState })

      const handler = getDeadLetterHandler(boss)
      await expect(
        handler([
          {
            data: { list_params: undefined, request_type: 'list_activities', user: 'testuser' },
          },
        ]),
      ).resolves.toBeUndefined()
    })

    test('does not touch sync_state when a fetch_activity job dies', async () => {
      const boss = createMockBoss()
      const updateSyncState = vi.fn().mockResolvedValue(undefined)
      await createStravaQueue(boss as never, { ...mockDeps, updateSyncState })

      const handler = getDeadLetterHandler(boss)
      await handler([
        {
          data: {
            request_type: 'fetch_activity',
            strava_activity_id: '42',
            user: 'testuser',
          },
        },
      ])

      expect(updateSyncState).not.toHaveBeenCalled()
    })

    test('handles multiple dead-letter jobs in one batch', async () => {
      const boss = createMockBoss()
      const updateSyncState = vi.fn().mockResolvedValue(undefined)
      await createStravaQueue(boss as never, { ...mockDeps, updateSyncState })

      const handler = getDeadLetterHandler(boss)
      await handler([
        {
          data: { request_type: 'list_activities', user: 'alice' },
        },
        {
          data: { request_type: 'fetch_activity', strava_activity_id: '1', user: 'alice' },
        },
        {
          data: { request_type: 'list_activities', user: 'bob' },
        },
      ])

      // Only the two list_activities failures should trigger sync_state updates
      expect(updateSyncState).toHaveBeenCalledTimes(2)
      expect(updateSyncState).toHaveBeenCalledWith('alice', 'activities', expect.any(Object))
      expect(updateSyncState).toHaveBeenCalledWith('bob', 'activities', expect.any(Object))
    })
  })
})
