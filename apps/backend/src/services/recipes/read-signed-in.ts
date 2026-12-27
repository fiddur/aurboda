import type { RecipeSiteRow } from '../../db/recipe-sites.ts'
import type { RecipeSiteConnections } from './connection.ts'
import type { RecipeRead } from './types.ts'

import { parseByggvirRecipe } from './byggvir.ts'
import { listedAs } from './site-view.ts'

/** The origin and slug (as written) of `<origin>/r/<slug>` or `<origin>/r/<slug>.json`; null for any other address. */
export const byggvirRecipeAddress = (url: string): { origin: string; slug: string } | null => {
  if (!URL.canParse(url)) return null
  const { origin, pathname, protocol } = new URL(url)
  const slug = /^\/r\/([^/]+?)(?:\.json)?$/.exec(pathname)?.[1]
  return protocol === 'https:' && slug !== undefined ? { origin, slug } : null
}

type ListSites = (user: string) => Promise<RecipeSiteRow[]>

const listedCollection = async (
  listSites: ListSites,
  user: string,
  origin: string,
): Promise<RecipeSiteRow | null> => {
  const site = listedAs(await listSites(user), origin)
  return site?.kind === 'byggvir' ? site : null
}

/** `needs_sign_in`: the recipe's collection is in the person's list, without a sign-in that works. */
export type SignedInRead = { kind: 'found'; recipe: RecipeRead } | { kind: 'needs_sign_in' }

/**
 * Reads a recipe with the person's sign-in at its collection. Null when it gives no recipe or is not in their list.
 * A renamed recipe is read at the address its old one leads to.
 */
export const createSignedInReader =
  ({ listSites, readJson }: { listSites: ListSites; readJson: RecipeSiteConnections['readJson'] }) =>
  async (user: string, url: string): Promise<SignedInRead | null> => {
    const address = byggvirRecipeAddress(url)
    const site = address && (await listedCollection(listSites, user, address.origin))
    if (!address || !site) return null
    const ask = async (slug: string) => ({
      answer: await readJson(user, site, `/r/${slug}.json`),
      page: `${site.origin}/r/${slug}`,
    })
    const first = await ask(address.slug)
    const renamed =
      first.answer.kind === 'moved' && byggvirRecipeAddress(`${site.origin}${first.answer.path}`)
    const { answer, page } = renamed ? await ask(renamed.slug) : first
    if (answer.kind === 'needs_sign_in' || answer.kind === 'not_connected') return { kind: 'needs_sign_in' }
    const recipe = answer.kind === 'json' ? parseByggvirRecipe(answer.json, page) : null
    return recipe && { kind: 'found', recipe }
  }

/** Whether the person has a sign-in that works at the collection the recipe is in. */
export const createSignInCheck =
  ({ listSites, states }: { listSites: ListSites; states: RecipeSiteConnections['states'] }) =>
  async (user: string, url: string): Promise<boolean> => {
    const address = byggvirRecipeAddress(url)
    const site = address && (await listedCollection(listSites, user, address.origin))
    const state = site && (await states(user)).get(site.id)
    return state?.needs_sign_in === false
  }
