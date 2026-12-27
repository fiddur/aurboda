/**
 * The person's sign-in to a Byggvir collection, which lets search and the recipe reader reach their private
 * recipes and drafts there. The token goes to the collection's own origin only, and no request here follows a
 * redirect. See docs/features/recipes.md.
 */

import type { RecipeSite, RecipeSitesClientDocument } from '@aurboda/api-spec'

import type { GuardedFetch } from '../guarded-fetch.ts'

import {
  deleteRecipeSiteConnection,
  getRecipeSiteConnection,
  listRecipeSiteConnectionStates,
  markRecipeSiteNeedsSignIn,
  type RecipeSiteConnectionRow,
  type RecipeSiteConnectionState,
  type RecipeSiteTokens,
  storeRecipeSiteConnection,
  storeRefreshedRecipeSiteTokens,
} from '../../db/recipe-site-connections.ts'
import { getRecipeSiteById, type RecipeSiteRow } from '../../db/recipe-sites.ts'
import { UUID_RE } from '../../utils.ts'
import { auditWarn } from '../audit-log.ts'
import { deriveKey } from '../derived-keys.ts'
import { handOverToPage } from '../oauth-completion.ts'
import { createPkcePair, openState, type SealedState, sealState } from '../oauth-state.ts'
import { redactSecrets } from '../redact.ts'
import { RATE_LIMITED, recipeBudget, type UserBudget } from './budget.ts'
import { MISSING_STATUSES, RECIPE_REQUEST_HEADERS, recipeFetches } from './read.ts'
import { isSameSite, toRecipeSite } from './site-view.ts'
import { isRecord } from './text.ts'

const SCOPE = 'recipes:read'
const REFRESH_AHEAD_MS = 60_000
const MAX_TOKEN_LIFE_S = 365 * 86_400
const MAX_CLIENT_ID = 500
const GRANT_TYPES = ['authorization_code', 'refresh_token']
const JSON_HEADERS = { ...RECIPE_REQUEST_HEADERS, Accept: 'application/json' }

export interface RecipeSignInConfig {
  apiBaseUrl: string
  webHost: string
  stateSecret: string
}

const REFUSALS = {
  auth_failed: { error: 'The collection did not complete the sign-in. Try again.', status: 502 },
  foreign_endpoints: {
    error: 'This collection handles sign-ins at another address, which Aurboda does not trust.',
    status: 400,
  },
  invalid_state: { error: 'The sign-in expired. Start it again.', status: 400 },
  no_client: {
    error:
      'This collection cannot take a sign-in from this Aurboda server: it registers no apps, and the server has no https address of its own to be known by.',
    status: 400,
  },
  no_pkce: { error: 'This collection has no sign-in that Aurboda can use.', status: 400 },
  not_byggvir: { error: 'Only a Byggvir collection can be signed in to.', status: 400 },
  not_configured: { error: 'Signing in to collections is not set up on this server.', status: 503 },
  not_found: { error: 'Recipe site not found', status: 404 },
  old_byggvir: { error: 'This collection runs an older Byggvir without read-only access.', status: 400 },
  rate_limited: RATE_LIMITED,
  registration_refused: {
    error: 'The collection did not accept Aurboda as an app. Try again in a moment.',
    status: 502,
  },
  unreadable: { error: 'The collection did not answer. Try again in a moment.', status: 502 },
  wrong_scope: {
    error: 'The collection gave other access than reading recipes, so Aurboda did not keep it.',
    status: 502,
  },
  wrong_user: {
    error: 'This sign-in was started from another Aurboda account. Start it again from this account.',
    status: 403,
  },
} as const satisfies Record<string, { error: string; status: number }>

export type ConnectionRefusal =
  | { kind: keyof typeof REFUSALS }
  /** The collection's own address is another than the one it is listed by. */
  | { issuer: string; isTwin: boolean; kind: 'other_address' }

export const connectionFailure = (refusal: ConnectionRefusal): { error: string; status: number } => {
  if (refusal.kind !== 'other_address') return REFUSALS[refusal.kind]
  // An address that differs by `www.` only counts as listed until this one is removed.
  const advice = refusal.isTwin ? 'Remove it and add it by that address' : 'Add it by that address'
  return { error: `This collection calls itself ${refusal.issuer}. ${advice} to sign in.`, status: 400 }
}

export type SignedInAnswer =
  | { json: unknown; kind: 'json' }
  /** The collection pointed to another of its own addresses, which was not asked. */
  | { kind: 'moved'; path: string }
  /** `missing`: the collection has nothing there that the person can see. */
  | { kind: 'failed' | 'missing' | 'needs_sign_in' | 'not_connected' }

export interface RecipeSiteConnections {
  /** Answers the collection's approval page to send the browser to. Stores nothing. */
  start: (
    user: string,
    siteId: string,
  ) => Promise<ConnectionRefusal | { authorize_url: string; kind: 'started' }>
  /** Where to send the browser that the collection sent back; finishes nothing, since it carries no login. */
  callback: (query: unknown) => Promise<string>
  complete: (
    user: string,
    code: string,
    state: string,
  ) => Promise<ConnectionRefusal | { kind: 'connected'; site: RecipeSite }>
  /** Null for an unknown site. */
  disconnect: (user: string, siteId: string) => Promise<RecipeSite | null>
  /** Signs out of every site, before the account is deleted and the tokens with it. */
  disconnectAll: (user: string) => Promise<void>
  /** Null until configured. */
  clientDocument: () => RecipeSitesClientDocument | null
  /** The person's sign-ins, by site id. */
  states: (user: string) => Promise<Map<string, RecipeSiteConnectionState>>
  /** GETs `path` at the collection with the person's token, which is refreshed when needed. */
  readJson: (
    user: string,
    site: Pick<RecipeSiteRow, 'id' | 'origin'>,
    path: string,
  ) => Promise<SignedInAnswer>
}

export interface RecipeSiteConnectionsDb {
  getSite: typeof getRecipeSiteById
  get: typeof getRecipeSiteConnection
  states: typeof listRecipeSiteConnectionStates
  store: typeof storeRecipeSiteConnection
  storeRefreshed: typeof storeRefreshedRecipeSiteTokens
  markNeedsSignIn: typeof markRecipeSiteNeedsSignIn
  delete: typeof deleteRecipeSiteConnection
}

export interface RecipeSiteConnectionsDeps {
  auditWarn: typeof auditWarn
  budget: UserBudget
  config: () => RecipeSignInConfig | null
  db: RecipeSiteConnectionsDb
  fetch: GuardedFetch
  now?: () => number
}

type Site = Pick<RecipeSiteRow, 'id' | 'origin'>

interface Discovery {
  authorization_endpoint: string
  token_endpoint: string
  revocation_endpoint?: string
  registration_endpoint?: string
  takes_client_documents: boolean
  sends_iss: boolean
}

type Access = { kind: 'token'; token: string } | Exclude<SignedInAnswer, { kind: 'json' | 'moved' }>

const clientDocumentAddress = ({ apiBaseUrl }: RecipeSignInConfig): string =>
  `${apiBaseUrl}/recipe-sites/oauth/client.json`

const redirectUri = ({ apiBaseUrl }: RecipeSignInConfig): string =>
  `${apiBaseUrl}/recipe-sites/oauth/callback`

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

const isAt = (origin: string, address: unknown): address is string => {
  if (typeof address !== 'string' || !URL.canParse(address)) return false
  const url = new URL(address)
  return url.origin === origin && url.username === '' && url.password === ''
}

const lists = (value: unknown, entry: string): boolean => Array.isArray(value) && value.includes(entry)

/** Only an address is repeated to the person, never another text the site puts there. */
const foreignIssuer = (origin: string, issuer: unknown): ConnectionRefusal => {
  const named = typeof issuer === 'string' && URL.canParse(issuer) ? new URL(issuer) : null
  return named?.protocol === 'https:' && named.origin !== origin
    ? { isTwin: isSameSite(origin, named.origin), issuer: named.origin, kind: 'other_address' }
    : { kind: 'foreign_endpoints' }
}

const isAbsentOrAt = (origin: string, address: unknown): address is string | undefined =>
  address === undefined || isAt(origin, address)

const readDiscovery = (origin: string, json: unknown): Discovery | ConnectionRefusal => {
  if (!isRecord(json)) return { kind: 'unreadable' }
  if (json.issuer !== origin) return foreignIssuer(origin, json.issuer)
  const { authorization_endpoint, registration_endpoint, revocation_endpoint, token_endpoint } = json
  if (
    !isAt(origin, authorization_endpoint) ||
    !isAt(origin, token_endpoint) ||
    !isAbsentOrAt(origin, registration_endpoint) ||
    !isAbsentOrAt(origin, revocation_endpoint)
  ) {
    return { kind: 'foreign_endpoints' }
  }
  if (!lists(json.scopes_supported, SCOPE)) return { kind: 'old_byggvir' }
  if (!lists(json.code_challenge_methods_supported, 'S256')) return { kind: 'no_pkce' }
  return {
    authorization_endpoint,
    registration_endpoint,
    revocation_endpoint,
    sends_iss: json.authorization_response_iss_parameter_supported === true,
    takes_client_documents: json.client_id_metadata_document_supported === true,
    token_endpoint,
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

const readTokens = (json: unknown, now: number): RecipeSiteTokens | null => {
  if (!isRecord(json)) return null
  const access_token = text(json.access_token)
  if (access_token === undefined) return null
  const { expires_in } = json
  const life = typeof expires_in === 'number' && expires_in >= 0 ? expires_in : undefined
  return {
    access_token,
    expires_at: life === undefined ? undefined : new Date(now + Math.min(life, MAX_TOKEN_LIFE_S) * 1000),
    refresh_token: text(json.refresh_token),
  }
}

const jsonOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

const errorCode = (json: unknown): string | undefined => (isRecord(json) ? text(json.error) : undefined)

const answerText = (response: Response, json: unknown): string =>
  `HTTP ${response.status} ${errorCode(json)?.slice(0, 100) ?? ''}`.trim()

export const createRecipeSiteConnections = ({
  auditWarn: warn,
  budget,
  config: getConfig,
  db,
  fetch,
  now = Date.now,
}: RecipeSiteConnectionsDeps): RecipeSiteConnections => {
  const refreshing = new Map<string, Promise<Access>>()

  /** Every request with a token, a code or a verifier goes through here. */
  const ask = async (
    origin: string,
    address: string,
    {
      headers,
      ...init
    }: { body?: string | URLSearchParams; headers?: Record<string, string>; method?: string } = {},
  ): Promise<Response> => {
    if (!isAt(origin, address)) throw new Error(`Refusing to ask an address that is not at ${origin}`)
    return fetch(address, { ...init, headers: { ...JSON_HEADERS, ...headers } })
  }

  const postForm = (origin: string, address: string, form: Record<string, string>): Promise<Response> =>
    ask(origin, address, {
      body: new URLSearchParams(form),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      method: 'POST',
    })

  const logFailure = async (
    user: string,
    message: string,
    error: unknown,
    secrets: (string | undefined)[],
  ): Promise<void> => {
    const reason = error instanceof Error ? error.message : String(error)
    await warn(user, 'auth', message, {
      error: redactSecrets(
        reason,
        secrets.filter((secret) => secret !== undefined),
      ),
    })
  }

  /** Best effort: the collection keeps the access until it expires when this fails. */
  const revoke = async (
    user: string,
    origin: string,
    endpoint: string | undefined,
    token: string,
  ): Promise<void> => {
    if (endpoint === undefined) return
    try {
      const response = await postForm(origin, endpoint, { token })
      if (!response.ok) throw new Error(answerText(response, await jsonOf(response)))
    } catch (error) {
      await logFailure(user, `Access to ${new URL(origin).host} could not be revoked`, error, [token])
    }
  }

  const revokeRow = (user: string, origin: string, row: RecipeSiteConnectionRow): Promise<void> =>
    revoke(user, origin, row.revocation_endpoint, row.refresh_token ?? row.access_token)

  const discover = async (origin: string): Promise<Discovery | ConnectionRefusal> => {
    try {
      const response = await ask(origin, `${origin}/.well-known/oauth-authorization-server`)
      return response.status === 200 ? readDiscovery(origin, await jsonOf(response)) : { kind: 'unreadable' }
    } catch {
      return { kind: 'unreadable' }
    }
  }

  const register = async (origin: string, endpoint: string, redirect: string): Promise<string | null> => {
    try {
      const response = await ask(origin, endpoint, {
        body: JSON.stringify({
          client_name: 'Aurboda',
          grant_types: GRANT_TYPES,
          redirect_uris: [redirect],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      const json = response.ok ? await jsonOf(response) : undefined
      const clientId = isRecord(json) ? text(json.client_id) : undefined
      return clientId !== undefined && clientId.length <= MAX_CLIENT_ID ? clientId : null
    } catch {
      return null
    }
  }

  /** Registers anew for each sign-in: a collection forgets old apps, and then refuses the id for good. */
  const clientIdFor = async (
    origin: string,
    discovery: Discovery,
    config: RecipeSignInConfig,
  ): Promise<string | ConnectionRefusal> => {
    const own = clientDocumentAddress(config)
    if (discovery.takes_client_documents && own.startsWith('https://')) return own
    if (discovery.registration_endpoint === undefined) return { kind: 'no_client' }
    const registered = await register(origin, discovery.registration_endpoint, redirectUri(config))
    return registered ?? { kind: 'registration_refused' }
  }

  const byggvirSite = async (user: string, siteId: string): Promise<RecipeSiteRow | ConnectionRefusal> => {
    const site = UUID_RE.test(siteId) ? await db.getSite(user, siteId) : null
    if (!site) return { kind: 'not_found' }
    return site.kind === 'byggvir' ? site : { kind: 'not_byggvir' }
  }

  const openSignIn = (state: string, config: RecipeSignInConfig): Required<SealedState> | null => {
    const opened = openState(state, config.stateSecret, new Date(now()))
    return opened?.recipe_site ? { ...opened, recipe_site: opened.recipe_site } : null
  }

  const tokenOf = (row: RecipeSiteConnectionRow | null): Access => {
    if (!row) return { kind: 'not_connected' }
    return row.needs_sign_in ? { kind: 'needs_sign_in' } : { kind: 'token', token: row.access_token }
  }

  /** Another process or a new sign-in may have replaced the tokens; then those are the ones to use. */
  const markOrTakeStored = async (user: string, siteId: string, accessToken: string): Promise<Access> =>
    (await db.markNeedsSignIn(user, siteId, accessToken))
      ? { kind: 'needs_sign_in' }
      : tokenOf(await db.get(user, siteId))

  const refreshOnce = async (user: string, site: Site, usedToken: string): Promise<Access> => {
    const row = await db.get(user, site.id)
    if (!row || row.needs_sign_in || row.access_token !== usedToken) return tokenOf(row)
    if (row.refresh_token === undefined) return markOrTakeStored(user, site.id, row.access_token)

    let response: Response
    try {
      response = await postForm(site.origin, row.token_endpoint, {
        client_id: row.client_id,
        grant_type: 'refresh_token',
        refresh_token: row.refresh_token,
      })
    } catch {
      return { kind: 'failed' }
    }
    const json = await jsonOf(response)
    if (!response.ok) {
      const isRefused = response.status === 401 || errorCode(json) === 'invalid_grant'
      return isRefused ? markOrTakeStored(user, site.id, row.access_token) : { kind: 'failed' }
    }
    const given = readTokens(json, now())
    if (!given) return { kind: 'failed' }
    const tokens = { ...given, refresh_token: given.refresh_token ?? row.refresh_token }
    if (await db.storeRefreshed(user, site.id, row.refresh_token, tokens)) {
      return { kind: 'token', token: tokens.access_token }
    }
    // Signed out or in again meanwhile, so nothing here would ever end the access just given.
    await revoke(user, site.origin, row.revocation_endpoint, tokens.refresh_token)
    return tokenOf(await db.get(user, site.id))
  }

  /** One refresh per person and site at a time: each ends the refresh token it uses. */
  const refresh = (user: string, site: Site, usedToken: string): Promise<Access> => {
    const key = JSON.stringify([user, site.id])
    const running =
      refreshing.get(key) ?? refreshOnce(user, site, usedToken).finally(() => refreshing.delete(key))
    refreshing.set(key, running)
    return running
  }

  const tokenFor = async (user: string, site: Site): Promise<Access> => {
    const row = await db.get(user, site.id)
    const isEnding = row?.expires_at !== undefined && row.expires_at.getTime() - now() < REFRESH_AHEAD_MS
    return row && isEnding && !row.needs_sign_in ? refresh(user, site, row.access_token) : tokenOf(row)
  }

  const askSignedIn = async (
    { origin }: Site,
    path: string,
    token: string,
  ): Promise<SignedInAnswer | { kind: 'refused' }> => {
    try {
      const response = await ask(origin, `${origin}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const location = response.headers.get('location') ?? ''
      if (REDIRECTS.has(response.status) && URL.canParse(location, origin)) {
        const target = new URL(location, origin)
        return target.origin === origin
          ? { kind: 'moved', path: `${target.pathname}${target.search}` }
          : { kind: 'failed' }
      }
      if (MISSING_STATUSES.has(response.status)) return { kind: 'missing' }
      const json = await jsonOf(response)
      if (response.status === 200 && json !== undefined) return { json, kind: 'json' }
      const isRefused = response.status === 401 && errorCode(json) === 'invalid_token'
      return { kind: isRefused ? 'refused' : 'failed' }
    } catch {
      return { kind: 'failed' }
    }
  }

  const disconnect = async (user: string, siteId: string): Promise<RecipeSite | null> => {
    const site = UUID_RE.test(siteId) ? await db.getSite(user, siteId) : null
    if (!site) return null
    const row = await db.get(user, siteId)
    if (row) await revokeRow(user, site.origin, row)
    const deleted = await db.delete(user, siteId)
    // A refresh that ran meanwhile replaced the token that was just revoked.
    if (deleted && deleted.access_token !== row?.access_token) await revokeRow(user, site.origin, deleted)
    return toRecipeSite(site)
  }

  return {
    callback: (query) => {
      const { iss } = isRecord(query) ? query : {}
      const config = getConfig()
      const page = `${config?.webHost ?? ''}/recipe-sites`
      return handOverToPage(query, { page, prefix: 'site' }, async (state) => {
        if (!config) return 'not_configured'
        const signIn = openSignIn(state, config)
        if (!signIn) return 'invalid_state'
        // RFC 9207: another collection may have been made to answer a sign-in that was started at this one.
        const { origin, sends_iss } = signIn.recipe_site
        const isAnswerOfSite = iss === undefined ? !sends_iss : iss === origin
        return isAnswerOfSite ? null : 'auth_failed'
      })
    },

    clientDocument: () => {
      const config = getConfig()
      return (
        config && {
          client_id: clientDocumentAddress(config),
          client_name: 'Aurboda',
          client_uri: config.webHost,
          grant_types: GRANT_TYPES,
          redirect_uris: [redirectUri(config)],
          response_types: ['code'],
          scope: SCOPE,
          token_endpoint_auth_method: 'none',
        }
      )
    },

    complete: async (user, code, state) => {
      const config = getConfig()
      if (!config) return { kind: 'not_configured' }
      const signIn = openSignIn(state, config)
      if (!signIn) return { kind: 'invalid_state' }
      if (signIn.user !== user) {
        await warn(user, 'auth', 'Recipe site sign-in started by another account was refused')
        return { kind: 'wrong_user' }
      }
      const { client_id, id, origin } = signIn.recipe_site
      const site = await byggvirSite(user, id)
      if (!('origin' in site)) return site
      if (site.origin !== origin) return { kind: 'invalid_state' }
      // The state can be sent again until it expires, and each time asks the collection.
      if (!budget.take(user)) return { kind: 'rate_limited' }
      const discovery = await discover(origin)
      if ('kind' in discovery) return discovery

      const { revocation_endpoint, token_endpoint } = discovery
      let given: RecipeSiteTokens | null = null
      const giveBack = async () => {
        if (given) await revoke(user, origin, revocation_endpoint, given.refresh_token ?? given.access_token)
      }
      try {
        const response = await postForm(origin, token_endpoint, {
          client_id,
          code,
          code_verifier: signIn.verifier,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri(config),
        })
        const json = await jsonOf(response)
        given = response.ok ? readTokens(json, now()) : null
        if (!given) throw new Error(answerText(response, json))
        if (!isRecord(json) || json.scope !== SCOPE) {
          await giveBack()
          return { kind: 'wrong_scope' }
        }
        const former = await db.get(user, id)
        const connected_at = new Date(now())
        await db.store(user, {
          ...given,
          client_id,
          connected_at,
          revocation_endpoint,
          scope: SCOPE,
          site_id: id,
          token_endpoint,
        })
        if (former) await revokeRow(user, origin, former)
        return {
          kind: 'connected',
          site: toRecipeSite(site, { connected_at, needs_sign_in: false, site_id: id }),
        }
      } catch (error) {
        const { access_token, refresh_token } = (given ?? {}) as Partial<RecipeSiteTokens>
        await logFailure(user, `Signing in to ${site.host} failed`, error, [
          code,
          signIn.verifier,
          state,
          access_token,
          refresh_token,
        ])
        await giveBack()
        return { kind: 'auth_failed' }
      }
    },

    disconnect,

    disconnectAll: async (user) => {
      await Promise.all((await db.states(user)).map(({ site_id }) => disconnect(user, site_id)))
    },

    readJson: async (user, site, path) => {
      const access = await tokenFor(user, site)
      if (access.kind !== 'token') return access
      const answer = await askSignedIn(site, path, access.token)
      if (answer.kind !== 'refused') return answer
      const renewed = await refresh(user, site, access.token)
      if (renewed.kind !== 'token') return renewed
      const again = await askSignedIn(site, path, renewed.token)
      if (again.kind !== 'refused') return again
      const isMarked = await db.markNeedsSignIn(user, site.id, renewed.token)
      return { kind: isMarked ? 'needs_sign_in' : 'failed' }
    },

    start: async (user, siteId) => {
      const config = getConfig()
      if (!config) return { kind: 'not_configured' }
      const site = await byggvirSite(user, siteId)
      if (!('origin' in site)) return site
      if (!budget.take(user)) return { kind: 'rate_limited' }
      const { id, origin } = site
      const discovery = await discover(origin)
      if ('kind' in discovery) return discovery
      const client_id = await clientIdFor(origin, discovery, config)
      if (typeof client_id !== 'string') return client_id

      const { challenge, verifier } = createPkcePair()
      const recipe_site = { client_id, id, origin, sends_iss: discovery.sends_iss }
      const params = {
        client_id,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        redirect_uri: redirectUri(config),
        response_type: 'code',
        scope: SCOPE,
        state: sealState({ iat: now(), recipe_site, user, verifier }, config.stateSecret),
      }
      const authorize = new URL(discovery.authorization_endpoint)
      for (const [name, value] of Object.entries(params)) authorize.searchParams.set(name, value)
      return { authorize_url: authorize.href, kind: 'started' }
    },

    states: async (user) => new Map((await db.states(user)).map((state) => [state.site_id, state])),
  }
}

let configured: RecipeSignInConfig | null = null

/** Called once at startup. Until then a sign-in is refused as not set up. */
export const configureRecipeSiteConnections = ({
  apiBaseUrl,
  sessionSecret,
  webHost,
}: {
  apiBaseUrl: string
  sessionSecret: string
  webHost: string
}): void => {
  const stateSecret = deriveKey(sessionSecret, 'recipe-site-state').toString('base64url')
  configured = { apiBaseUrl, stateSecret, webHost }
}

/** One instance for REST and MCP, so that they share the refreshes under way. */
export const recipeSiteConnections = createRecipeSiteConnections({
  auditWarn,
  budget: recipeBudget,
  config: () => configured,
  db: {
    delete: deleteRecipeSiteConnection,
    get: getRecipeSiteConnection,
    getSite: getRecipeSiteById,
    markNeedsSignIn: markRecipeSiteNeedsSignIn,
    states: listRecipeSiteConnectionStates,
    store: storeRecipeSiteConnection,
    storeRefreshed: storeRefreshedRecipeSiteTokens,
  },
  fetch: recipeFetches.fetchJson,
})
