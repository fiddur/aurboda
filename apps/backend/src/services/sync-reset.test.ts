import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as dbIndex from '../db/index.ts'

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof dbIndex>()),
  clearNextcloudFilesSeen: vi.fn(async () => {}),
  resetContactAddressbookSync: vi.fn(async () => {}),
  resetNextcloudCalendarSync: vi.fn(async () => {}),
  resetSyncState: vi.fn(async () => {}),
  upsertSyncState: vi.fn(async () => {}),
}))

const {
  clearNextcloudFilesSeen,
  resetContactAddressbookSync,
  resetNextcloudCalendarSync,
  resetSyncState,
  upsertSyncState,
} = await import('../db/index.ts')
const { resetProviderSyncState } = await import('./sync-reset.ts')

const idle = (provider: string, data_type: string) => ({
  data_type,
  error_message: undefined,
  provider,
  retry_after: undefined,
  status: 'idle',
})

beforeEach(() => vi.clearAllMocks())

describe('resetProviderSyncState', () => {
  test('sets every Strava data type idle, keeping the last sync time, instead of deleting the rows', async () => {
    await resetProviderSyncState('alice', 'strava')

    expect(resetSyncState).not.toHaveBeenCalled()
    expect(upsertSyncState).toHaveBeenCalledWith('alice', idle('strava', 'activities'))
    expect(upsertSyncState).toHaveBeenCalledWith('alice', idle('strava', 'activity_details'))
  })

  test('sets one Strava data type idle', async () => {
    await resetProviderSyncState('alice', 'strava', 'activities')

    expect(upsertSyncState).toHaveBeenCalledTimes(1)
    expect(upsertSyncState).toHaveBeenCalledWith('alice', idle('strava', 'activities'))
  })

  test('sets Gravl idle, keeping the last sync time', async () => {
    await resetProviderSyncState('alice', 'gravl')

    expect(resetSyncState).not.toHaveBeenCalled()
    expect(upsertSyncState).toHaveBeenCalledWith('alice', idle('gravl', 'workouts'))
  })

  test.each(['oura', 'garmin'] as const)('forgets the %s state of one data type or all', async (provider) => {
    await resetProviderSyncState('alice', provider, 'sleep')
    await resetProviderSyncState('alice', provider)

    expect(resetSyncState).toHaveBeenNthCalledWith(1, 'alice', provider, 'sleep')
    expect(resetSyncState).toHaveBeenNthCalledWith(2, 'alice', provider, undefined)
    expect(upsertSyncState).not.toHaveBeenCalled()
  })

  test('forgets the Nextcloud state and what was read of each calendar, address book and file', async () => {
    await resetProviderSyncState('alice', 'nextcloud')

    expect(resetSyncState).toHaveBeenCalledWith('alice', 'nextcloud')
    expect(resetNextcloudCalendarSync).toHaveBeenCalledWith('alice')
    expect(resetContactAddressbookSync).toHaveBeenCalledWith('alice', 'nextcloud')
    expect(clearNextcloudFilesSeen).toHaveBeenCalledWith('alice')
  })

  test.each([
    ['home_assistant', 'home_assistant', 'locations'],
    ['weather', 'weather', 'hourly'],
  ] as const)('forgets the %s state of its one data type', async (provider, stored, dataType) => {
    await resetProviderSyncState('alice', provider)

    expect(resetSyncState).toHaveBeenCalledWith('alice', stored, dataType)
  })
})
