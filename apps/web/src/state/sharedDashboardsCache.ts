import type { SharedDashboard } from '@aurboda/api-spec'
import type { QueryClient } from '@tanstack/react-query'

const queryKey = ['sharedDashboards']

/**
 * Puts the saved fields of one dashboard into the cached list. Only those: the server answers a save with
 * the whole dashboard, whose other fields may be from before a save that was answered earlier.
 */
export const patchCachedSharedDashboard = async (
  queryClient: QueryClient,
  id: string,
  saved: Partial<SharedDashboard>,
): Promise<void> => {
  await queryClient.cancelQueries({ queryKey })
  queryClient.setQueryData<SharedDashboard[]>(queryKey, (old) =>
    old?.map((d) => (d.id === id ? { ...d, ...saved } : d)),
  )
}

/** The list is newest first. */
export const addCachedSharedDashboard = (queryClient: QueryClient, created: SharedDashboard): void => {
  queryClient.setQueryData<SharedDashboard[]>(queryKey, (old) => old && [created, ...old])
}
