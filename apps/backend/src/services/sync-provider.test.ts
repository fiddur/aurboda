import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import * as dbIndex from '../db/index.ts'

// Partial mock: keep the real exports (other sync integrations reference them
// at module load) and override only what the providers read.
vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof dbIndex>()),
  getAllSyncStates: vi.fn(),
  getOAuthToken: vi.fn(),
  getSyncState: vi.fn(),
}))

vi.mock('./settings.ts', () => ({
  getSettings: vi.fn(),
}))

vi.mock('./audit-log.ts', () => ({
  auditError: vi.fn(),
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
}))

vi.mock('../integrations/lastfm/sync.ts', () => ({
  DEFAULT_SYNC_HISTORY_DAYS: 30,
  syncLastFmData: vi.fn(),
}))

vi.mock('../integrations/garmin/sync.ts', () => {
  const syncGarminDataType = vi.fn()
  return {
    hasGarminConnection: vi.fn().mockResolvedValue(true),
    isRateLimited: vi.fn().mockReturnValue(false),
    syncGarminDataType,
    // Stands in for the real one (tested in sync.test.ts): the push's types are left, the rest pulled.
    syncGarminDataTypeAutomatically: vi.fn(
      async (
        user: string,
        garmin: { pushDelivers: (user: string, dataType: string) => Promise<boolean> },
        dataType: string,
        options?: { onPull?: () => void },
      ) => {
        if (await garmin.pushDelivers(user, dataType)) {
          return { data_type: dataType, delivered_by_push: true, records_processed: 0, status: 'skipped' }
        }
        options?.onPull?.()
        return syncGarminDataType(user, garmin, dataType)
      },
    ),
  }
})

vi.mock('../integrations/oura/sync.ts', () => ({
  historyFailedLately: vi.fn().mockReturnValue(false),
  isRateLimited: vi.fn().mockReturnValue(false),
  nextOuraHistoryPass: vi.fn(),
  syncOuraDataType: vi.fn(),
}))

vi.mock('../integrations/rescuetime/sync.ts', () => ({
  isRateLimited: vi.fn().mockReturnValue(false),
  needsSync: vi.fn().mockReturnValue(true),
  syncRescueTimeData: vi.fn(),
}))

vi.mock('../integrations/gravl/sync.ts', () => ({
  DEFAULT_SYNC_HISTORY_DAYS: 90,
  isRateLimited: vi.fn().mockReturnValue(false),
  syncGravlWorkouts: vi.fn(),
}))

vi.mock('../integrations/ical/sync.ts', () => ({ syncAllCalendars: vi.fn() }))

vi.mock('../integrations/withings/sync.ts', () => ({
  isRateLimited: vi.fn().mockReturnValue(false),
  syncWithingsHistoryStep: vi.fn(),
  syncWithingsMeasurements: vi.fn(),
  WITHINGS_DATA_TYPE: 'measurements',
  WITHINGS_DEFAULT_INTERVAL_MINUTES: 60,
  WITHINGS_MIN_INTERVAL_MINUTES: 10,
}))

import type { GravlClient } from '../integrations/gravl/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'

import { hasGarminConnection, syncGarminDataType } from '../integrations/garmin/sync.ts'
import { syncGravlWorkouts } from '../integrations/gravl/sync.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { syncLastFmData } from '../integrations/lastfm/sync.ts'
import { historyFailedLately, nextOuraHistoryPass, syncOuraDataType } from '../integrations/oura/sync.ts'
import { syncRescueTimeData } from '../integrations/rescuetime/sync.ts'
import { syncWithingsHistoryStep, syncWithingsMeasurements } from '../integrations/withings/sync.ts'
import { auditError, auditInfo } from './audit-log.ts'
import { getSettings } from './settings.ts'
import { createSyncProvider, resolveSyncInterval } from './sync-provider.ts'

describe('createSyncProvider › syncLastFmIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({ lastfm_username: 'bob' } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
  })

  const build = (onActivitySynced = vi.fn()) => ({
    onActivitySynced,
    provider: createSyncProvider({ getLastFmApiKey: async () => 'api-key', onActivitySynced }),
  })

  test('triggers deduction over the synced window when new scrobbles arrived', async () => {
    vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 3, status: 'success' })
    const { onActivitySynced, provider } = build()

    await provider.syncLastFmIfNeeded('alice')

    expect(syncLastFmData).toHaveBeenCalledWith('alice', 'api-key', 'bob')
    expect(onActivitySynced).toHaveBeenCalledTimes(1)
    const [user, activityType, start, end] = onActivitySynced.mock.calls[0]
    expect(user).toBe('alice')
    expect(activityType).toBe('*') // evaluate all rules
    expect(start).toEqual(lastSync) // window starts at last_sync_time
    expect((end as Date).getTime()).toBeGreaterThan((start as Date).getTime())
  })

  test('does not trigger deduction when no new scrobbles were processed', async () => {
    vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 0, status: 'success' })
    const { onActivitySynced, provider } = build()

    await provider.syncLastFmIfNeeded('alice')

    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('does not trigger deduction when the sync failed', async () => {
    vi.mocked(syncLastFmData).mockResolvedValue({
      error: 'boom',
      scrobbles_processed: 0,
      status: 'error',
    })
    const { onActivitySynced, provider } = build()

    await provider.syncLastFmIfNeeded('alice')

    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('skips syncing entirely when synced within the threshold', async () => {
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: new Date() } as never)
    vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 5, status: 'success' })
    const { onActivitySynced, provider } = build()

    await provider.syncLastFmIfNeeded('alice')

    expect(syncLastFmData).not.toHaveBeenCalled()
    expect(onActivitySynced).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncGarminIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')
  const sourceFor = vi.fn()
  const pushDelivers = vi.fn()
  const garmin = { pushDelivers, sourceFor } as never

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(hasGarminConnection).mockResolvedValue(true)
    sourceFor.mockResolvedValue('session')
    pushDelivers.mockResolvedValue(false)
    vi.mocked(getSettings).mockResolvedValue({} as never) // no disabled data types
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
  })

  const build = () => {
    const onActivitySynced = vi.fn()
    return { onActivitySynced, provider: createSyncProvider({ garmin, onActivitySynced }) }
  }

  test('skips a user with no Garmin session without reading sync state, syncing or auditing', async () => {
    vi.mocked(hasGarminConnection).mockResolvedValue(false)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(hasGarminConnection).toHaveBeenCalledWith('alice')
    expect(dbIndex.getSyncState).not.toHaveBeenCalled()
    expect(syncGarminDataType).not.toHaveBeenCalled()
    expect(auditInfo).not.toHaveBeenCalled()
    expect(auditError).not.toHaveBeenCalled()
    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('skips a type no connection serves (stress with only a key) without auditing', async () => {
    sourceFor.mockResolvedValue(null)
    const { provider } = build()

    await provider.syncGarminIfNeeded('alice', 'stress')

    expect(sourceFor).toHaveBeenCalledWith('alice', 'stress')
    expect(dbIndex.getSyncState).not.toHaveBeenCalled()
    expect(syncGarminDataType).not.toHaveBeenCalled()
    expect(auditInfo).not.toHaveBeenCalled()
  })

  test('triggers deduction over the synced window after a successful sync with new records', async () => {
    vi.mocked(syncGarminDataType).mockResolvedValue({
      data_type: 'sleep',
      records_processed: 4,
      status: 'success',
    } as never)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(onActivitySynced).toHaveBeenCalledTimes(1)
    const [user, activityType, start] = onActivitySynced.mock.calls[0]
    expect(user).toBe('alice')
    expect(activityType).toBe('*')
    expect(start).toEqual(lastSync)
  })

  test('does not trigger deduction when no new records were processed', async () => {
    vi.mocked(syncGarminDataType).mockResolvedValue({
      data_type: 'sleep',
      records_processed: 0,
      status: 'success',
    } as never)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('does not trigger deduction when the sync errored', async () => {
    vi.mocked(syncGarminDataType).mockResolvedValue({
      data_type: 'sleep',
      records_processed: 0,
      status: 'error',
    } as never)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('covers the full backfill window on a first sync (no prior sync state)', async () => {
    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    vi.mocked(syncGarminDataType).mockResolvedValue({
      data_type: 'sleep',
      records_processed: 4,
      status: 'success',
    } as never)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(onActivitySynced).toHaveBeenCalledTimes(1)
    const [, , start, end] = onActivitySynced.mock.calls[0]
    const daysBack = ((end as Date).getTime() - (start as Date).getTime()) / 86_400_000
    expect(daysBack).toBeGreaterThan(89.5) // 90-day fallback, not the Last.fm 30
    expect(daysBack).toBeLessThan(90.5)
  })

  test('an undelivered type is pulled and audited as an auto-sync', async () => {
    vi.mocked(syncGarminDataType).mockResolvedValue({
      data_type: 'sleep',
      records_processed: 0,
      status: 'success',
    } as never)
    const { provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(pushDelivers).toHaveBeenCalledWith('alice', 'sleep')
    expect(syncGarminDataType).toHaveBeenCalledWith('alice', garmin, 'sleep')
    expect(auditInfo).toHaveBeenCalledWith('alice', 'sync', 'Auto-syncing Garmin sleep')
  })

  test('a type Connect with Garmin delivers is neither fetched nor audited, and triggers no deduction', async () => {
    pushDelivers.mockResolvedValue(true)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(syncGarminDataType).not.toHaveBeenCalled()
    expect(auditInfo).not.toHaveBeenCalled()
    expect(auditError).not.toHaveBeenCalled()
    expect(onActivitySynced).not.toHaveBeenCalled()
  })

  test('skips entirely when the data type is disabled', async () => {
    vi.mocked(getSettings).mockResolvedValue({ garmin_disabled_data_types: ['sleep'] } as never)
    const { onActivitySynced, provider } = build()

    await provider.syncGarminIfNeeded('alice', 'sleep')

    expect(syncGarminDataType).not.toHaveBeenCalled()
    expect(onActivitySynced).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncOuraIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')
  const oura = { getAccessToken: vi.fn().mockResolvedValue('token') } as never

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
    vi.mocked(dbIndex.getOAuthToken).mockResolvedValue({ access_token: 'token', provider: 'oura' })
  })

  test('skips a user with no Oura grant without syncing or auditing', async () => {
    vi.mocked(dbIndex.getOAuthToken).mockResolvedValue(null)
    const provider = createSyncProvider({ oura })

    await provider.syncOuraIfNeeded('alice', 'tags')

    expect(syncOuraDataType).not.toHaveBeenCalled()
    expect(auditError).not.toHaveBeenCalled()
    expect(auditInfo).not.toHaveBeenCalled()
  })

  test('leaves a data type alone whose history pass failed lately', async () => {
    vi.mocked(historyFailedLately).mockReturnValueOnce(true)
    const provider = createSyncProvider({ oura })

    await provider.syncOuraIfNeeded('alice', 'tags')

    expect(syncOuraDataType).not.toHaveBeenCalled()
  })

  test('triggers deduction over the synced window after a successful sync with new records', async () => {
    vi.mocked(syncOuraDataType).mockResolvedValue({ records_processed: 2, status: 'success' } as never)
    const onActivitySynced = vi.fn()
    const provider = createSyncProvider({ oura, onActivitySynced })

    await provider.syncOuraIfNeeded('alice', 'sessions')

    expect(onActivitySynced).toHaveBeenCalledWith('alice', '*', lastSync, expect.any(Date))
  })

  test('does not trigger deduction when no new records were processed', async () => {
    vi.mocked(syncOuraDataType).mockResolvedValue({ records_processed: 0, status: 'success' } as never)
    const onActivitySynced = vi.fn()
    const provider = createSyncProvider({ oura, onActivitySynced })

    await provider.syncOuraIfNeeded('alice', 'sessions')

    expect(onActivitySynced).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncOuraHistoryIfNeeded', () => {
  const oura = { getAccessToken: vi.fn().mockResolvedValue('token') } as never

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(dbIndex.getAllSyncStates).mockResolvedValue([])
    vi.mocked(dbIndex.getOAuthToken).mockResolvedValue({ access_token: 'token', provider: 'oura' })
  })

  test('runs the history pass that is due next', async () => {
    vi.mocked(nextOuraHistoryPass).mockReturnValue('dailyStress')
    const provider = createSyncProvider({ oura })

    await provider.syncOuraHistoryIfNeeded('alice')

    expect(syncOuraDataType).toHaveBeenCalledWith('alice', oura, 'dailyStress', 'token')
  })

  test('does nothing when no history pass is due, or without an Oura grant', async () => {
    vi.mocked(nextOuraHistoryPass).mockReturnValue(null)
    await createSyncProvider({ oura }).syncOuraHistoryIfNeeded('alice')

    vi.mocked(nextOuraHistoryPass).mockReturnValue('sleep')
    vi.mocked(dbIndex.getOAuthToken).mockResolvedValue(null)
    await createSyncProvider({ oura }).syncOuraHistoryIfNeeded('alice')

    expect(syncOuraDataType).not.toHaveBeenCalled()
    expect(auditError).not.toHaveBeenCalled()
  })

  test('audits a failure and does not reject', async () => {
    vi.mocked(nextOuraHistoryPass).mockReturnValue('sleep')
    vi.mocked(syncOuraDataType).mockRejectedValueOnce(new Error('boom'))

    await expect(createSyncProvider({ oura }).syncOuraHistoryIfNeeded('alice')).resolves.toBeUndefined()

    expect(auditError).toHaveBeenCalledWith('alice', 'sync', 'Failed to import Oura history', {
      error: 'Error: boom',
    })
  })
})

describe('createSyncProvider › syncRescueTimeIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({ rescue_time_key: 'rt-key' } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
  })

  test('triggers deduction over the synced window after a successful sync with new records', async () => {
    vi.mocked(syncRescueTimeData).mockResolvedValue({ records_processed: 7, status: 'success' } as never)
    const onActivitySynced = vi.fn()
    const provider = createSyncProvider({ onActivitySynced })

    await provider.syncRescueTimeIfNeeded('alice')

    expect(onActivitySynced).toHaveBeenCalledWith('alice', '*', lastSync, expect.any(Date))
  })

  test('skips when no RescueTime key is configured', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(syncRescueTimeData).mockResolvedValue({ records_processed: 7, status: 'success' } as never)
    const onActivitySynced = vi.fn()
    const provider = createSyncProvider({ onActivitySynced })

    await provider.syncRescueTimeIfNeeded('alice')

    expect(syncRescueTimeData).not.toHaveBeenCalled()
    expect(onActivitySynced).not.toHaveBeenCalled()
  })
})

describe('resolveSyncInterval', () => {
  test('prefers the provider entry, then default, then the server fallback', () => {
    expect(resolveSyncInterval({ default: 60, gravl: 15 }, 'gravl', 30)).toBe(15)
    expect(resolveSyncInterval({ default: 60, gravl: 15 }, 'garmin', 30)).toBe(60)
    expect(resolveSyncInterval({}, 'garmin', 30)).toBe(30)
    expect(resolveSyncInterval(undefined, 'oura', 30)).toBe(30)
  })

  test('ignores non-positive values', () => {
    expect(resolveSyncInterval({ gravl: 0 }, 'gravl', 30)).toBe(30)
  })
})

describe('createSyncProvider › syncGravlIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')

  const gravl = (kind: 'oauth' | 'token' | null) =>
    ({ connectionKind: vi.fn().mockResolvedValue(kind) }) as unknown as GravlClient

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
    vi.mocked(syncGravlWorkouts).mockResolvedValue({
      activities_created: 0,
      activities_enriched: 2,
      status: 'success',
      workouts_processed: 2,
    })
  })

  test('syncs a connected user whose last sync is stale and fires deduction over the window', async () => {
    const onActivitySynced = vi.fn()
    const client = gravl('token')
    const provider = createSyncProvider({ gravl: client, onActivitySynced })

    await provider.syncGravlIfNeeded('alice')

    expect(syncGravlWorkouts).toHaveBeenCalledWith('alice', client)
    expect(onActivitySynced).toHaveBeenCalledWith('alice', '*', lastSync, expect.any(Date))
  })

  test('does nothing for a user without a Gravl connection', async () => {
    const provider = createSyncProvider({ gravl: gravl(null) })
    await provider.syncGravlIfNeeded('alice')
    expect(syncGravlWorkouts).not.toHaveBeenCalled()
  })

  test('honours the user’s own interval over the server threshold', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:20:00Z'))
    vi.mocked(getSettings).mockResolvedValue({ sync_intervals: { gravl: 60 } } as never)
    const provider = createSyncProvider({ gravl: gravl('oauth'), recheckMs: 0, syncThresholdMinutes: 10 })

    await provider.syncGravlIfNeeded('alice')
    expect(syncGravlWorkouts).not.toHaveBeenCalled()

    vi.mocked(getSettings).mockResolvedValue({ sync_intervals: { default: 15 } } as never)
    await provider.syncGravlIfNeeded('alice')
    expect(syncGravlWorkouts).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  test('skips when the gravl integration is not configured', async () => {
    const provider = createSyncProvider({})
    await provider.syncGravlIfNeeded('alice')
    expect(syncGravlWorkouts).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncWithingsIfNeeded', () => {
  const lastSync = new Date('2026-06-01T00:00:00Z')
  const weighIn = new Date('2026-05-31T07:00:00Z')

  const withings = (connected: boolean) =>
    ({
      ensurePush: vi.fn().mockResolvedValue(undefined),
      isConnected: vi.fn().mockResolvedValue(connected),
    }) as unknown as WithingsClient

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: lastSync } as never)
    vi.mocked(syncWithingsMeasurements).mockResolvedValue({
      groups_processed: 2,
      points_written: 3,
      status: 'success',
      written: { from: weighIn, to: weighIn },
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('checks push and syncs a stale connected user, firing downstream work over what it wrote', async () => {
    const onActivitySynced = vi.fn()
    const client = withings(true)
    await createSyncProvider({ onActivitySynced, withings: client }).syncWithingsIfNeeded('alice')

    expect(client.ensurePush).toHaveBeenCalledWith('alice')
    expect(syncWithingsMeasurements).toHaveBeenCalledWith('alice', client, {})
    expect(onActivitySynced).toHaveBeenCalledWith('alice', '*', weighIn, weighIn)
    expect(syncWithingsHistoryStep).not.toHaveBeenCalled()
  })

  test('does nothing for a user without a Withings connection', async () => {
    const client = withings(false)
    await createSyncProvider({ withings: client }).syncWithingsIfNeeded('alice')
    expect(client.ensurePush).not.toHaveBeenCalled()
    expect(syncWithingsMeasurements).not.toHaveBeenCalled()
  })

  test('takes a history step instead of syncing within the interval, which never drops under 10 minutes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:05:00Z'))
    vi.mocked(getSettings).mockResolvedValue({ sync_intervals: { withings: 1 } } as never)
    const client = withings(true)
    await createSyncProvider({ recheckMs: 0, withings: client }).syncWithingsIfNeeded('alice')

    expect(syncWithingsMeasurements).not.toHaveBeenCalled()
    expect(syncWithingsHistoryStep).toHaveBeenCalledWith('alice', client)
  })

  test('skips when the withings integration is not configured', async () => {
    await createSyncProvider({}).syncWithingsIfNeeded('alice')
    expect(syncWithingsMeasurements).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncHomeAssistantIfNeeded', () => {
  const configured = {
    home_assistant_entity_id: 'device_tracker.pixel_8',
    home_assistant_token: 'token',
    home_assistant_url: 'https://ha.example.org',
  }
  const result = {
    locations_fetched: 0,
    locations_inserted: 0,
    locations_superseded: 0,
    status: 'success' as const,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:20:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('does nothing for a user without all three settings', async () => {
    vi.mocked(getSettings).mockResolvedValue({ ...configured, home_assistant_token: undefined } as never)
    const syncHomeAssistant = vi.fn().mockResolvedValue(result)
    await createSyncProvider({ syncHomeAssistant }).syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).not.toHaveBeenCalled()
  })

  test('does nothing within the 10-minute default interval', async () => {
    vi.mocked(getSettings).mockResolvedValue(configured as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T00:15:00Z'),
    } as never)
    const syncHomeAssistant = vi.fn().mockResolvedValue(result)
    await createSyncProvider({ syncHomeAssistant, syncThresholdMinutes: 1 }).syncHomeAssistantIfNeeded(
      'alice',
    )
    expect(syncHomeAssistant).not.toHaveBeenCalled()
  })

  test('syncs when the last sync is older than the interval, or never happened', async () => {
    vi.mocked(getSettings).mockResolvedValue(configured as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T00:05:00Z'),
    } as never)
    const syncHomeAssistant = vi.fn().mockResolvedValue(result)
    const provider = createSyncProvider({ recheckMs: 0, syncHomeAssistant })
    await provider.syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).toHaveBeenCalledWith('alice')

    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    await provider.syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).toHaveBeenCalledTimes(2)
  })

  test('leaves a failing server alone until its retry_after has passed', async () => {
    vi.mocked(getSettings).mockResolvedValue(configured as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      retry_after: new Date('2026-06-01T00:25:00Z'),
      status: 'error',
    } as never)
    const syncHomeAssistant = vi.fn().mockResolvedValue(result)
    const provider = createSyncProvider({ recheckMs: 0, syncHomeAssistant })
    await provider.syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).not.toHaveBeenCalled()

    vi.setSystemTime(new Date('2026-06-01T00:26:00Z'))
    await provider.syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).toHaveBeenCalledTimes(1)
  })

  test('honours the user’s own home_assistant interval', async () => {
    vi.mocked(getSettings).mockResolvedValue({
      ...configured,
      sync_intervals: { home_assistant: 30 },
    } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T00:05:00Z'),
    } as never)
    const syncHomeAssistant = vi.fn().mockResolvedValue(result)
    await createSyncProvider({ syncHomeAssistant }).syncHomeAssistantIfNeeded('alice')
    expect(syncHomeAssistant).not.toHaveBeenCalled()
  })

  test('skips when the integration is not wired', async () => {
    vi.mocked(getSettings).mockResolvedValue(configured as never)
    await expect(createSyncProvider({}).syncHomeAssistantIfNeeded('alice')).resolves.toBeUndefined()
    expect(getSettings).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncWeatherIfNeeded', () => {
  const result = { cells: 0, cells_deferred: 0, hours_stored: 0, status: 'success' as const }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T06:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('does nothing while weather is not enabled', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as never)
    const syncWeather = vi.fn().mockResolvedValue(result)
    await createSyncProvider({ syncWeather }).syncWeatherIfNeeded('alice')
    expect(syncWeather).not.toHaveBeenCalled()
  })

  test('does nothing within the 180-minute default interval', async () => {
    vi.mocked(getSettings).mockResolvedValue({ weather_enabled: true } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T03:30:00Z'),
    } as never)
    const syncWeather = vi.fn().mockResolvedValue(result)
    await createSyncProvider({ syncThresholdMinutes: 1, syncWeather }).syncWeatherIfNeeded('alice')
    expect(syncWeather).not.toHaveBeenCalled()
  })

  test('syncs when the last sync is older than the interval, or never happened', async () => {
    vi.mocked(getSettings).mockResolvedValue({ weather_enabled: true } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T02:59:00Z'),
    } as never)
    const syncWeather = vi.fn().mockResolvedValue(result)
    const provider = createSyncProvider({ recheckMs: 0, syncWeather })
    await provider.syncWeatherIfNeeded('alice')
    expect(syncWeather).toHaveBeenCalledWith('alice')

    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    await provider.syncWeatherIfNeeded('alice')
    expect(syncWeather).toHaveBeenCalledTimes(2)
  })

  test('honours the user’s own weather interval and a pending retry_after', async () => {
    vi.mocked(getSettings).mockResolvedValue({
      sync_intervals: { weather: 30 },
      weather_enabled: true,
    } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T05:00:00Z'),
      retry_after: new Date('2026-06-01T06:30:00Z'),
      status: 'error',
    } as never)
    const syncWeather = vi.fn().mockResolvedValue(result)
    const provider = createSyncProvider({ recheckMs: 0, syncWeather })
    await provider.syncWeatherIfNeeded('alice')
    expect(syncWeather).not.toHaveBeenCalled()

    vi.setSystemTime(new Date('2026-06-01T06:31:00Z'))
    await provider.syncWeatherIfNeeded('alice')
    expect(syncWeather).toHaveBeenCalledTimes(1)
  })

  test('skips when the integration is not wired', async () => {
    await expect(createSyncProvider({}).syncWeatherIfNeeded('alice')).resolves.toBeUndefined()
    expect(getSettings).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › recheck debounce', () => {
  const stale = new Date('2026-06-01T00:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getSettings).mockResolvedValue({ rescue_time_key: 'rt-key' } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({ last_sync_time: stale } as never)
    vi.mocked(syncRescueTimeData).mockResolvedValue({ records_processed: 0, status: 'success' } as never)
    vi.mocked(syncOuraDataType).mockResolvedValue({ records_processed: 0, status: 'success' } as never)
  })

  const build = (overrides: Parameters<typeof createSyncProvider>[0] = {}) => {
    const clock = { t: 1_000_000 }
    const provider = createSyncProvider({ now: () => clock.t, recheckMs: 60_000, ...overrides })
    return { clock, provider }
  }

  test('coalesces concurrent calls for the same key into one run', async () => {
    const { provider } = build()

    const first = provider.syncRescueTimeIfNeeded('alice')
    const second = provider.syncRescueTimeIfNeeded('alice')
    expect(second).toBe(first)
    await Promise.all([first, second])

    expect(getSettings).toHaveBeenCalledTimes(1)
    expect(syncRescueTimeData).toHaveBeenCalledTimes(1)
  })

  test('skips the DB entirely for a repeat call inside the window', async () => {
    const { clock, provider } = build()

    await provider.syncRescueTimeIfNeeded('alice')
    vi.clearAllMocks()
    clock.t += 59_999
    await provider.syncRescueTimeIfNeeded('alice')

    expect(getSettings).not.toHaveBeenCalled()
    expect(dbIndex.getSyncState).not.toHaveBeenCalled()
  })

  test('checks again once the window has passed', async () => {
    const { clock, provider } = build()

    await provider.syncRescueTimeIfNeeded('alice')
    clock.t += 60_000
    await provider.syncRescueTimeIfNeeded('alice')

    expect(getSettings).toHaveBeenCalledTimes(2)
  })

  test('keeps users and data types independent', async () => {
    const oura = { getAccessToken: vi.fn().mockResolvedValue('token') } as never
    const { provider } = build({ oura })

    await provider.syncOuraIfNeeded('alice', 'tags')
    await provider.syncOuraIfNeeded('alice', 'sessions')
    await provider.syncOuraIfNeeded('bob', 'tags')
    await provider.syncOuraIfNeeded('alice', 'tags')

    expect(syncOuraDataType).toHaveBeenCalledTimes(3)
    expect(vi.mocked(dbIndex.getSyncState).mock.calls.map(([user, , type]) => `${user}:${type}`)).toEqual([
      'alice:tags',
      'alice:sessions',
      'bob:tags',
    ])
  })

  test('an error still records the check and does not reject', async () => {
    vi.mocked(dbIndex.getSyncState).mockRejectedValue(new Error('db down'))
    const { clock, provider } = build()

    await expect(provider.syncRescueTimeIfNeeded('alice')).resolves.toBeUndefined()
    clock.t += 1_000
    await provider.syncRescueTimeIfNeeded('alice')

    expect(dbIndex.getSyncState).toHaveBeenCalledTimes(1)
  })
})

describe('createSyncProvider › syncDropboxIfNeeded', () => {
  const dropbox = (connected = true) => ({
    isConnected: vi.fn(async () => connected),
    syncNow: vi.fn(async () => null),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T06:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('does nothing while Dropbox is not connected', async () => {
    const client = dropbox(false)
    await createSyncProvider({ dropbox: client }).syncDropboxIfNeeded('alice')
    expect(client.syncNow).not.toHaveBeenCalled()
  })

  test('syncs when the last pass is older than the default interval, or never happened', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T05:29:00Z'),
    } as never)
    const client = dropbox()
    const provider = createSyncProvider({ dropbox: client, recheckMs: 0 })
    await provider.syncDropboxIfNeeded('alice')
    expect(client.syncNow).toHaveBeenCalledWith('alice')

    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    await provider.syncDropboxIfNeeded('alice')
    expect(client.syncNow).toHaveBeenCalledTimes(2)
    expect(dbIndex.getSyncState).toHaveBeenCalledWith('alice', 'dropbox', 'files')
  })

  test('waits out a Dropbox rate-limit hold', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      retry_after: new Date('2026-06-01T06:05:00Z'),
      status: 'rate_limited',
    } as never)
    const client = dropbox()
    await createSyncProvider({ dropbox: client, recheckMs: 0 }).syncDropboxIfNeeded('alice')
    expect(client.syncNow).not.toHaveBeenCalled()
  })

  test('honours the user’s own Dropbox interval', async () => {
    vi.mocked(getSettings).mockResolvedValue({ sync_intervals: { dropbox: 120 } } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T05:00:00Z'),
    } as never)
    const client = dropbox()
    await createSyncProvider({ dropbox: client, recheckMs: 0 }).syncDropboxIfNeeded('alice')
    expect(client.syncNow).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncNextcloudIfNeeded', () => {
  const nextcloud = (connected = true) => ({
    isConnected: vi.fn(async () => connected),
    syncNow: vi.fn(async () => null),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T06:00:00Z'))
    vi.mocked(getSettings).mockResolvedValue({} as never)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('does nothing while Nextcloud is not connected', async () => {
    const service = nextcloud(false)
    await createSyncProvider({ nextcloud: service }).syncNextcloudIfNeeded('alice')
    expect(service.syncNow).not.toHaveBeenCalled()
  })

  test.each([
    ['05:29', 1],
    ['05:31', 0],
  ])('with a last pass at %s it syncs %i times at the default interval', async (time, times) => {
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date(`2026-06-01T${time}:00Z`),
    } as never)
    const service = nextcloud()
    await createSyncProvider({ nextcloud: service }).syncNextcloudIfNeeded('alice')
    expect(service.syncNow).toHaveBeenCalledTimes(times)
    expect(dbIndex.getSyncState).toHaveBeenCalledWith('alice', 'nextcloud', 'calendars')
  })

  test.each(['calendars', 'contacts', 'files'])(
    'waits for a new sign-in once the %s were refused',
    async (refused) => {
      vi.mocked(dbIndex.getSyncState).mockImplementation(
        async (_user, _provider, dataType) =>
          ({
            auth_failed_at: dataType === refused ? new Date('2026-05-30T06:00:00Z') : undefined,
            last_sync_time: new Date('2026-05-29T06:00:00Z'),
          }) as never,
      )
      const service = nextcloud()
      await createSyncProvider({ nextcloud: service }).syncNextcloudIfNeeded('alice')
      expect(service.syncNow).not.toHaveBeenCalled()
    },
  )
})

describe('createSyncProvider › syncWahooIfNeeded', () => {
  const wahoo = (connected = true) => ({
    isConnected: vi.fn(async () => connected),
    syncNow: vi.fn(async () => null),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T06:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('does nothing while Wahoo is not connected', async () => {
    const client = wahoo(false)
    await createSyncProvider({ wahoo: client }).syncWahooIfNeeded('alice')
    expect(client.syncNow).not.toHaveBeenCalled()
  })

  test('syncs when the last pass is older than the default interval, or never happened', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T05:29:00Z'),
    } as never)
    const client = wahoo()
    const provider = createSyncProvider({ recheckMs: 0, wahoo: client })
    await provider.syncWahooIfNeeded('alice')
    expect(client.syncNow).toHaveBeenCalledWith('alice')

    vi.mocked(dbIndex.getSyncState).mockResolvedValue(null)
    await provider.syncWahooIfNeeded('alice')
    expect(client.syncNow).toHaveBeenCalledTimes(2)
    expect(dbIndex.getSyncState).toHaveBeenCalledWith('alice', 'wahoo', 'workouts')
  })

  test('honours the user’s own Wahoo interval', async () => {
    vi.mocked(getSettings).mockResolvedValue({ sync_intervals: { wahoo: 120 } } as never)
    vi.mocked(dbIndex.getSyncState).mockResolvedValue({
      last_sync_time: new Date('2026-06-01T05:00:00Z'),
    } as never)
    const client = wahoo()
    await createSyncProvider({ recheckMs: 0, wahoo: client }).syncWahooIfNeeded('alice')
    expect(client.syncNow).not.toHaveBeenCalled()
  })
})

describe('createSyncProvider › syncCalendarsIfNeeded', () => {
  const NOW = new Date('2026-06-01T12:00:00Z')
  const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000)
  const link = { name: 'Link', url: 'https://example.com/link.ics' }
  const signedIn = {
    name: 'Private',
    password: 'made-up',
    url: 'https://example.com/p.ics',
    username: 'alice',
  }
  const signedInByUrl = { name: 'Legacy', url: 'https://alice:made-up@example.com/l.ics' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const syncedNames = async (
    calendars: { name: string; url: string }[],
    states: object[],
    sync_intervals?: Record<string, number>,
  ): Promise<string[]> => {
    vi.mocked(getSettings).mockResolvedValue({ calendars, sync_intervals } as never)
    vi.mocked(dbIndex.getAllSyncStates).mockResolvedValue(states as never)
    await createSyncProvider({}).syncCalendarsIfNeeded('alice')
    const call = vi.mocked(syncAllCalendars).mock.lastCall
    return call ? call[1].filter(call[2]!.isDue!).map(({ name }) => name) : []
  }

  test('each calendar is due by its own last sync, one never synced at once', async () => {
    expect(
      await syncedNames(
        [link, signedIn, { ...link, name: 'New' }],
        [
          { data_type: 'Link', last_sync_time: minutes(-10), status: 'idle' },
          { data_type: 'Private', last_sync_time: minutes(-31), status: 'idle' },
        ],
      ),
    ).toEqual(['Private', 'New'])
    expect(vi.mocked(syncAllCalendars).mock.lastCall?.[2]).toMatchObject({ retryMinutes: 30 })
  })

  test('syncs nothing while every calendar is fresh or waits after a failure', async () => {
    expect(
      await syncedNames(
        [link, signedIn],
        [
          { data_type: 'Link', last_sync_time: minutes(-600), retry_after: minutes(1), status: 'error' },
          { data_type: 'Private', last_sync_time: minutes(-1), status: 'idle' },
        ],
      ),
    ).toEqual([])
    expect(syncAllCalendars).not.toHaveBeenCalled()
  })

  test('a failed calendar is tried again when its wait is over', async () => {
    const failed = { data_type: 'Link', last_sync_time: minutes(-600), status: 'error' }
    expect(await syncedNames([link], [{ ...failed, retry_after: minutes(0) }])).toEqual(['Link'])
  })

  test('a refused sign-in is left alone, a refused link without one is tried again', async () => {
    const refused = { auth_failed_at: minutes(-600), retry_after: minutes(-1), status: 'error' }
    expect(
      await syncedNames(
        [signedIn, signedInByUrl, link],
        ['Private', 'Legacy', 'Link'].map((data_type) => ({ ...refused, data_type })),
      ),
    ).toEqual(['Link'])
  })

  test('the user’s own interval decides how old is due and how long a failure waits', async () => {
    const states = [{ data_type: 'Link', last_sync_time: minutes(-90), status: 'idle' }]
    expect(await syncedNames([link], states, { calendar: 120 })).toEqual([])
    expect(await syncedNames([link], states, { calendar: 45 })).toEqual(['Link'])
    expect(vi.mocked(syncAllCalendars).mock.lastCall?.[2]).toMatchObject({ retryMinutes: 45 })
  })

  test('a failure waits at most an hour, however long the interval', async () => {
    expect(await syncedNames([link], [], { calendar: 1440 })).toEqual(['Link'])
    expect(vi.mocked(syncAllCalendars).mock.lastCall?.[2]).toMatchObject({ retryMinutes: 60 })
  })
})

describe('createSyncProvider › a refused key or token', () => {
  const NOW = new Date('2026-06-01T12:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.mocked(getSettings).mockResolvedValue({
      home_assistant_entity_id: 'person.alice',
      home_assistant_token: 'made-up',
      home_assistant_url: 'https://ha.example.com',
      lastfm_username: 'alice',
      rescue_time_key: 'made-up',
    } as never)
    vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 0, status: 'success' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const syncHomeAssistant = vi.fn()
  const provider = () =>
    createSyncProvider({
      getLastFmApiKey: async () => 'api-key',
      gravl: { connectionKind: vi.fn().mockResolvedValue('token') } as unknown as GravlClient,
      syncHomeAssistant,
    })

  test.each([
    ['syncGravlIfNeeded', syncGravlWorkouts],
    ['syncHomeAssistantIfNeeded', syncHomeAssistant],
    ['syncLastFmIfNeeded', syncLastFmData],
    ['syncRescueTimeIfNeeded', syncRescueTimeData],
  ] as const)('%s waits six hours after the refused try', async (method, sync) => {
    const triedAt = (iso: string) =>
      vi.mocked(dbIndex.getSyncState).mockResolvedValue({
        auth_failed_at: new Date('2026-05-20T00:00:00Z'),
        status: 'error',
        updated_at: new Date(iso),
      } as never)

    triedAt('2026-06-01T06:01:00Z')
    await provider()[method]('alice')
    expect(sync).not.toHaveBeenCalled()

    triedAt('2026-06-01T06:00:00Z')
    await provider()[method]('alice')
    expect(sync).toHaveBeenCalledTimes(1)
  })
})
