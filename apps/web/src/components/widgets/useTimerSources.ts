import { useQuery } from '@tanstack/react-query'

import {
  fetchActivityTypeCatalog,
  fetchActivityTypeDefinitions,
  fetchRunningActivities,
} from '../../state/api'
import { RUNNING_QUERY_KEY } from '../RunningActivities/runningModel'

/**
 * What a timer needs known before it starts: the running ones, the user's types and the built-in ones. With
 * `fresh` the running list is asked for again on mount, and `ready` waits for that answer.
 */
export const useTimerSources = ({ fresh = false }: { fresh?: boolean } = {}) => {
  const running = useQuery({
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnMount: fresh ? 'always' : true,
    refetchOnWindowFocus: true,
  })
  const defs = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const catalog = useQuery({
    queryFn: fetchActivityTypeCatalog,
    queryKey: ['activityTypeCatalog'],
    select: (result) => result.entries,
    staleTime: 30 * 60 * 1000,
  })
  return {
    catalog: catalog.data ?? [],
    defs: defs.data ?? [],
    ready:
      (fresh ? running.isFetchedAfterMount : running.isFetched) &&
      defs.data !== undefined &&
      catalog.data !== undefined,
    running,
  }
}
