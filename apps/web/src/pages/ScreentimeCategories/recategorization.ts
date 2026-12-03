import { type QueryClient, useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'preact/hooks'

import { fetchRecategorizationStatus } from '../../state/api'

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
