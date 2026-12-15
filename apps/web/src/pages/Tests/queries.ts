import type { AddTestRunBody, TestProtocol } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { addTestRun, deleteTestRun, fetchTestRuns, restoreTestRun } from '../../state/api'
import { auth } from '../../state/auth'

const TEST_RUNS_KEY = ['test-runs'] as const
const RECENT_LIMIT = 10

export const useTestRuns = (protocol: TestProtocol, { deleted = false }: { deleted?: boolean } = {}) =>
  useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: async () =>
      (await fetchTestRuns({ deleted, protocol, ...(deleted ? {} : { limit: RECENT_LIMIT }) })).test_runs,
    queryKey: [...TEST_RUNS_KEY, protocol, deleted],
  })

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
