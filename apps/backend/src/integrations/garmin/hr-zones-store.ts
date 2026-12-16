import type { HrZoneThresholds } from '@aurboda/api-spec'

import type { UserSettings } from '../../db/types.ts'

import { getUserSettings, upsertUserSettings } from '../../db/settings.ts'

export interface GarminHrZonesStoreDeps {
  getUserSettings: (user: string) => Promise<UserSettings | null>
  upsertUserSettings: (user: string, update: Partial<UserSettings>) => Promise<UserSettings>
  /** The activity features recompute a change of the effective zones calls for. */
  onFollowedZonesChanged: (user: string) => void
}

const sameZones = (a: HrZoneThresholds | undefined, b: HrZoneThresholds): boolean =>
  !!a && ([1, 2, 3, 4, 5] as const).every((zone) => a[zone] === b[zone])

/** Stores the zones Garmin reported; they are fetched on every sync, so an unchanged answer writes nothing. */
export const storeGarminHrZonesWith =
  (deps: GarminHrZonesStoreDeps) =>
  async (user: string, zones: HrZoneThresholds): Promise<void> => {
    const settings = await deps.getUserSettings(user)
    if (sameZones(settings?.garmin_hr_zones, zones)) return
    await deps.upsertUserSettings(user, { garmin_hr_zones: zones })
    if (settings?.hr_zone_source === 'garmin') deps.onFollowedZonesChanged(user)
  }

let followedZonesChanged: ((user: string) => void) | null = null

/** Set once the job queue is up; until then, and without one, a change of followed zones recomputes nothing. */
export const setGarminFollowedZonesChanged = (onChanged: ((user: string) => void) | null): void => {
  followedZonesChanged = onChanged
}

export const storeGarminHrZones = storeGarminHrZonesWith({
  getUserSettings: (user) => getUserSettings(user),
  onFollowedZonesChanged: (user) => followedZonesChanged?.(user),
  upsertUserSettings: (user, update) => upsertUserSettings(user, update),
})
