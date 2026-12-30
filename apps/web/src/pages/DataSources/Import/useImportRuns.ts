import type { ArchiveImportRun, ArchiveImportSource } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'

import { fetchArchiveImports } from '../../../state/api'
import { runsInThisTab } from './runsInThisTab'
import { isRunning } from './runSummary'

const RUNNING_REFETCH_MS = 4000

/** The latest imports, newest first, loaded again every few seconds while one of them is running. */
export const useImportRuns = (
  query: { limit: number; source?: ArchiveImportSource },
  enabled = true,
): { loadedAt: Date; runs: ArchiveImportRun[] } => {
  const { data = [], dataUpdatedAt } = useQuery({
    enabled,
    queryFn: () => fetchArchiveImports(query),
    queryKey: ['archiveImports', query.source ?? 'all'],
    refetchInterval: ({ state }) =>
      state.data?.some((run) => isRunning(run, new Date(state.dataUpdatedAt), runsInThisTab.value))
        ? RUNNING_REFETCH_MS
        : false,
    refetchOnMount: 'always',
  })
  return { loadedAt: new Date(dataUpdatedAt), runs: data }
}
