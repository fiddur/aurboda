import type { TrendDisplayPeriod, TrendHistoryPoint, TrendMissingDays } from '@aurboda/api-spec'

/**
 * Natural log of 2, used for EMA decay calculation.
 * exp(-LN2 * days / halfLife) gives weight that drops to 50% after halfLife days.
 */
export const LN2 = 0.693147

/**
 * The summed EMA weight of a display period's days. A zero-filled series divides by at least this, so until it is
 * one period old the days before its first sample are counted as zeros: a lone first session then reads as itself per
 * period, not as that day's amount scaled up to a period. Beyond the first period the floor has no effect.
 */
export const firstPeriodWeight = (halfLifeDays: number, periodDays: number): number =>
  Array.from({ length: Math.max(1, periodDays) }, (_, k) => Math.exp((-LN2 * k) / halfLifeDays)).reduce(
    (a, b) => a + b,
    0,
  )

/**
 * Days of warm-up before the lookback: three half-lives, and at least a display period less a day so the oldest
 * displayed point of a series older than the window weighs a full period and `firstPeriodWeight` only ever bites at a
 * series' real start.
 */
export const warmupLength = (halfLifeDays: number, periodDays: number): number =>
  Math.max(3 * halfLifeDays, periodDays - 1)

const DAY_MS = 86_400_000

export interface EmaOptions {
  /** The index in `days` of the first day to return a point for. */
  displayStartIdx?: number
  /** Days before this one are not part of the series: they have no weight and no point. */
  firstDay?: string
  /** What a day without a value is: a zero, or not measured and so left out of the average. */
  missing?: TrendMissingDays
  /** Days that are left out when they have no value, also with `missing: 'zero'`. */
  skippedDays?: ReadonlySet<string>
}

/**
 * The EMA over `days`, by the same formula as the SQL trends: for each day, multiplier * sum(value_i * weight_i) /
 * sum(weight_i), with weight_i = exp(-LN2 * daysAgo / halfLife) over at most the 90 days ending that day. Zero-filled,
 * the divisor is at least `firstPeriodWeight`. A day with nothing to average has no point.
 */
export const computeEma = (
  dailyValues: ReadonlyMap<string, number>,
  days: string[],
  halfLifeDays: number,
  multiplier: number,
  { displayStartIdx = 0, firstDay = days[0], missing = 'zero', skippedDays }: EmaOptions = {},
): TrendHistoryPoint[] => {
  const firstIdx = days.findIndex((day) => day >= firstDay)
  if (firstIdx === -1) return []
  const floor = missing === 'zero' ? firstPeriodWeight(halfLifeDays, multiplier) : 0
  const valueOf = (day: string): number | undefined =>
    dailyValues.get(day) ?? (missing === 'skip' || skippedDays?.has(day) ? undefined : 0)
  const history: TrendHistoryPoint[] = []

  for (let i = Math.max(firstIdx, displayStartIdx); i < days.length; i++) {
    let weightedSum = 0
    let weightSum = 0
    const currentDay = Date.parse(days[i])

    for (let j = i; j >= firstIdx && i - j < 90; j--) {
      const value = valueOf(days[j])
      if (value === undefined) continue
      const daysAgo = (currentDay - Date.parse(days[j])) / DAY_MS
      const weight = Math.exp((-LN2 * daysAgo) / halfLifeDays)
      weightedSum += value * weight
      weightSum += weight
    }

    if (weightSum > 0) {
      history.push({ date: days[i], value: (multiplier * weightedSum) / Math.max(weightSum, floor) })
    }
  }

  return history
}

export const displayUnits: Record<TrendDisplayPeriod, string> = {
  daily: 'per day',
  monthly: 'per month',
  weekly: 'per week',
}
