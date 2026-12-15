import type { HrZoneThresholds } from '@aurboda/api-spec'

import { getUserSettings, upsertUserSettings } from '../../db/settings.ts'

const sameZones = (a: HrZoneThresholds | undefined, b: HrZoneThresholds): boolean =>
  !!a && ([1, 2, 3, 4, 5] as const).every((zone) => a[zone] === b[zone])

/** Stores the zones Garmin reported; they are fetched on every sync, so an unchanged answer writes nothing. */
export const storeGarminHrZones = async (user: string, zones: HrZoneThresholds): Promise<void> => {
  if (sameZones((await getUserSettings(user))?.garmin_hr_zones, zones)) return
  await upsertUserSettings(user, { garmin_hr_zones: zones })
}
