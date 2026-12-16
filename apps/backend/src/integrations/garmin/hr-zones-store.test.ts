import type { HrZoneThresholds } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { UserSettings } from '../../db/types.ts'

import { type GarminHrZonesStoreDeps, storeGarminHrZonesWith } from './hr-zones-store.ts'

const stored: HrZoneThresholds = { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 }
const changed: HrZoneThresholds = { 1: 100, 2: 120, 3: 140, 4: 160, 5: 180 }

const fakeDeps = (settings: UserSettings | null) => {
  const deps = {
    getUserSettings: vi.fn(async () => settings),
    onFollowedZonesChanged: vi.fn(),
    upsertUserSettings: vi.fn(async () => ({}) as UserSettings),
  } satisfies GarminHrZonesStoreDeps
  return deps
}

describe('storeGarminHrZonesWith', () => {
  test('changed zones the user follows are stored and recompute the features once', async () => {
    const deps = fakeDeps({ garmin_hr_zones: stored, hr_zone_source: 'garmin' })
    await storeGarminHrZonesWith(deps)('u1', changed)
    expect(deps.upsertUserSettings).toHaveBeenCalledWith('u1', { garmin_hr_zones: changed })
    expect(deps.onFollowedZonesChanged).toHaveBeenCalledTimes(1)
    expect(deps.onFollowedZonesChanged).toHaveBeenCalledWith('u1')
  })

  test('unchanged zones write nothing and recompute nothing', async () => {
    const deps = fakeDeps({ garmin_hr_zones: stored, hr_zone_source: 'garmin' })
    await storeGarminHrZonesWith(deps)('u1', { ...stored })
    expect(deps.upsertUserSettings).not.toHaveBeenCalled()
    expect(deps.onFollowedZonesChanged).not.toHaveBeenCalled()
  })

  test('changed zones the user does not follow are stored without a recompute', async () => {
    const deps = fakeDeps({ garmin_hr_zones: stored })
    await storeGarminHrZonesWith(deps)('u1', changed)
    expect(deps.upsertUserSettings).toHaveBeenCalledWith('u1', { garmin_hr_zones: changed })
    expect(deps.onFollowedZonesChanged).not.toHaveBeenCalled()
  })

  test('first zones for a user without settings are stored without a recompute', async () => {
    const deps = fakeDeps(null)
    await storeGarminHrZonesWith(deps)('u1', changed)
    expect(deps.upsertUserSettings).toHaveBeenCalledWith('u1', { garmin_hr_zones: changed })
    expect(deps.onFollowedZonesChanged).not.toHaveBeenCalled()
  })
})
