import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { scoreChartPeriod } from '../../components/charts/scoreChart'
import { fetchStrengthScore, fetchStrengthScoreHistory } from '../../state/api'

const FIVE_MIN = 5 * 60 * 1000

export const useStrengthScore = (name: string, field: string) =>
  useQuery({
    queryFn: () => fetchStrengthScore(name, field),
    queryKey: ['strength-score', name, field],
    staleTime: FIVE_MIN,
  })

export const useStrengthScoreHistory = (name: string, field: string, days: number) => {
  const period = useMemo(() => scoreChartPeriod(days, new Date()), [days])
  return useQuery({
    placeholderData: keepPreviousData,
    meta: { kept_as: ['strength-score-history', name, field, days] },
    queryFn: () => fetchStrengthScoreHistory(name, { field, ...period }),
    queryKey: ['strength-score-history', name, field, period.start, period.end, period.step_days],
    staleTime: FIVE_MIN,
  })
}
