import { type QueryClient, type QueryKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

import { fetchRecategorizationStatus } from '../../state/api'
import { afterRefetch } from './refetch'

export const RECATEGORIZATION_KEY = ['screentime-recategorization']

/** Shows running at once, so a run that finishes before the first poll still reads as running → done. */
export const markRecategorizing = (queryClient: QueryClient): void => {
  queryClient.setQueryData(RECATEGORIZATION_KEY, { running: true })
  void queryClient.invalidateQueries({ queryKey: RECATEGORIZATION_KEY })
}

export const useRecategorizing = (): boolean => {
  const { data } = useQuery({
    queryFn: fetchRecategorizationStatus,
    queryKey: RECATEGORIZATION_KEY,
    refetchInterval: (query) => (query.state.data?.running ? 1500 : false),
  })
  return data?.running ?? false
}

export const useOnRecategorized = (onFinished: () => void): boolean => {
  const running = useRecategorizing()
  const wasRunning = useRef(running)
  const callback = useRef(onFinished)
  callback.current = onFinished
  useEffect(() => {
    if (wasRunning.current && !running) callback.current()
    wasRunning.current = running
  }, [running])
  return running
}

/**
 * What the user just changed, shown as done until a finished recategorization and the refetch of
 * `queryKey` after it bring the rows that already have it. An item added after the run finished
 * waits for the next run.
 */
export const useOptimisticUntilRefetched = <T>(queryKey: QueryKey): [T[], (item: T) => void] => {
  const queryClient = useQueryClient()
  const [items, setItems] = useState<T[]>([])
  const latest = useRef(items)
  latest.current = items
  useOnRecategorized(() => {
    const covered = latest.current
    void afterRefetch(queryClient, queryKey).then(() =>
      setItems((shown) => shown.filter((item) => !covered.includes(item))),
    )
  })
  const add = useCallback((item: T) => setItems((shown) => [...shown, item]), [])
  return [items, add]
}
