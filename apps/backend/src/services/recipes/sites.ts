/** The recipe sites a person keeps, and the search in those that can be searched. See docs/features/recipes.md. */

import type {
  RecipeSearch,
  RecipeSearchQuery,
  RecipeSearchResult,
  RecipeSite,
  RecipeSiteSearch,
  RecipeSiteSuggestion,
  UpdateRecipeSiteBody,
} from '@aurboda/api-spec'

import { RECIPE_SITE_NAME_MAX } from '@aurboda/api-spec'

import type { UserBudget } from './budget.ts'

import { getFoodItemIdsByRecipeUrlKeys } from '../../db/food-item-recipe-sources.ts'
import {
  deleteRecipeSite,
  getRecipeSiteById,
  getRecipeSiteByOrigin,
  insertRecipeSite,
  listRecipeSites,
  listUnlistedRecipeHosts,
  type NewRecipeSite,
  type RecipeSiteRow,
  updateRecipeSite,
} from '../../db/recipe-sites.ts'
import { UUID_RE } from '../../utils.ts'
import { fetchFollowingRedirects } from '../follow-redirects.ts'
import { GUARDED_FETCH_TIMEOUT_MS, type GuardedFetch } from '../guarded-fetch.ts'
import { parseSiteName } from '../link-cards/parse-head.ts'
import { createKeyedState } from '../rate-limit.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { recipeUrlKey } from './food-item.ts'
import { recipeBudget, recipeFailure, type RecipeRefusal } from './index.ts'
import { fetchDocument, recipeFetches, RECIPE_REQUEST_HEADERS } from './read.ts'
import { httpsUrl, isRecord, MAX_TITLE, pageText } from './text.ts'

const MAX_SITES = 20
const MAX_RESULTS = 10
const MAX_DESCRIPTION = 160
const ANSWER_KEPT_MS = 5 * 60_000
const MAX_ANSWERS = 2000

export type RecipeSiteRefusal = Exclude<RecipeRefusal, 'no_recipe'> | 'too_many'

export type AddRecipeSiteResult = { kind: 'added' | 'listed'; site: RecipeSite } | { kind: RecipeSiteRefusal }

export const recipeSiteFailure = (kind: RecipeSiteRefusal): { error: string; status: number } =>
  kind === 'too_many'
    ? { error: `You have ${MAX_SITES} recipe sites, which is the most. Remove one first.`, status: 409 }
    : recipeFailure(kind)

export interface RecipeSitesService {
  list: (user: string) => Promise<RecipeSite[]>
  add: (user: string, url: string) => Promise<AddRecipeSiteResult>
  /** Null for an unknown id. */
  update: (user: string, id: string, body: UpdateRecipeSiteBody) => Promise<RecipeSite | null>
  /** False for an unknown id. */
  remove: (user: string, id: string) => Promise<boolean>
  suggestions: (user: string) => Promise<RecipeSiteSuggestion[]>
  search: (user: string, query: RecipeSearchQuery) => Promise<RecipeSearch>
}

export interface RecipeSitesDb {
  list: typeof listRecipeSites
  getById: typeof getRecipeSiteById
  getByOrigin: typeof getRecipeSiteByOrigin
  insert: typeof insertRecipeSite
  update: typeof updateRecipeSite
  delete: typeof deleteRecipeSite
  unlistedHosts: typeof listUnlistedRecipeHosts
  foodItemIdsByUrlKey: typeof getFoodItemIdsByRecipeUrlKeys
}

export interface RecipeSitesDeps {
  /** The person's recipe budget, shared with the reading of recipes. */
  budget: UserBudget
  db: RecipeSitesDb
  fetchJson: GuardedFetch
  fetchPage: GuardedFetch
  now?: () => number
}

interface KeptAnswer {
  at: number
  results: RecipeSearchResult[]
}

const siteFromRow = (row: RecipeSiteRow): RecipeSite => ({ ...row, created_at: row.created_at.toISOString() })

const siteAddress = (url: string): URL | null => {
  if (!URL.canParse(url)) return null
  const address = new URL(url)
  const isPlain = address.protocol === 'https:' && address.username === '' && address.password === ''
  return isPlain ? address : null
}

const readJson = async (url: string, fetch: GuardedFetch): Promise<unknown> => {
  const document = await fetchDocument(url, fetch)
  return document?.kind === 'json' ? document.json : undefined
}

const recipeRows = (json: unknown): unknown[] | null =>
  isRecord(json) && Array.isArray(json.recipes) ? json.recipes : null

const recipeAddress = (origin: string, slug: string): string =>
  `${origin}/r/${encodeURIComponent(slug.toWellFormed())}`

const withoutWww = (origin: string): string => origin.replace('://www.', '://')

const isSameSite = (origin: string, other: unknown): boolean =>
  typeof other === 'string' && withoutWww(other) === withoutWww(origin)

/** By what the site answers, since anyone can run a Byggvir. A request that fails means it is not one. */
const isByggvirCollection = async (origin: string, fetch: GuardedFetch): Promise<boolean> => {
  try {
    const rows = recipeRows(await readJson(`${origin}/api/recipes?limit=1`, fetch))
    if (rows === null) return false
    if (rows.length === 0) {
      const discovery = await readJson(`${origin}/.well-known/oauth-authorization-server`, fetch)
      return isRecord(discovery) && isSameSite(origin, discovery.issuer)
    }
    const [first] = rows
    if (!isRecord(first) || typeof first.slug !== 'string') return false
    const recipe = await readJson(`${recipeAddress(origin, first.slug)}.json`, fetch)
    return isRecord(recipe) && recipe.format === 'byggvir-recipe'
  } catch {
    return false
  }
}

type SitePage = { kind: 'read'; name: string | null; origin: string } | { kind: 'not_allowed' | 'unreadable' }

const readSitePage = async (origin: string, fetch: GuardedFetch): Promise<SitePage> => {
  try {
    const answer = await fetchFollowingRedirects(`${origin}/`, { fetch, headers: RECIPE_REQUEST_HEADERS })
    if (!answer?.response.ok) return { kind: 'unreadable' }
    const bytes = new Uint8Array(await answer.response.arrayBuffer())
    return {
      kind: 'read',
      name: parseSiteName(bytes, answer.response.headers.get('content-type'), RECIPE_SITE_NAME_MAX),
      origin: new URL(answer.url).origin,
    }
  } catch (error) {
    const refused = error instanceof SafeFetchError && error.code !== 'dns'
    return { kind: refused ? 'not_allowed' : 'unreadable' }
  }
}

const searchResult = (origin: string, row: unknown): RecipeSearchResult[] => {
  if (!isRecord(row) || row.is_public === false || row.is_draft === true) return []
  const title = pageText(row.title, MAX_TITLE)
  if (title === undefined || typeof row.slug !== 'string' || row.slug === '') return []
  const url = httpsUrl(recipeAddress(origin, row.slug))
  if (url === undefined) return []
  const image = typeof row.image_id === 'string' && row.image_id !== '' ? row.image_id : undefined
  return [
    {
      description: pageText(row.description, MAX_DESCRIPTION),
      image_url: image && httpsUrl(`${origin}/img/${encodeURIComponent(image.toWellFormed())}.jpg`),
      title,
      url,
    },
  ]
}

/** What the site finds, or null when it could not be searched. */
const searchByggvir = async (
  origin: string,
  q: string,
  fetchJson: GuardedFetch,
): Promise<RecipeSearchResult[] | null> => {
  const signal = AbortSignal.timeout(GUARDED_FETCH_TIMEOUT_MS)
  const params = new URLSearchParams({ limit: String(MAX_RESULTS), q })
  try {
    const json = await readJson(`${origin}/api/recipes?${params}`, (url, init) =>
      fetchJson(url, { ...init, signal }),
    )
    return (
      recipeRows(json)
        ?.slice(0, MAX_RESULTS)
        .flatMap((row) => searchResult(origin, row)) ?? null
    )
  } catch {
    return null
  }
}

export const createRecipeSitesService = ({
  budget,
  db,
  fetchJson,
  fetchPage,
  now = Date.now,
}: RecipeSitesDeps): RecipeSitesService => {
  const isExpired = ({ at }: KeptAnswer, time: number) => time - at >= ANSWER_KEPT_MS
  const answers = createKeyedState<KeptAnswer>(now, isExpired, MAX_ANSWERS)

  const readSite = async (address: URL): Promise<NewRecipeSite | 'not_allowed' | 'unreadable'> => {
    const [page, isByggvir] = await Promise.all([
      readSitePage(address.origin, fetchPage),
      isByggvirCollection(address.origin, fetchJson),
    ])
    if (page.kind !== 'read' && !isByggvir) return page.kind
    // Its recipes are stored with the host the redirects end at, so the site is listed with that one.
    const isMoved = page.kind === 'read' && isSameSite(address.origin, page.origin)
    const { host, origin } = isMoved ? new URL(page.origin) : address
    const name = (page.kind === 'read' && page.name) || host
    return {
      host,
      kind: isByggvir ? 'byggvir' : 'site',
      name,
      origin,
      search_kind: isByggvir ? 'byggvir' : null,
    }
  }

  const sitesToSearch = async (user: string, siteId: string | undefined): Promise<RecipeSiteRow[]> => {
    const site = siteId === undefined ? null : await db.getById(user, siteId)
    const sites = siteId === undefined ? await db.list(user) : site ? [site] : []
    return sites.filter(({ search_kind }) => search_kind !== null)
  }

  const isFull = async (user: string): Promise<boolean> => (await db.list(user)).length >= MAX_SITES

  /** Looked up for every search, not kept with the answers, so a recipe imported just now is marked. */
  const withFoodItems = async (user: string, sites: RecipeSiteSearch[]): Promise<RecipeSiteSearch[]> => {
    const urlKeys = sites.flatMap(({ results }) => results.map(({ url }) => recipeUrlKey(url)))
    const foodItemIds = await db.foodItemIdsByUrlKey(user, urlKeys)
    return sites.map((site) => ({
      ...site,
      results: site.results.map((result) => ({
        ...result,
        food_item_id: foodItemIds.get(recipeUrlKey(result.url)),
      })),
    }))
  }

  return {
    add: async (user, url) => {
      const address = siteAddress(url)
      if (address === null) return { kind: 'not_allowed' }
      const known = await db.getByOrigin(user, address.origin)
      if (known) return { kind: 'listed', site: siteFromRow(known) }
      if (await isFull(user)) return { kind: 'too_many' }
      if (!budget.take(user)) return { kind: 'rate_limited' }

      const read = await readSite(address)
      if (typeof read === 'string') return { kind: read }
      // Others may have been added while the site was read.
      if (await isFull(user)) return { kind: 'too_many' }
      const added = await db.insert(user, read)
      if (added) return { kind: 'added', site: siteFromRow(added) }
      const listed = await db.getByOrigin(user, read.origin)
      return listed ? { kind: 'listed', site: siteFromRow(listed) } : { kind: 'unreadable' }
    },
    list: async (user) => (await db.list(user)).map(siteFromRow),
    remove: async (user, id) => UUID_RE.test(id) && db.delete(user, id),
    search: async (user, { q, site_id }) => {
      const sites = await sitesToSearch(user, site_id)
      const keyOf = (site: RecipeSiteRow) => JSON.stringify([user, site.id, q.toLowerCase()])
      const startedAt = now()
      const kept = new Map(
        sites.flatMap((site) => {
          const answer = answers.get(keyOf(site))
          return answer && !isExpired(answer, startedAt) ? [[site.id, answer.results]] : []
        }),
      )
      const mayAsk = kept.size === sites.length || budget.take(user)

      const searchSite = async (site: RecipeSiteRow): Promise<RecipeSiteSearch> => {
        const known = kept.get(site.id)
        const results = known ?? (mayAsk ? await searchByggvir(site.origin, q, fetchJson) : null)
        if (results === null) return { results: [], site: siteFromRow(site), status: 'failed' }
        // A copy, since a text cut from a long one keeps all of the long one in memory.
        if (!known) answers.set(keyOf(site), { at: now(), results: structuredClone(results) })
        return { results, site: siteFromRow(site), status: 'ok' }
      }
      return {
        ...(!mayAsk && { rate_limited: true }),
        sites: await withFoodItems(user, await Promise.all(sites.map(searchSite))),
      }
    },
    suggestions: async (user) =>
      (await db.unlistedHosts(user)).map(({ host, last_fetched_at, recipe_count }) => ({
        host,
        last_used_at: last_fetched_at.toISOString(),
        origin: `https://${host}`,
        recipe_count,
      })),
    update: async (user, id, body) => {
      const row = UUID_RE.test(id) ? await db.update(user, id, body) : null
      return row && siteFromRow(row)
    },
  }
}

/** One instance for REST and MCP, so the two share the kept answers. */
export const recipeSitesService = createRecipeSitesService({
  budget: recipeBudget,
  db: {
    delete: deleteRecipeSite,
    foodItemIdsByUrlKey: getFoodItemIdsByRecipeUrlKeys,
    getById: getRecipeSiteById,
    getByOrigin: getRecipeSiteByOrigin,
    insert: insertRecipeSite,
    list: listRecipeSites,
    unlistedHosts: listUnlistedRecipeHosts,
    update: updateRecipeSite,
  },
  ...recipeFetches,
})
