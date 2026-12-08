import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { fetchGoalStreaks } from '../state/api'
import { useLocalDayKey } from './useLocalDayKey'

/**
 * `completed_days` moves at midnight, so the local day is part of the key: a new day refetches at
 * once instead of showing yesterday's count until the cached one goes stale.
 */
export const useGoalStreaks = ({
  enabled,
  refetchInterval,
}: { enabled?: boolean; refetchInterval?: number } = {}) => {
  const day = useLocalDayKey()
  return useQuery({
    enabled,
    placeholderData: keepPreviousData,
    queryFn: fetchGoalStreaks,
    queryKey: ['goalStreaks', day],
    refetchInterval,
    staleTime: 5 * 60_000,
  })
}
