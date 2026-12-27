import type { RecipeSiteRow } from '../../db/recipe-sites.ts'
import type { RecipeSiteConnections } from './connection.ts'
import type { RecipeRead } from './types.ts'

import { parseByggvirRecipe } from './byggvir.ts'

/** The origin and slug (as written) of `<origin>/r/<slug>` or `<origin>/r/<slug>.json`; null for any other address. */
export const byggvirRecipeAddress = (url: string): { origin: string; slug: string } | null => {
  if (!URL.canParse(url)) return null
  const { origin, pathname, protocol } = new URL(url)
  const slug = /^\/r\/([^/]+?)(?:\.json)?$/.exec(pathname)?.[1]
  return protocol === 'https:' && slug !== undefined ? { origin, slug } : null
}

/** Reads a recipe with the person's sign-in at its collection. Null when they have none there or it gives no recipe. */
export const createSignedInReader =
  ({
    getSiteByOrigin,
    readJson,
  }: {
    getSiteByOrigin: (user: string, origin: string) => Promise<RecipeSiteRow | null>
    readJson: RecipeSiteConnections['readJson']
  }) =>
  async (user: string, url: string): Promise<RecipeRead | null> => {
    const address = byggvirRecipeAddress(url)
    const site = address && (await getSiteByOrigin(user, address.origin))
    if (!address || site?.kind !== 'byggvir') return null
    const path = `/r/${address.slug}`
    const answer = await readJson(user, site, `${path}.json`)
    return answer.kind === 'json' ? parseByggvirRecipe(answer.json, `${site.origin}${path}`) : null
  }
