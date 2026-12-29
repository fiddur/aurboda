import {
  displayPeriodMultipliers,
  hrZoneMetrics,
  metricDerivedFrom,
  type MetricType,
  type TrendDisplayPeriod,
  type TrendHistoryPoint,
  type TrendMissingDays,
} from '@aurboda/api-spec'

import { getFirstMetricDay, getHrZoneSecs, sourceFilterFor } from '../db/index.ts'
import { dayEndInTz, dayKey, dayKeysEndingAt, dayStartInTz } from './day-keys.ts'
import { type FlaggedWindow, flaggedDays, withoutFlagged } from './flagged-windows.ts'
import { getContextualHrv, getHrvContextForMetric } from './hrv-context.ts'
import { computeContextualHrvBuckets, MS_PER_DAY } from './queries/metrics.ts'
import { getEffectiveHrZones } from './settings.ts'
import { computeEma, warmupLength } from './trend-ema.ts'

type Aggregation = 'count' | 'mean' | 'sum'
type HrZoneDay = Awaited<ReturnType<typeof getHrZoneSecs>>[number]

/** Each day's seconds in the zone of `metric`, or its heart-rate samples for `count`. */
export const hrZoneDailyValues = (
  rows: HrZoneDay[],
  metric: string,
  aggregation: Aggregation,
  tz: string,
): Map<string, number> => {
  const zone = (hrZoneMetrics as readonly string[]).indexOf(metric) as keyof HrZoneDay['secs']
  return new Map(
    rows.flatMap(({ bucket_start, sample_count, secs }) =>
      bucket_start === null
        ? []
        : [[dayKey(bucket_start, tz), aggregation === 'count' ? sample_count : secs[zone]] as const],
    ),
  )
}

export const contextualHrvDailyValues = (
  samples: [Date, number][],
  metric: MetricType,
  aggregation: Aggregation,
  tz: string,
): Map<string, number> =>
  new Map(
    computeContextualHrvBuckets(samples, metric, MS_PER_DAY, new Date(0), tz).map((day) => [
      dayKey(day.bucket_start, tz),
      { count: day.count, mean: day.avg, sum: day.sum }[aggregation],
    ]),
  )

const dailyValues = async (
  user: string,
  metric: MetricType,
  aggregation: Aggregation,
  start: Date,
  end: Date,
  tz: string,
  flagged: FlaggedWindow[],
): Promise<Map<string, number>> => {
  const context = getHrvContextForMetric(metric)
  if (context) {
    const samples = await getContextualHrv(user, context, start, end)
    const { kept } = withoutFlagged(samples, ([time]) => time.getTime(), flagged)
    return contextualHrvDailyValues(kept, metric, aggregation, tz)
  }
  const { zones } = await getEffectiveHrZones(user)
  return hrZoneDailyValues(await getHrZoneSecs(user, start, end, zones, '1d', tz), metric, aggregation, tz)
}

/**
 * The trend of a metric that is worked out when it is read (`metricDerivedFrom`), by the rules of a stored metric's
 * trend. Zero-filled, it starts at the first day of the metric it comes from.
 */
export const calculateDerivedMetricTrend = async (
  user: string,
  metric: MetricType,
  halfLifeDays: number,
  lookbackDays: number,
  displayPeriod: TrendDisplayPeriod,
  aggregation: Aggregation,
  missingDays: TrendMissingDays,
  tz: string,
  anchorDay?: string,
  flagged: FlaggedWindow[] = [],
): Promise<{ currentValue: number; history: TrendHistoryPoint[] }> => {
  const source = metricDerivedFrom(metric) ?? metric
  const multiplier = aggregation === 'mean' ? 1 : displayPeriodMultipliers[displayPeriod]
  const lookback = Math.ceil(lookbackDays)
  const days = dayKeysEndingAt(
    anchorDay === undefined ? new Date() : dayStartInTz(anchorDay, tz),
    lookback + Math.ceil(warmupLength(halfLifeDays, multiplier)) + 1,
    tz,
  )
  const firstDay = await getFirstMetricDay(user, source, await sourceFilterFor(user, source), tz)
  if (firstDay === undefined) return { currentValue: 0, history: [] }

  const values = await dailyValues(
    user,
    metric,
    aggregation,
    dayStartInTz(days[0], tz),
    dayEndInTz(days[days.length - 1], tz),
    tz,
    flagged,
  )
  const history = computeEma(values, days, halfLifeDays, multiplier, {
    displayStartIdx: days.length - 1 - lookback,
    firstDay,
    missing: missingDays,
    skippedDays: flaggedDays(flagged, tz),
  })
  return { currentValue: history.at(-1)?.value ?? 0, history }
}
