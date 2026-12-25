import { describe, expect, it, vi } from 'vitest'

vi.mock('./audit-log.ts', () => ({ auditError: vi.fn() }))

import type { SyncProvider } from './queries/types.ts'

import { auditError } from './audit-log.ts'
import { runScheduledSyncs } from './sync-scheduler.ts'

const makeSync = (overrides: Partial<SyncProvider> = {}): SyncProvider => ({
  syncCalendarsIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncGarminIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncGravlIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncHomeAssistantIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncLastFmIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncOuraHistoryIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncOuraIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncRescueTimeIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncWeatherIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncDropboxIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncNextcloudIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncWithingsIfNeeded: vi.fn().mockResolvedValue(undefined),
  syncWahooIfNeeded: vi.fn().mockResolvedValue(undefined),
  ...overrides,
})

describe('runScheduledSyncs', () => {
  it('asks every provider for every user, one Garmin call per data type', async () => {
    const sync = makeSync()
    const remindGarminKey = vi.fn().mockResolvedValue(undefined)
    const keepGarminOAuthFresh = vi.fn().mockResolvedValue(undefined)
    const backfillGarminHistory = vi.fn().mockResolvedValue(undefined)
    const visited = await runScheduledSyncs({
      backfillGarminHistory,
      garminDataTypes: ['sleep', 'activities'],
      keepGarminOAuthFresh,
      listUsers: async () => ['alice', 'bob'],
      remindGarminKey,
      sync,
    })

    expect(visited).toBe(2)
    expect(sync.syncOuraIfNeeded).toHaveBeenCalledWith('alice', 'tags')
    expect(sync.syncOuraIfNeeded).toHaveBeenCalledWith('alice', 'sessions')
    expect(sync.syncOuraIfNeeded).toHaveBeenCalledWith('alice', 'heartRate')
    expect(sync.syncOuraHistoryIfNeeded).toHaveBeenCalledWith('alice')
    expect(sync.syncOuraHistoryIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncGarminIfNeeded).toHaveBeenCalledWith('bob', 'sleep')
    expect(sync.syncGarminIfNeeded).toHaveBeenCalledWith('bob', 'activities')
    expect(sync.syncGarminIfNeeded).toHaveBeenCalledTimes(4)
    expect(sync.syncGravlIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncHomeAssistantIfNeeded).toHaveBeenCalledWith('alice')
    expect(sync.syncHomeAssistantIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncWeatherIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncWeatherIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncDropboxIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncDropboxIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncNextcloudIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncNextcloudIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncWithingsIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncWahooIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncWahooIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncRescueTimeIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncLastFmIfNeeded).toHaveBeenCalledTimes(2)
    expect(sync.syncCalendarsIfNeeded).toHaveBeenCalledTimes(2)
    expect(remindGarminKey).toHaveBeenCalledTimes(2)
    expect(remindGarminKey).toHaveBeenCalledWith('alice')
    expect(remindGarminKey).toHaveBeenCalledWith('bob')
    expect(keepGarminOAuthFresh).toHaveBeenCalledTimes(2)
    expect(keepGarminOAuthFresh).toHaveBeenCalledWith('alice')
    expect(keepGarminOAuthFresh).toHaveBeenCalledWith('bob')
    expect(backfillGarminHistory).toHaveBeenCalledTimes(2)
    expect(backfillGarminHistory).toHaveBeenCalledWith('alice')
    expect(backfillGarminHistory).toHaveBeenCalledWith('bob')
  })

  it('a throwing Garmin OAuth upkeep does not stop the tick for other users', async () => {
    const sync = makeSync()
    const keepGarminOAuthFresh = vi.fn(async (user: string) => {
      if (user === 'alice') throw new Error('refresh failed')
    })
    const visited = await runScheduledSyncs({
      backfillGarminHistory: vi.fn().mockResolvedValue(undefined),
      garminDataTypes: [],
      keepGarminOAuthFresh,
      listUsers: async () => ['alice', 'bob'],
      remindGarminKey: vi.fn().mockResolvedValue(undefined),
      sync,
    })

    expect(visited).toBe(2)
    expect(keepGarminOAuthFresh).toHaveBeenCalledTimes(2)
    expect(auditError).toHaveBeenCalledWith('alice', 'sync', expect.any(String), {
      error: 'Error: refresh failed',
    })
    expect(sync.syncCalendarsIfNeeded).toHaveBeenCalledWith('bob')
  })

  it('a throwing Garmin key reminder does not stop the tick for other users', async () => {
    const sync = makeSync()
    const remindGarminKey = vi.fn(async (user: string) => {
      if (user === 'alice') throw new Error('reminder failed')
    })
    const visited = await runScheduledSyncs({
      backfillGarminHistory: vi.fn().mockResolvedValue(undefined),
      garminDataTypes: [],
      keepGarminOAuthFresh: vi.fn().mockResolvedValue(undefined),
      listUsers: async () => ['alice', 'bob'],
      remindGarminKey,
      sync,
    })

    expect(visited).toBe(2)
    expect(remindGarminKey).toHaveBeenCalledTimes(2)
    expect(auditError).toHaveBeenCalledWith('alice', 'sync', expect.any(String), {
      error: 'Error: reminder failed',
    })
    expect(sync.syncCalendarsIfNeeded).toHaveBeenCalledWith('bob')
  })

  it('audits a user whose tick throws and carries on with the next user', async () => {
    const sync = makeSync({
      syncGravlIfNeeded: vi.fn(async (user: string) => {
        if (user === 'alice') throw new Error('boom')
      }),
    })
    const visited = await runScheduledSyncs({
      backfillGarminHistory: vi.fn().mockResolvedValue(undefined),
      garminDataTypes: [],
      keepGarminOAuthFresh: vi.fn().mockResolvedValue(undefined),
      listUsers: async () => ['alice', 'bob'],
      remindGarminKey: vi.fn().mockResolvedValue(undefined),
      sync,
    })

    expect(visited).toBe(2)
    expect(auditError).toHaveBeenCalledWith('alice', 'sync', expect.any(String), { error: 'Error: boom' })
    expect(sync.syncLastFmIfNeeded).toHaveBeenCalledWith('bob')
    expect(sync.syncLastFmIfNeeded).not.toHaveBeenCalledWith('alice')
  })

  it('is a no-op with no users', async () => {
    const sync = makeSync()
    expect(
      await runScheduledSyncs({
        backfillGarminHistory: vi.fn(),
        garminDataTypes: [],
        keepGarminOAuthFresh: vi.fn(),
        listUsers: async () => [],
        remindGarminKey: vi.fn(),
        sync,
      }),
    ).toBe(0)
    expect(sync.syncOuraIfNeeded).not.toHaveBeenCalled()
  })
})
