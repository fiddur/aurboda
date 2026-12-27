import type { RecipeSearchResult, RecipeSite } from '@aurboda/api-spec'

import { type QueryClient, useQuery } from '@tanstack/react-query'

import { fetchRecipeSitesApi } from '../state/api'

const RECIPE_SITES_KEY = ['recipeSites'] as const
export const RECIPE_SITE_SUGGESTIONS_KEY = ['recipeSiteSuggestions'] as const
export const RECIPE_SEARCH_KEY = ['recipeSearch'] as const
/** The sign-ins are part of it: signing in or out in another browser changes what a search finds. */
export const recipeSearchKey = (text: string, sites: RecipeSite[]) =>
  [
    ...RECIPE_SEARCH_KEY,
    text,
    ...sites.flatMap(({ connection, id }) => (connection?.connected_at ? [id, connection.connected_at] : [])),
  ] as const

const VISIBILITY_LABELS: Readonly<Partial<Record<RecipeSearchResult['visibility'], string>>> = {
  draft: 'Draft',
  private: 'Private',
}

/** What a row of the search results says beside the title; undefined for a public recipe that is not imported. */
export const searchResultNote = ({
  food_item_id,
  visibility,
}: Pick<RecipeSearchResult, 'food_item_id' | 'visibility'>): string | undefined =>
  [VISIBILITY_LABELS[visibility], food_item_id && 'In your foods'].filter(Boolean).join(' · ') || undefined

export const useRecipeSites = ({
  enabled = true,
  refetchOnReturn = false,
}: {
  enabled?: boolean
  /** Reads the list again each time the page is opened or shown again, however fresh it is. */
  refetchOnReturn?: boolean
} = {}) =>
  useQuery({
    enabled,
    queryFn: fetchRecipeSitesApi,
    queryKey: RECIPE_SITES_KEY,
    refetchOnMount: refetchOnReturn ? 'always' : true,
    refetchOnWindowFocus: refetchOnReturn ? 'always' : true,
  })

/** After a change of the list: what was found so far names the sites as they were. */
export const refreshRecipeSites = async (queryClient: QueryClient): Promise<void> => {
  queryClient.removeQueries({ queryKey: RECIPE_SEARCH_KEY })
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: RECIPE_SITES_KEY }),
    queryClient.invalidateQueries({ queryKey: RECIPE_SITE_SUGGESTIONS_KEY }),
  ])
}
