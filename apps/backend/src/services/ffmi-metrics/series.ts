import type { TimeSeriesPoint } from '../../db/types.ts'

import { dayEndInTz, dayKey } from '../day-keys.ts'

export type Sample = [Date, number]

export interface SourcedSample {
  source: string
  time: Date
  value: number
}

export interface FfmiInputs {
  /** Percent, 0 to 100 */
  body_fat: SourcedSample[]
  /** Metres */
  height: Sample[]
  /** Kilograms */
  lean_body_mass: SourcedSample[]
  /** Kilograms */
  weight: Sample[]
}

const WEIGHT_MAX_AGE_MS = 7 * 86_400_000
const REFERENCE_HEIGHT_M = 1.8
const NORMALIZATION_SLOPE = 6.1

const byTime = (series: Sample[]): Sample[] => series.toSorted((a, b) => a[0].getTime() - b[0].getTime())

const trusted = (series: SourcedSample[], ignored: ReadonlySet<string>): Sample[] =>
  byTime(series.filter((s) => !ignored.has(s.source)).map((s) => [s.time, s.value]))

const latestAtOrBefore = (sorted: Sample[], end: Date): Sample | undefined =>
  sorted.findLast(([time]) => time.getTime() <= end.getTime())

/** The sample nearest to `t` within [from, to]; on a tie the earlier one. */
const nearestWithin = (sorted: Sample[], t: Date, from: Date, to: Date): Sample | undefined => {
  let best: Sample | undefined
  for (const sample of sorted) {
    const time = sample[0].getTime()
    if (time < from.getTime() || time > to.getTime()) continue
    if (!best || Math.abs(time - t.getTime()) < Math.abs(best[0].getTime() - t.getTime())) best = sample
  }
  return best
}

const latestPerDay = (sorted: Sample[], tz: string): Map<string, Sample> =>
  new Map(sorted.map((sample) => [dayKey(sample[0], tz), sample]))

const round2 = (n: number): number => Math.round(n * 100) / 100

const fromBodyFat = (bodyFat: Sample | undefined, weights: Sample[], dayEnd: Date): Sample | undefined => {
  if (!bodyFat) return undefined
  const [t, bf] = bodyFat
  if (!Number.isFinite(bf) || bf < 0 || bf >= 100) return undefined
  const weight = nearestWithin(weights, t, new Date(t.getTime() - WEIGHT_MAX_AGE_MS), dayEnd)
  if (!weight) return undefined
  const w = weight[1]
  if (!Number.isFinite(w) || w <= 0) return undefined
  return [t, w * (1 - bf / 100)]
}

/**
 * One `ffmi` and one `ffmi_normalized` point per local day that has a usable fat-free mass and a height. Body fat and
 * lean body mass from `ignoredSources` are left out; weight and height count from every source.
 */
export const ffmiPoints = (
  inputs: FfmiInputs,
  tz: string,
  ignoredSources: readonly string[] = [],
): TimeSeriesPoint[] => {
  const heights = byTime(inputs.height)
  const earliestHeight = heights[0]
  if (!earliestHeight) return []
  const ignored = new Set(ignoredSources)
  const weights = byTime(inputs.weight)
  const bodyFatByDay = latestPerDay(trusted(inputs.body_fat, ignored), tz)
  const leanByDay = latestPerDay(trusted(inputs.lean_body_mass, ignored), tz)
  const days = [...new Set([...bodyFatByDay.keys(), ...leanByDay.keys()])].toSorted()

  const point = (metric: string, time: Date, value: number): TimeSeriesPoint => ({
    metric,
    source: 'aurboda',
    time,
    unit: 'kg/m²',
    value,
  })

  return days.flatMap((key) => {
    const dayEnd = dayEndInTz(key, tz)
    const ffmSample = fromBodyFat(bodyFatByDay.get(key), weights, dayEnd) ?? leanByDay.get(key)
    if (!ffmSample) return []
    const [time, ffm] = ffmSample
    const h = (latestAtOrBefore(heights, dayEnd) ?? earliestHeight)[1]
    if (!Number.isFinite(ffm) || ffm <= 0 || !Number.isFinite(h) || h <= 0) return []
    const ffmi = ffm / (h * h)
    const normalized = ffmi + NORMALIZATION_SLOPE * (REFERENCE_HEIGHT_M - h)
    if (!Number.isFinite(ffmi) || !Number.isFinite(normalized)) return []
    return [point('ffmi', time, round2(ffmi)), point('ffmi_normalized', time, round2(normalized))]
  })
}
