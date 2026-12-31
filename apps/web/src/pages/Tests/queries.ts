import type { AddTestRunBody, TestProtocol, TestRun } from '@aurboda/api-spec'

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { scoreChartPeriod } from '../../components/charts/scoreChart'
import {
  addTestRun,
  deleteTestRun,
  fetchMetricTimeSeries,
  fetchTestRuns,
  restoreTestRun,
} from '../../state/api'
import { auth } from '../../state/auth'
import { chartPoints } from './testRunView'

const TEST_RUNS_KEY = ['test-runs'] as const
const RECENT_LIMIT = 10

export type TestRunOf<P extends TestProtocol> = Extract<TestRun, { protocol: P }>

export const useTestRuns = <P extends TestProtocol>(
  protocol: P,
  { deleted = false }: { deleted?: boolean } = {},
) =>
  useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: async () =>
      (
        await fetchTestRuns({ deleted, protocol, ...(deleted ? {} : { limit: RECENT_LIMIT }) })
      ).test_runs.filter((run): run is TestRunOf<P> => run.protocol === protocol),
    queryKey: [...TEST_RUNS_KEY, protocol, deleted],
  })

export const useMetricSeries = (metric: string, days: number) => {
  const period = useMemo(() => scoreChartPeriod(days, new Date()), [days])
  return useQuery({
    enabled: Boolean(auth.value.token),
    placeholderData: keepPreviousData,
    meta: { kept_as: [...TEST_RUNS_KEY, 'chart', metric, days] },
    queryFn: async () =>
      chartPoints(await fetchMetricTimeSeries(metric, new Date(period.start), new Date(period.end))),
    queryKey: [...TEST_RUNS_KEY, 'chart', metric, period.start, period.end],
  })
}

const useRefresh = () => {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: TEST_RUNS_KEY }),
      queryClient.invalidateQueries({ queryKey: ['customMetrics'] }),
      queryClient.invalidateQueries({ queryKey: ['custom-metrics'] }),
    ])
}

export const useAddTestRun = () => {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (body: AddTestRunBody) => addTestRun(body), onSuccess: refresh })
}

export const useDeleteTestRun = () => {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (id: string) => deleteTestRun(id), onSettled: refresh })
}

export const useRestoreTestRun = () => {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (id: string) => restoreTestRun(id), onSettled: refresh })
}
