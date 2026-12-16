import { type HrZoneThresholds, hrZoneThresholdsSchema } from '@aurboda/api-spec'

type Entry = Record<string, unknown>

const isEntry = (value: unknown): value is Entry =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const ZONES = [1, 2, 3, 4, 5] as const
const MIN_BPM = 40
const MAX_BPM = 220

const entriesOf = (data: unknown): Entry[] => {
  if (Array.isArray(data)) return data.filter(isEntry)
  if (!isEntry(data)) return []
  return Array.isArray(data.entries) ? data.entries.filter(isEntry) : [data]
}

const hasAllFloors = (entry: Entry): boolean =>
  ZONES.every((zone) => typeof entry[`zone${zone}Floor`] === 'number')

const isDefaultSport = (entry: Entry): boolean =>
  typeof entry.sport === 'string' && entry.sport.toUpperCase() === 'DEFAULT'

const pickEntry = (entries: Entry[]): Entry | undefined =>
  entries.find(isDefaultSport) ?? entries.find((entry) => entry.sport == null) ?? entries.find(hasAllFloors)

/**
 * The account-wide zones of Garmin's heart rate zones answer (the `DEFAULT` sport, else one without a sport, else the
 * first with every floor), each zone starting at its `zoneNFloor`; null when they are missing, not ascending or not
 * between 40 and 220 bpm. The answer's shape is unverified, so the array, `{ entries }` and a bare entry are all read.
 */
export const garminHrZoneThresholds = (data: unknown): HrZoneThresholds | null => {
  const entry = pickEntry(entriesOf(data))
  if (!entry || !hasAllFloors(entry)) return null
  const zones = Object.fromEntries(
    ZONES.map((zone) => [zone, Math.round(entry[`zone${zone}Floor`] as number)]),
  )
  if (Object.values(zones).some((bpm) => bpm < MIN_BPM || bpm > MAX_BPM)) return null
  const parsed = hrZoneThresholdsSchema.safeParse(zones)
  return parsed.success ? parsed.data : null
}
