import type { FitActivity } from '../../integrations/garmin/fit.ts'

export interface ActivitySample {
  time: Date
  lat?: number
  lon?: number
  altitude?: number
  heart_rate?: number
  cadence?: number
  power?: number
  speed?: number
  temperature?: number
  distance?: number
}

export type ActivityFileFormat = 'fit' | 'gpx' | 'tcx'

export interface ParsedActivityFile {
  format: ActivityFileFormat
  sport?: string
  /** A FIT session's sub sport, e.g. `treadmill` or `indoorCycling`. */
  sub_sport?: string
  name?: string
  start_time: Date
  end_time: Date
  /** In time order. */
  samples: ActivitySample[]
  distance_meters?: number
  calories?: number
  fit?: FitActivity
}

export interface ReadActivityFileOptions {
  /** Whether a FIT file's result carries `fit`, which costs about as much to hand over as to decode. */
  keepFit?: boolean
  maxBytes?: number
}

/** `parseActivityFileBytes`, with `fit` left out unless asked for. */
export type ActivityFileReader = (
  raw: Uint8Array,
  fileName: string,
  options?: ReadActivityFileOptions,
) => Promise<ParsedActivityFile | null>
