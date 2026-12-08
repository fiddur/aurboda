import { IMPACT_EXTRA_COLORS } from '../../theme'

export type ImpactMetric = 'hrv' | 'hr' | 'stress'

export const IMPACT_METRICS: readonly ImpactMetric[] = ['hrv', 'hr', 'stress']

/** An extra metric drawn beside the three, labelled for the legend and summary. */
export interface ImpactExtra {
  metric: string
  label: string
}

/** Line colours for the extras in the order they are ticked; distinct from HRV green, HR red and stress orange. */
export const extraMetricColor = (index: number): string =>
  IMPACT_EXTRA_COLORS[index % IMPACT_EXTRA_COLORS.length]

export type ImpactAxisSide = 'left' | 'right' | 'outer-right'

/** HRV keeps the left axis and heart rate the right; stress takes whichever is free, else a second right axis. */
export const impactAxisSides = (
  drawn: readonly ImpactMetric[],
): Partial<Record<ImpactMetric, ImpactAxisSide>> => {
  const hrv = drawn.includes('hrv')
  const hr = drawn.includes('hr')
  return {
    ...(hrv ? { hrv: 'left' } : {}),
    ...(hr ? { hr: 'right' } : {}),
    ...(drawn.includes('stress') ? { stress: !hrv ? 'left' : !hr ? 'right' : 'outer-right' } : {}),
  }
}
