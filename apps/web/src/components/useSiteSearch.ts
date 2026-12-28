import type { RecipeSearch, RecipeSiteSearch } from '@aurboda/api-spec'

import { RECIPE_SEARCH_MAX, RECIPE_SEARCH_MIN } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { searchRecipeSitesApi } from '../state/api'
import { recipeSearchKey, useRecipeSites } from './recipeSites'

const TYPING_PAUSE_MS = 600
const ANSWER_FRESH_MS = 5 * 60_000

export interface SiteGroup extends RecipeSiteSearch {
  /** Why the site was not searched, ready to show. */
  failure?: string
}

const failureText = (name: string, isLimited: boolean | undefined): string =>
  isLimited
    ? `Too many searches at once. ${name} can be searched again in a minute.`
    : `Could not search ${name}`

const allAnswered = (search: RecipeSearch | undefined): boolean =>
  search?.sites.every(({ status }) => status !== 'failed') ?? false

/**
 * What the person's recipe sites have for `text`, by site; those that found nothing are left out. The sites
 * are asked once the typing pauses, or by `searchNow`, and never without a site that can be searched.
 */
export const useSiteSearch = ({
  text,
  active,
  typed,
  enabled,
}: {
  text: string
  active: boolean
  /** Whether the person typed the text. One that was filled in is searched by `searchNow` only. */
  typed: boolean
  enabled: boolean
}): { groups: SiteGroup[]; searchNow: () => boolean } => {
  const [asked, setAsked] = useState('')
  const { data: sites = [] } = useRecipeSites({ enabled: enabled && active })
  const searchable = sites.filter(({ search_kind }) => search_kind !== null)
  const canAsk =
    enabled && searchable.length > 0 && text.length >= RECIPE_SEARCH_MIN && text.length <= RECIPE_SEARCH_MAX

  useEffect(() => {
    if (!canAsk || !active || !typed) return
    const timer = setTimeout(() => setAsked(text), TYPING_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [canAsk, active, typed, text])

  const isAsked = canAsk && asked === text
  const { data, isError, isFetching, refetch } = useQuery({
    enabled: isAsked,
    queryFn: () => searchRecipeSitesApi(text),
    queryKey: recipeSearchKey(text, searchable),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: ({ state }) => (allAnswered(state.data) ? ANSWER_FRESH_MS : 0),
  })

  const failed = (): RecipeSiteSearch[] =>
    searchable.map((site) => ({ results: [], site, status: 'failed' as const }))
  const answered = (data?.sites ?? (isError ? failed() : [])).map(
    (group): SiteGroup =>
      group.status === 'failed'
        ? { ...group, failure: failureText(group.site.name, data?.rate_limited) }
        : group,
  )

  return {
    groups: isAsked ? answered.filter(({ results, status }) => status !== 'ok' || results.length > 0) : [],
    searchNow: () => {
      if (isAsked && !isFetching && !allAnswered(data)) void refetch()
      else if (canAsk) setAsked(text)
      return canAsk
    },
  }
}
