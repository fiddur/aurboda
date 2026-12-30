import { getMetricBetter, type CustomMetricDefinition, type MetricBetter } from '@aurboda/api-spec'

import { underlyingMetric } from './metricHref'

export type TrendTone = 'better' | 'worse' | 'neutral'

export const trendTone = (value: number, better: MetricBetter): TrendTone => {
  if (value === 0 || better === 'neutral') return 'neutral'
  return value > 0 === (better === 'higher') ? 'better' : 'worse'
}

export const trendToneClass: Record<TrendTone, string> = {
  better: 'trend-positive',
  neutral: 'trend-neutral',
  worse: 'trend-negative',
}

export const trendArrow = (value: number): string => (value > 0 ? '↑' : value < 0 ? '↓' : '→')

/** What the colour says, in words: "12.0% lower, better". */
export const trendLabel = (
  value: number,
  tone: TrendTone,
  amount = `${Math.abs(value).toFixed(1)}%`,
): string => {
  const direction = value > 0 ? `${amount} higher` : value < 0 ? `${amount} lower` : 'unchanged'
  return tone === 'neutral' ? direction : `${direction}, ${tone}`
}

/** A widget's `trend_inverse: true` overrides the metric's own direction with "lower is better". */
export const widgetMetricBetter = (
  metric: string,
  customMetrics: CustomMetricDefinition[] = [],
  trendInverse?: boolean,
): MetricBetter => (trendInverse ? 'lower' : getMetricBetter(underlyingMetric(metric), customMetrics))
