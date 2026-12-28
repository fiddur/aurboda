import type { RecipeRead } from './types.ts'

import { fetchFollowingRedirects } from '../follow-redirects.ts'
import { createGuardedFetch, type GuardedFetch } from '../guarded-fetch.ts'
import { decodeHtml } from '../link-cards/parse-head.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { parseByggvirRecipe } from './byggvir.ts'
import { findJsonAlternates } from './page.ts'
import { parseSchemaOrgRecipe } from './schema-org.ts'

export type ReadRecipeResult =
  | {
      kind: 'found'
      recipe: RecipeRead
      /** The page's Byggvir JSON was read but has no usable numbers, so the recipe is the page's markup. */
      byggvir_has_no_numbers?: boolean
    }
  /** Not https, credentials in the address, or a private address. */
  | { kind: 'not_allowed' }
  | { kind: 'unreadable' }
  /** The site says that there is no such page. */
  | { kind: 'missing' }
  | { kind: 'no_recipe' }

export interface ReadRecipeDeps {
  fetchPage: GuardedFetch
  fetchJson: GuardedFetch
  now?: () => number
}

/** No further JSON link is started after this long, so a page of stalling links still answers in time. */
const ALTERNATES_BUDGET_MS = 10_000

const PAGE_MAX_BYTES = 2_000_000

export const RECIPE_REQUEST_HEADERS = {
  Accept: 'text/html,application/xhtml+xml,application/json',
  'User-Agent': 'Aurboda/1.0 (+https://aurboda.net; recipe reader)',
}

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])

type Document =
  | { kind: 'html'; html: string; url: string }
  | { kind: 'json'; json: unknown; url: string }
  | { kind: 'missing' }

export const MISSING_STATUSES: ReadonlySet<number | undefined> = new Set([404, 410])

const parseJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

/** The page or JSON at `url`; null when what answers is neither. */
export const fetchDocument = async (url: string, fetch: GuardedFetch): Promise<Document | null> => {
  const answer = await fetchFollowingRedirects(url, { fetch, headers: RECIPE_REQUEST_HEADERS })
  if (MISSING_STATUSES.has(answer?.response.status)) return { kind: 'missing' }
  if (answer?.response.status !== 200) return null
  const { headers } = answer.response
  const encoding = headers.get('content-encoding')?.trim().toLowerCase() || 'identity'
  if (encoding !== 'identity') return null
  const contentType = headers.get('content-type')
  const type = contentType?.split(';')[0]?.trim().toLowerCase() ?? ''
  const isJson = type === 'application/json' || type.endsWith('+json')
  if (!isJson && !HTML_TYPES.has(type)) return null
  const bytes = new Uint8Array(await answer.response.arrayBuffer())
  return isJson
    ? { json: parseJson(bytes), kind: 'json', url: answer.url }
    : { html: decodeHtml(bytes, contentType), kind: 'html', url: answer.url }
}

/** The Byggvir recipe a page links to. The page itself is read either way, so a failure is no recipe. */
const readAlternate = async (
  page: { html: string; url: string },
  address: string,
  fetch: GuardedFetch,
  now: () => number,
): Promise<RecipeRead | null> => {
  const stopAt = now() + ALTERNATES_BUDGET_MS
  for (const alternate of findJsonAlternates(page.html, page.url)) {
    if (now() >= stopAt) return null
    try {
      const document = await fetchDocument(alternate, fetch)
      const recipe = document?.kind === 'json' ? parseByggvirRecipe(document.json, address) : null
      if (recipe) return recipe
    } catch {
      continue
    }
  }
  return null
}

const readPage = async (
  page: { html: string; url: string },
  address: string,
  fetchJson: GuardedFetch,
  now: () => number,
): Promise<ReadRecipeResult> => {
  const byggvir = await readAlternate(page, address, fetchJson, now)
  const marked = parseSchemaOrgRecipe(page.html, page.url)
  if (byggvir && (byggvir.nutrition_state !== 'none' || marked?.nutrition_state !== 'main_only')) {
    return { kind: 'found', recipe: { ...byggvir, image_url: byggvir.image_url ?? marked?.image_url } }
  }
  if (!marked) return { kind: 'no_recipe' }
  return {
    kind: 'found',
    recipe: { ...marked, host: new URL(address).host, url: address },
    ...(byggvir && { byggvir_has_no_numbers: true }),
  }
}

/**
 * Where the recipe is, for storing and crediting: the address the redirects ended at, so a short link
 * and the page it leads to are one recipe. A private `key` the redirect dropped is kept.
 */
export const addressReached = (givenUrl: string, finalUrl: string): string => {
  const given = new URL(givenUrl)
  const reached = new URL(finalUrl)
  const key = given.searchParams.get('key')
  if (key !== null && reached.host === given.host && !reached.searchParams.has('key')) {
    reached.searchParams.set('key', key)
  }
  return reached.href
}

/** Reads the recipe at `url`: Byggvir's JSON when it has numbers, else schema.org markup. */
export const readRecipe = async (
  url: string,
  { fetchPage, fetchJson, now = Date.now }: ReadRecipeDeps,
): Promise<ReadRecipeResult> => {
  if (!URL.canParse(url)) return { kind: 'not_allowed' }
  const givenUrl = new URL(url).href
  try {
    const document = await fetchDocument(givenUrl, fetchPage)
    if (document === null) return { kind: 'unreadable' }
    if (document.kind === 'missing') return document
    const address = addressReached(givenUrl, document.url)
    if (document.kind === 'html') return await readPage(document, address, fetchJson, now)
    const recipe = parseByggvirRecipe(document.json, address)
    return recipe ? { kind: 'found', recipe } : { kind: 'no_recipe' }
  } catch (error) {
    const refused = error instanceof SafeFetchError && error.code !== 'dns'
    return { kind: refused ? 'not_allowed' : 'unreadable' }
  }
}

export const recipeFetches: Pick<ReadRecipeDeps, 'fetchJson' | 'fetchPage'> = {
  fetchJson: createGuardedFetch(),
  fetchPage: createGuardedFetch({ maxBytes: PAGE_MAX_BYTES, truncate: true }),
}

export const readRecipeFromWeb = (url: string): Promise<ReadRecipeResult> => readRecipe(url, recipeFetches)
