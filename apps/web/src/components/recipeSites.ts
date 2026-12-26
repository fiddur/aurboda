import { type QueryClient, useQuery } from '@tanstack/react-query'

import { fetchRecipeSitesApi } from '../state/api'

const RECIPE_SITES_KEY = ['recipeSites'] as const
export const RECIPE_SITE_SUGGESTIONS_KEY = ['recipeSiteSuggestions'] as const
export const RECIPE_SEARCH_KEY = ['recipeSearch'] as const
export const recipeSearchKey = (text: string) => [...RECIPE_SEARCH_KEY, text] as const

export const useRecipeSites = ({ enabled = true }: { enabled?: boolean } = {}) =>
  useQuery({ enabled, queryFn: fetchRecipeSitesApi, queryKey: RECIPE_SITES_KEY })

/** After a change of the list: what was found so far names the sites as they were. */
export const refreshRecipeSites = async (queryClient: QueryClient): Promise<void> => {
  queryClient.removeQueries({ queryKey: RECIPE_SEARCH_KEY })
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: RECIPE_SITES_KEY }),
    queryClient.invalidateQueries({ queryKey: RECIPE_SITE_SUGGESTIONS_KEY }),
  ])
}
