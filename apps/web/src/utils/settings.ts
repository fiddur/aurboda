import type { HrZoneThresholds, UpdateSettingsInput, UserSettingsResponse } from '../state/api'

import { defaultHrZoneThresholds } from './hrZones'

export const parseZoneValue = (value: string): number | null => {
  const numValue = parseInt(value, 10)
  return isNaN(numValue) ? null : numValue
}

export const updateZoneThreshold = (
  currentZones: HrZoneThresholds | null,
  zone: keyof HrZoneThresholds,
  value: number,
): HrZoneThresholds => {
  const baseZones = currentZones ?? defaultHrZoneThresholds
  return { ...baseZones, [zone]: value }
}

/**
 * Returns only the changed fields, or null if nothing changed
 */
export const computeSettingsUpdateParams = (
  formBirthDate: string,
  formHrZones: HrZoneThresholds | null,
  formRescueTimeKey: string,
  serverSettings: UserSettingsResponse | undefined,
): UpdateSettingsInput | null => {
  const params: UpdateSettingsInput = {}

  const serverBirthDate = serverSettings?.birth_date ?? ''
  if (formBirthDate !== serverBirthDate) {
    params.birth_date = formBirthDate || null
  }

  // Check hr_zone_start changes - treat null and undefined as equivalent
  const serverZones = serverSettings?.hr_zone_start ?? null
  if (JSON.stringify(formHrZones) !== JSON.stringify(serverZones)) {
    params.hr_zone_start = formHrZones
  }

  const serverRescueTimeKey = serverSettings?.rescue_time_key ?? ''
  if (formRescueTimeKey !== serverRescueTimeKey) {
    params.rescue_time_key = formRescueTimeKey || null
  }

  return Object.keys(params).length > 0 ? params : null
}

/**
 * Validate HR zone thresholds - zones must be in ascending order
 */
export const validateHrZoneThresholds = (zones: HrZoneThresholds): { valid: boolean; error?: string } => {
  const values = [zones[1], zones[2], zones[3], zones[4], zones[5]]

  for (let i = 0; i < values.length; i++) {
    const val = values[i]
    if (val < 40 || val > 220) {
      return { error: `Zone ${i + 1} must be between 40 and 220 bpm`, valid: false }
    }
  }

  for (let i = 1; i < values.length; i++) {
    if (values[i] <= values[i - 1]) {
      return { error: `Zone ${i + 2} must be greater than Zone ${i + 1}`, valid: false }
    }
  }

  return { valid: true }
}

export type HrZoneSourceValue = 'aurboda' | 'garmin'

/**
 * The "Zones from" choices: offered only once Garmin has reported zones, or while Garmin is the chosen source (so it
 * can be switched back). An empty list hides the choice.
 */
export const hrZoneSourceOptions = (
  settings: Pick<UserSettingsResponse, 'garmin_hr_zones' | 'hr_zone_source'> | undefined,
): { label: string; value: HrZoneSourceValue }[] =>
  settings?.garmin_hr_zones || settings?.hr_zone_source === 'garmin'
    ? [
        { label: 'Aurboda (your own, else from your birth date)', value: 'aurboda' },
        { label: 'Garmin', value: 'garmin' },
      ]
    : []

export const selectedHrZoneSource = (
  settings: Pick<UserSettingsResponse, 'hr_zone_source'> | undefined,
): HrZoneSourceValue => (settings?.hr_zone_source === 'garmin' ? 'garmin' : 'aurboda')

/** Whether the effective zones are Garmin's; the zone inputs are then read-only and show them. */
export const followsGarminZones = (
  settings: Pick<UserSettingsResponse, 'hr_zone_start_source'> | undefined,
): boolean => settings?.hr_zone_start_source === 'garmin'

/** The zones the inputs show: the effective ones while Garmin's are followed, else the form's. */
export const displayedHrZones = (
  settings: Pick<UserSettingsResponse, 'hr_zone_start' | 'hr_zone_start_source'> | undefined,
  formZones: HrZoneThresholds | null,
): HrZoneThresholds =>
  (followsGarminZones(settings) ? settings?.hr_zone_start : formZones) ?? defaultHrZoneThresholds

/** What saving a "Zones from" choice sends. */
export const hrZoneSourceUpdate = (value: HrZoneSourceValue): UpdateSettingsInput => ({
  hr_zone_source: value === 'garmin' ? 'garmin' : null,
})

/** The line under the zone inputs, from where the effective zones come from. */
export const hrZoneSourceHint = (
  source: UserSettingsResponse['hr_zone_start_source'] | undefined,
): string => {
  switch (source) {
    case 'garmin':
      return 'Following the zones Garmin reports. Your own zones are kept for when you switch back.'
    case 'custom':
      return 'Using your own thresholds. Reset to defaults goes back to age-based ones (from your birth date) or the default.'
    case 'age_based':
      return 'Using age-based thresholds from your birth date.'
    default:
      return 'Using default thresholds. Set a birth date for age-based ones.'
  }
}

/** The sleep need shown in hours, e.g. 450 → "7.5". */
export const sleepNeedHours = (minutes: number): string => String(Math.round((minutes / 60) * 100) / 100)

/** Minutes for a sleep need typed in hours: null for an empty field (the default), undefined outside 3–12 hours. */
export const sleepNeedMinutesFromHours = (value: string): number | null | undefined => {
  const trimmed = value.trim().replace(',', '.')
  if (trimmed === '') return null
  const minutes = Math.round(Number(trimmed) * 60)
  return Number.isFinite(minutes) && minutes >= 180 && minutes <= 720 ? minutes : undefined
}
