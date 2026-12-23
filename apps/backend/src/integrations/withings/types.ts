/**
 * Withings Public API shapes (developer.withings.com). Every answer is HTTP 200 with a `status`: 0 is success,
 * anything else an error whose code says what went wrong.
 */

export interface WithingsAnswer<T> {
  status: number
  body?: T
  error?: string
}

export interface WithingsTokenBody {
  /** A number in some answers and a string in others. */
  userid: number | string
  access_token: string
  refresh_token: string
  scope?: string
  expires_in: number
  token_type?: string
}

export interface WithingsMeasure {
  value: number
  type: number
  /** The power of ten the value is scaled by: the real value is `value * 10^unit`. */
  unit: number
}

export interface WithingsMeasureGroup {
  grpid: number
  attrib?: number
  /** Unix seconds. */
  date: number
  created?: number
  modified?: number
  /** 1 is a real measurement, 2 a user objective. */
  category: number
  deviceid?: string | null
  measures: WithingsMeasure[]
}

export interface WithingsMeasureBody {
  measuregrps?: WithingsMeasureGroup[]
  more?: number | boolean
  offset?: number
  updatetime?: number
  timezone?: string
}

export interface WithingsNotifyProfile {
  appli: number
  callbackurl?: string | null
  comment?: string
  expires?: number
}

export interface WithingsNotifyListBody {
  profiles?: WithingsNotifyProfile[]
}

/** Either a date range or everything created or changed since `lastupdate`; all unix seconds. */
export type WithingsMeasureQuery = { startdate: number; enddate: number } | { lastupdate: number }
