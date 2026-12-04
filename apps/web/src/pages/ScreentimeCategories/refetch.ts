import type { QueryClient, QueryKey } from '@tanstack/react-query'

/** Resolves when the active queries under `queryKey` have fetched again, even if another refetch cut in. */
export const afterRefetch = (queryClient: QueryClient, queryKey: QueryKey): Promise<void> =>
  queryClient.invalidateQueries({ queryKey })
