/**
 * Limits for values that cannot be true, applied where Health Connect and Health Bridge bring data in (#1723).
 * Mirrored in docs/health-connect.md#plausibility-limits.
 */
export type PlausibilityKind = 'sleep_stages' | 'hrv_rmssd' | 'hrv_sdnn'

export const PLAUSIBILITY_LIMITS = {
  hrv_rmssd: { max_ms: 300, min_ms: 1 },
  hrv_sdnn: { max_ms: 300, min_ms: 1 },
  sleep_stages: { max_deep_share: 0.5, min_asleep_minutes: 180 },
} as const

/** `value` is milliseconds for HRV, or the deep share of asleep time (0–1) for sleep; `limit` is the bound crossed. */
export interface Implausible {
  kind: PlausibilityKind
  value: number
  limit: number
}

export interface Rejection extends Implausible {
  origin: string
  time: Date
}

export const judgeHrv = (kind: 'hrv_rmssd' | 'hrv_sdnn', ms: number): Implausible | null => {
  if (!Number.isFinite(ms)) return null
  const { max_ms, min_ms } = PLAUSIBILITY_LIMITS[kind]
  if (ms < min_ms) return { kind, limit: min_ms, value: ms }
  if (ms > max_ms) return { kind, limit: max_ms, value: ms }
  return null
}

export interface StageBreakdown {
  deep_ms: number
  asleep_ms: number
}

const STAGE_SLEEPING = 2
const STAGE_LIGHT = 4
const STAGE_DEEP = 5
const STAGE_REM = 6
const ASLEEP_STAGES = new Set([STAGE_SLEEPING, STAGE_LIGHT, STAGE_DEEP, STAGE_REM])
const SPLIT_STAGES = new Set([STAGE_LIGHT, STAGE_DEEP, STAGE_REM])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const entryDuration = (entry: Record<string, unknown>): number | null => {
  if (typeof entry.startTime !== 'string' || typeof entry.endTime !== 'string') return null
  const ms = new Date(entry.endTime).getTime() - new Date(entry.startTime).getTime()
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

/** Deep and asleep time of a Health Connect stage timeline, or null when nothing in it is asleep. */
export const breakdownOfTimeline = (stages: unknown): StageBreakdown | null => {
  if (!Array.isArray(stages)) return null
  let deep = 0
  let asleep = 0
  let found = false
  for (const entry of stages) {
    if (!isRecord(entry) || typeof entry.stage !== 'number' || !ASLEEP_STAGES.has(entry.stage)) continue
    const ms = entryDuration(entry)
    if (ms === null) continue
    found = true
    asleep += ms
    if (entry.stage === STAGE_DEEP) deep += ms
  }
  return found ? { asleep_ms: asleep, deep_ms: deep } : null
}

export const STAGE_TOTAL_KEYS = ['deep_sleep_seconds', 'light_sleep_seconds', 'rem_sleep_seconds'] as const

const finiteSeconds = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

/** Deep and asleep time from per-stage second totals (VeryFit's notes, #2229), or null without a deep total. */
export const breakdownOfTotals = (data: Record<string, unknown>): StageBreakdown | null => {
  const deep = data.deep_sleep_seconds
  if (typeof deep !== 'number' || !Number.isFinite(deep)) return null
  const asleep = STAGE_TOTAL_KEYS.reduce((sum, key) => sum + finiteSeconds(data[key]), 0)
  return { asleep_ms: asleep * 1000, deep_ms: finiteSeconds(deep) * 1000 }
}

export const judgeSleepStages = ({ asleep_ms, deep_ms }: StageBreakdown): Implausible | null => {
  const { max_deep_share, min_asleep_minutes } = PLAUSIBILITY_LIMITS.sleep_stages
  if (asleep_ms < min_asleep_minutes * 60_000) return null
  const share = deep_ms / asleep_ms
  return share > max_deep_share ? { kind: 'sleep_stages', limit: max_deep_share, value: share } : null
}

/** The timeline with its light, deep and REM entries turned into plain "sleeping", as a Fitbit night looks. */
export const withoutStageSplit = (stages: unknown[]): unknown[] =>
  stages.map((entry) =>
    isRecord(entry) && typeof entry.stage === 'number' && SPLIT_STAGES.has(entry.stage)
      ? { ...entry, stage: STAGE_SLEEPING }
      : entry,
  )
