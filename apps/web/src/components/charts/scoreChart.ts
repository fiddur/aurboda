import { endOfDay, startOfDay, subDays } from 'date-fns'

export const SCORE_CHART_PERIODS = [
  { label: '1 year', value: 365 },
  { label: '90 days', value: 90 },
  { label: '3 years', value: 1095 },
]

export interface ScoreChartPeriod {
  end: string
  start: string
  step_days: number
}

const stepDays = (days: number): number => {
  if (days <= 90) return 1
  return days <= 365 ? 7 : 14
}

export const scoreChartPeriod = (days: number, now: Date): ScoreChartPeriod => ({
  end: endOfDay(now).toISOString(),
  start: startOfDay(subDays(now, days)).toISOString(),
  step_days: stepDays(days),
})
