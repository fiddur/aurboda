import { CHART_ALL_TIME_FALLBACK_DAYS, CHART_ALL_TIME_LOOKBACK_DAYS } from '@aurboda/api-spec'
import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { scoreChartPeriod } from '../../components/charts/scoreChart'
import {
  deleteScorecard,
  fetchCustomMetrics,
  fetchExerciseCatalogEntry,
  fetchMetricCatalog,
  fetchMetricTimeSeries,
  fetchMetricTimeSeriesWithSource,
  fetchScorecard,
  fetchScorecardTemplates,
  restoreScorecard,
  type ScorecardState,
  setScorecard,
} from '../../state/api'
import { metricDisplayName } from './editModel'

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
  const period = useMemo(() => scoreChartPeriod(days, new Date()), [days])
  return useQuery({
    placeholderData: keepPreviousData,
    meta: { kept_as: [...scorecardKeys.history, days] },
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
  const queryClient = useQueryClient()
  const invalidate = useInvalidateScorecard()
  return useMutation({
    mutationFn: setScorecard,
    onSuccess: async (scorecard) => {
      queryClient.setQueryData<ScorecardState>(scorecardKeys.all, { restorable: false, scorecard })
      await invalidate()
    },
  })
}

export const useDeleteScorecard = () => {
  const invalidate = useInvalidateScorecard()
  return useMutation({ mutationFn: deleteScorecard, onSuccess: invalidate })
}

export const useRestoreScorecard = () => {
  const invalidate = useInvalidateScorecard()
  return useMutation({ mutationFn: restoreScorecard, onSuccess: invalidate })
}

/** The catalogue name of each exercise key that resolves; a key that does not is left out. */
export const useExerciseNames = (keys: readonly string[]): Record<string, string> => {
  const results = useQueries({
    queries: keys.map((key) => ({
      queryFn: () => fetchExerciseCatalogEntry(key),
      queryKey: ['exercise-catalog-entry', key],
      retry: false,
      staleTime: 30 * 60 * 1000,
    })),
  })
  return Object.fromEntries(
    keys.flatMap((key, i) => {
      const name = results[i]?.data?.name
      return name ? [[key, name]] : []
    }),
  )
}

/** The data sources the metrics have samples from, read as the metric page reads them. */
export const useMetricSourcesSeen = (metrics: readonly string[]): { loading: boolean; sources: string[] } => {
  const results = useQueries({
    queries: metrics.map((metric) => ({
      queryFn: () => {
        const end = new Date()
        return fetchMetricTimeSeriesWithSource(
          metric,
          new Date(end.getTime() - CHART_ALL_TIME_FALLBACK_DAYS * 86400000),
          end,
        )
      },
      queryKey: ['metric-with-source', metric, CHART_ALL_TIME_LOOKBACK_DAYS],
      staleTime: FIVE_MIN,
    })),
  })
  return {
    loading: results.some((r) => r.isLoading),
    sources: [...new Set(results.flatMap((r) => (r.data ?? []).map((d) => d.source)))],
  }
}

/** A metric's name as the metric picker shows it, from the picker's own queries (so the cache is shared). */
export const useMetricName = (): ((metric: string) => string) => {
  const { data: customMetrics } = useQuery({
    queryFn: fetchCustomMetrics,
    queryKey: ['customMetrics'],
    staleTime: FIVE_MIN,
  })
  const { data: metricCatalog } = useQuery({
    queryFn: fetchMetricCatalog,
    queryKey: ['metricCatalog'],
    staleTime: 30 * 60 * 1000,
  })
  return (metric) => metricDisplayName(metric, customMetrics ?? [], metricCatalog?.entries ?? [])
}

export const useMetricCatalogEntries = () => {
  const { data } = useQuery({
    queryFn: fetchMetricCatalog,
    queryKey: ['metricCatalog'],
    staleTime: 30 * 60 * 1000,
  })
  return data?.entries ?? []
}
