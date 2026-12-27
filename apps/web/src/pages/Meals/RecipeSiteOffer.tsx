import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { refreshRecipeSites, useRecipeSites } from '../../components/recipeSites'
import { addRecipeSiteApi, fetchFoodItemDetailApi } from '../../state/api'

const withoutWww = (host: string): string => host.replace(/^www\./, '')

const offeredKey = (host: string): string => `recipeSiteOffered:${host}`

const wasOffered = (host: string): boolean => {
  try {
    return localStorage.getItem(offeredKey(host)) !== null
  } catch {
    return false
  }
}

const rememberOffered = (host: string): void => {
  try {
    localStorage.setItem(offeredKey(host), '1')
  } catch {
    // Private mode or a full storage: it is offered again another time.
  }
}

/** Offers, once per site, to list the site of a recipe that was added to the meal just now. */
export function RecipeSiteOffer({ foodItemId }: { foodItemId: string }) {
  const queryClient = useQueryClient()
  const [offered, setOffered] = useState<string | null>(null)
  const { data: food } = useQuery({
    queryFn: () => fetchFoodItemDetailApi(foodItemId),
    queryKey: ['foodItem', foodItemId],
  })
  const host = food?.recipe_source?.host
  const { data: sites } = useRecipeSites({ enabled: host !== undefined })
  const add = useMutation({
    mutationFn: (site: string) => addRecipeSiteApi(`https://${site}`),
    onSuccess: () => refreshRecipeSites(queryClient),
  })

  useEffect(() => {
    if (host === undefined || !sites || wasOffered(host)) return
    if (sites.some((site) => withoutWww(site.host) === withoutWww(host))) return
    rememberOffered(host)
    setOffered(host)
  }, [host, sites])

  if (offered === null) return null
  if (add.data) {
    return (
      <p class="meal-site-offer" role="status">
        <span>
          {add.data.name} is in your <a href="/recipe-sites">recipe sites</a>.
        </span>
      </p>
    )
  }
  return (
    <div class="meal-site-offer">
      <span>
        Add {offered} to your recipe sites?
        {add.error && (
          <span class="meal-site-offer-error" role="alert">
            {' '}
            {add.error.message}
          </span>
        )}
      </span>
      <button
        type="button"
        class="btn-secondary"
        disabled={add.isPending}
        onClick={() => add.mutate(offered)}
      >
        {add.isPending ? 'Adding…' : 'Add'}
      </button>
      <button type="button" class="btn-secondary" onClick={() => setOffered(null)}>
        Not now
      </button>
    </div>
  )
}
