import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import {
  deleteScorecard,
  fetchMetricTimeSeries,
  fetchScorecard,
  fetchScorecardTemplates,
  restoreScorecard,
  setScorecard,
} from '../../state/api'
import { strengthScorePeriod } from '../StrengthScore/strengthScoreView'

export const FITNESS_SCORE_METRIC = 'fitness_score'

const FIVE_MIN = 5 * 60 * 1000

export const scorecardKeys = {
  all: ['scorecard'] as const,
  history: ['metric-series', FITNESS_SCORE_METRIC] as const,
  templates: ['scorecard', 'templates'] as const,
}

export const useScorecard = () =>
  useQuery({ queryFn: fetchScorecard, queryKey: scorecardKeys.all, staleTime: FIVE_MIN })

export const useScorecardTemplates = () =>
  useQuery({
    queryFn: fetchScorecardTemplates,
    queryKey: scorecardKeys.templates,
    staleTime: 30 * 60 * 1000,
  })

export const useFitnessScoreHistory = (days: number) => {
  const period = useMemo(() => strengthScorePeriod(days, new Date()), [days])
  return useQuery({
    placeholderData: keepPreviousData,
    queryFn: async () =>
      (await fetchMetricTimeSeries(FITNESS_SCORE_METRIC, new Date(period.start), new Date(period.end))).map(
        ([time, value]) => ({ date: time.toISOString(), value }),
      ),
    queryKey: [...scorecardKeys.history, period.start, period.end],
    staleTime: FIVE_MIN,
  })
}

const useInvalidateScorecard = () => {
  const queryClient = useQueryClient()
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: scorecardKeys.all }),
      queryClient.invalidateQueries({ queryKey: scorecardKeys.history }),
    ])
  }
}

export const useSetScorecard = () => {
  const invalidate = useInvalidateScorecard()
  return useMutation({ mutationFn: setScorecard, onSuccess: invalidate })
}

export const useDeleteScorecard = () => {
  const invalidate = useInvalidateScorecard()
  return useMutation({ mutationFn: deleteScorecard, onSuccess: invalidate })
}

export const useRestoreScorecard = () => {
  const invalidate = useInvalidateScorecard()
  return useMutation({ mutationFn: restoreScorecard, onSuccess: invalidate })
}
