import { afterEach, describe, expect, test, vi } from 'vitest'

import type { RecipeSiteConnectionRow } from '../../db/recipe-site-connections.ts'
import type { RecipeSiteRow } from '../../db/recipe-sites.ts'
import type { GuardedFetch, GuardedFetchInit } from '../guarded-fetch.ts'

import { deriveKey } from '../derived-keys.ts'
import { sealState } from '../oauth-state.ts'
import { createUserBudget } from './budget.ts'
import {
  configureRecipeSiteConnections,
  connectionFailure,
  createRecipeSiteConnections,
  type RecipeSiteConnectionsDb,
  recipeSiteConnections,
  type RecipeSignInConfig,
} from './connection.ts'

const ORIGIN = 'https://byggvir.example'
const API = 'https://aurboda.example/api'
const CLIENT_DOCUMENT = `${API}/recipe-sites/oauth/client.json`
const CALLBACK = `${API}/recipe-sites/oauth/callback`
const SECRET = 'state-secret'
const CONFIG: RecipeSignInConfig = {
  apiBaseUrl: API,
  stateSecret: SECRET,
  webHost: 'https://aurboda.example',
}
const START = Date.parse('2026-12-27T12:00:00Z')
const ID = '11111111-1111-4111-8111-111111111111'
const PLAIN_ID = '22222222-2222-4222-8222-222222222222'
const HOUR = 3_600_000

const DISCOVERY = {
  authorization_endpoint: `${ORIGIN}/oauth/authorize`,
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
  code_challenge_methods_supported: ['S256'],
  issuer: ORIGIN,
  registration_endpoint: `${ORIGIN}/oauth/register`,
  revocation_endpoint: `${ORIGIN}/oauth/revoke`,
  scopes_supported: ['recipes:read', 'recipes:write'],
  token_endpoint: `${ORIGIN}/oauth/token`,
}

const SITE: RecipeSiteRow = {
  created_at: new Date('2026-12-26T12:00:00Z'),
  host: 'byggvir.example',
  id: ID,
  kind: 'byggvir',
  name: 'Byggvir',
  origin: ORIGIN,
  search_kind: 'byggvir',
  sort_order: 0,
}

interface Request {
  form: Record<string, string>
  headers: Record<string, string>
  method: string
  url: string
}

type Answer = (request: Request) => Response | Promise<Response>

const requests: Request[] = []

const json = (body: unknown, status = 200) => Response.json(body, { status })
const invalidToken = () => json({ error: 'invalid_token' }, 401)

const recorded = (url: string | URL, init: GuardedFetchInit = {}): Request => ({
  form: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : {},
  headers: init.headers as Record<string, string>,
  method: init.method ?? 'GET',
  url: String(url),
})

const rowOf = (overrides: Partial<RecipeSiteConnectionRow> = {}): RecipeSiteConnectionRow => ({
  access_token: 'access-0',
  client_id: CLIENT_DOCUMENT,
  connected_at: new Date(START),
  expires_at: new Date(START + HOUR),
  needs_sign_in: false,
  refresh_token: 'refresh-0',
  revocation_endpoint: DISCOVERY.revocation_endpoint,
  scope: 'recipes:read',
  site_id: ID,
  token_endpoint: DISCOVERY.token_endpoint,
  ...overrides,
})

const fakeDb = (state: { row: RecipeSiteConnectionRow | null }): RecipeSiteConnectionsDb => ({
  delete: async () => {
    const { row } = state
    state.row = null
    return row
  },
  get: async () => state.row && { ...state.row },
  getSite: async (_user, id) => {
    if (id === PLAIN_ID) return { ...SITE, id, kind: 'site', search_kind: null }
    return id === ID ? SITE : null
  },
  markNeedsSignIn: async (_user, _id, accessToken) => {
    if (state.row?.access_token !== accessToken) return false
    state.row = { ...state.row, needs_sign_in: true }
    return true
  },
  states: async () => (state.row ? [state.row] : []),
  store: async (_user, connection) => {
    state.row = { ...connection, needs_sign_in: false }
  },
  storeRefreshed: async (_user, _id, used, tokens) => {
    if (state.row?.refresh_token !== used) return false
    state.row = { ...state.row, ...tokens, needs_sign_in: false }
    return true
  },
})

/** A collection that rotates its tokens as Byggvir does. `answers` replaces what one of its paths says. */
const setup = ({
  answers = {},
  config = CONFIG,
  limit = 30,
  row = null,
}: {
  answers?: Record<string, Answer>
  config?: RecipeSignInConfig | null
  limit?: number
  row?: RecipeSiteConnectionRow | null
} = {}) => {
  let time = START
  let given = 0
  const live = { access: row?.access_token ?? '', refresh: row?.refresh_token ?? '' }
  const state = { row }
  const tokens = () => {
    given++
    live.access = `access-${given}`
    live.refresh = `refresh-${given}`
    return json({
      access_token: live.access,
      expires_in: 3600,
      refresh_token: live.refresh,
      scope: 'recipes:read',
    })
  }
  const defaults: Record<string, Answer> = {
    '/.well-known/oauth-authorization-server': () => json(DISCOVERY),
    '/api/recipes': ({ headers }) =>
      headers.Authorization === `Bearer ${live.access}` ? json({ recipes: [] }) : invalidToken(),
    '/oauth/register': () => json({ client_id: 'byc_registered' }, 201),
    '/oauth/revoke': () => json({}),
    '/oauth/token': ({ form }) =>
      form.grant_type === 'refresh_token' && form.refresh_token !== live.refresh
        ? json({ error: 'invalid_grant' }, 400)
        : tokens(),
  }
  const fetch = vi.fn<GuardedFetch>(async (url, init) => {
    const request = recorded(url, init)
    requests.push(request)
    const { pathname } = new URL(request.url)
    return (answers[pathname] ?? defaults[pathname])(request)
  })
  const auditWarn = vi.fn(async () => undefined)
  const now = () => time
  const db = fakeDb(state)
  const connections = createRecipeSiteConnections({
    auditWarn,
    budget: createUserBudget({ limit, now, windowMs: 60_000 }),
    config: () => config,
    db,
    fetch,
    now,
  })
  const read = () => connections.readJson('alice', SITE, '/api/recipes')
  const start = async () => {
    const started = await connections.start('alice', ID)
    if (started.kind !== 'started') throw new Error(started.kind)
    const url = new URL(started.authorize_url)
    return { state: url.searchParams.get('state')!, url }
  }
  return {
    auditWarn,
    connections,
    db,
    live,
    pass: (ms: number) => (time += ms),
    read,
    start,
    state,
    tokens,
  }
}

const asked = (path: string) => requests.filter(({ url }) => new URL(url).pathname === path)
const revoked = () => asked('/oauth/revoke').map(({ form }) => form.token)

afterEach(() => {
  expect(requests.filter(({ url }) => new URL(url).origin !== ORIGIN)).toEqual([])
  requests.length = 0
})

describe('starting a sign-in', () => {
  test('sends the browser to the approval page, asking to read only, and stores nothing', async () => {
    const { start, state } = setup()
    const { url } = await start()
    expect(url.origin + url.pathname).toBe(DISCOVERY.authorization_endpoint)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_DOCUMENT,
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge_method: 'S256',
      redirect_uri: CALLBACK,
      response_type: 'code',
      scope: 'recipes:read',
      state: expect.any(String),
    })
    expect(state.row).toBeNull()
    expect(asked('/oauth/register')).toEqual([])
  })

  test.each<[string, object, RecipeSignInConfig]>([
    ['takes no client documents', { client_id_metadata_document_supported: false }, CONFIG],
    ['could not read ours, which is not on https', {}, { ...CONFIG, apiBaseUrl: 'http://localhost:3000' }],
  ])('registers with a collection that %s', async (_, discovery, config) => {
    const { start } = setup({
      answers: { '/.well-known/oauth-authorization-server': () => json({ ...DISCOVERY, ...discovery }) },
      config,
    })
    const { url } = await start()
    expect(url.searchParams.get('client_id')).toBe('byc_registered')
    expect(asked('/oauth/register')).toHaveLength(1)
  })

  test('registers anew when signing in again, since the collection may have forgotten the former app', async () => {
    const answers = {
      '/.well-known/oauth-authorization-server': () =>
        json({ ...DISCOVERY, client_id_metadata_document_supported: false }),
    }
    const { start } = setup({ answers, row: rowOf({ client_id: 'byc_former', needs_sign_in: true }) })
    expect((await start()).url.searchParams.get('client_id')).toBe('byc_registered')
  })

  test.each<[string, object, string]>([
    ['gives no read-only access', { scopes_supported: ['recipes:write'] }, 'old_byggvir'],
    ['says nothing of scopes', { scopes_supported: undefined }, 'old_byggvir'],
    ['has no S256', { code_challenge_methods_supported: ['plain'] }, 'no_pkce'],
    [
      'takes neither a document nor a registration',
      { client_id_metadata_document_supported: false, registration_endpoint: undefined },
      'no_client',
    ],
    ['approves elsewhere', { authorization_endpoint: 'https://evil.example/a' }, 'foreign_endpoints'],
    ['gives tokens elsewhere', { token_endpoint: 'https://evil.example/t' }, 'foreign_endpoints'],
    ['gives tokens over http', { token_endpoint: 'http://byggvir.example/t' }, 'foreign_endpoints'],
    ['revokes elsewhere', { revocation_endpoint: 'https://evil.example/r' }, 'foreign_endpoints'],
    ['registers elsewhere', { registration_endpoint: 'https://evil.example/r' }, 'foreign_endpoints'],
    ['has a port of its own', { token_endpoint: `${ORIGIN}:8443/t` }, 'foreign_endpoints'],
    ['has an issuer that is no address', { issuer: 'Byggvir <b>' }, 'foreign_endpoints'],
  ])('refuses a collection that %s', async (_, discovery, kind) => {
    const { connections } = setup({
      answers: { '/.well-known/oauth-authorization-server': () => json({ ...DISCOVERY, ...discovery }) },
    })
    expect(await connections.start('alice', ID)).toEqual({ kind })
  })

  test('names the address a collection calls itself by', async () => {
    const refusalFor = async (issuer: string) => {
      const answers = { '/.well-known/oauth-authorization-server': () => json({ ...DISCOVERY, issuer }) }
      const result = await setup({ answers }).connections.start('alice', ID)
      return result.kind === 'started' ? null : connectionFailure(result).error
    }
    expect(await refusalFor('https://moon.example')).toBe(
      'This collection calls itself https://moon.example. Add it by that address to sign in.',
    )
    expect(await refusalFor('https://www.byggvir.example')).toBe(
      'This collection calls itself https://www.byggvir.example. Remove it and add it by that address to sign in.',
    )
  })

  test('refuses what is not a listed collection, and one that does not answer', async () => {
    const { connections } = setup()
    expect(await connections.start('alice', PLAIN_ID)).toEqual({ kind: 'not_byggvir' })
    expect(await connections.start('alice', '99999999-9999-4999-8999-999999999999')).toEqual({
      kind: 'not_found',
    })
    expect(await connections.start('alice', 'nonsense')).toEqual({ kind: 'not_found' })
    expect(requests).toEqual([])

    const answers = {
      '/.well-known/oauth-authorization-server': () =>
        new Response(null, { headers: { location: 'https://evil.example/' }, status: 302 }),
    }
    expect(await setup({ answers }).connections.start('alice', ID)).toEqual({ kind: 'unreadable' })
  })

  test('counts as one recipe read, and is refused past those', async () => {
    const { connections } = setup({ limit: 1 })
    expect(await connections.start('alice', ID)).toMatchObject({ kind: 'started' })
    expect(await connections.start('alice', ID)).toEqual({ kind: 'rate_limited' })
  })
})

describe('before and after configuration', () => {
  test('unconfigured, nothing can be started and no document is served', async () => {
    const { connections } = setup({ config: null })
    expect(await connections.start('alice', ID)).toEqual({ kind: 'not_configured' })
    expect(await connections.complete('alice', 'code', 'state')).toEqual({ kind: 'not_configured' })
    expect(await connections.callback({ code: 'c', state: 's' })).toBe('/recipe-sites?error=not_configured')
    expect(connections.clientDocument()).toBeNull()
  })

  test('the shared instance is configured at startup, with a key of its own for the state', async () => {
    const sessionSecret = 'test-secret-key-32-bytes-long!!!'
    expect(recipeSiteConnections.clientDocument()).toBeNull()
    configureRecipeSiteConnections({ apiBaseUrl: API, sessionSecret, webHost: CONFIG.webHost })
    expect(recipeSiteConnections.clientDocument()).toEqual({
      client_id: CLIENT_DOCUMENT,
      client_name: 'Aurboda',
      client_uri: 'https://aurboda.example',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: [CALLBACK],
      response_types: ['code'],
      scope: 'recipes:read',
      token_endpoint_auth_method: 'none',
    })
    const recipe_site = { client_id: 'c', id: ID, origin: ORIGIN, sends_iss: false }
    const sealed = (secret: string) =>
      sealState({ iat: Date.now(), recipe_site, user: 'alice', verifier: 'v' }, secret)
    const own = deriveKey(sessionSecret, 'recipe-site-state').toString('base64url')
    expect(await recipeSiteConnections.callback({ code: 'c', state: sealed(own) })).toContain('site_code=c')
    expect(await recipeSiteConnections.callback({ code: 'c', state: sealed(sessionSecret) })).toBe(
      `${CONFIG.webHost}/recipe-sites?error=invalid_state`,
    )
  })
})

describe('the callback', () => {
  const PAGE = `${CONFIG.webHost}/recipe-sites`
  const withoutIss = {
    '/.well-known/oauth-authorization-server': () =>
      json({ ...DISCOVERY, authorization_response_iss_parameter_supported: undefined }),
  }

  test('hands the code and state to the page, asking and storing nothing', async () => {
    const { connections, start, state } = setup()
    const { state: sealed } = await start()
    requests.length = 0
    const target = new URL(await connections.callback({ code: 'c&1', iss: ORIGIN, state: sealed }))
    expect(target.origin + target.pathname).toBe(PAGE)
    expect(Object.fromEntries(target.searchParams)).toEqual({ site_code: 'c&1', site_state: sealed })
    expect(requests).toEqual([])
    expect(state.row).toBeNull()
  })

  test('refuses an answer of another collection than the one the sign-in was started at', async () => {
    const { connections, start } = setup()
    const { state } = await start()
    for (const iss of ['https://honest.example', '', [ORIGIN, ORIGIN], undefined]) {
      expect(await connections.callback({ code: 'c', iss, state })).toBe(`${PAGE}?error=auth_failed`)
    }
    expect(await connections.callback({ error: 'x', iss: 'https://honest.example', state })).toBe(
      `${PAGE}?error=auth_failed`,
    )
  })

  test('takes an answer without iss from a collection that did not promise one, but not a wrong one', async () => {
    const { connections, start } = setup({ answers: withoutIss })
    const { state } = await start()
    expect(await connections.callback({ code: 'c', state })).toContain('site_code=c')
    expect(await connections.callback({ code: 'c', iss: ORIGIN, state })).toContain('site_code=c')
    expect(await connections.callback({ code: 'c', iss: 'https://honest.example', state })).toBe(
      `${PAGE}?error=auth_failed`,
    )
  })

  test('refuses a declined sign-in and a state that does not open', async () => {
    const { connections, pass, start } = setup()
    const { state } = await start()
    expect(await connections.callback({ error: 'access_denied', iss: ORIGIN, state })).toBe(
      `${PAGE}?error=auth_failed`,
    )
    const expired = `${PAGE}?error=invalid_state`
    expect(await connections.callback({ code: 'c', iss: ORIGIN, state: `A${state}` })).toBe(expired)
    const ofAnother = sealState({ iat: START, user: 'alice', verifier: 'v' }, SECRET)
    expect(await connections.callback({ code: 'c', iss: ORIGIN, state: ofAnother })).toBe(expired)
    pass(10 * 60_000 + 1)
    expect(await connections.callback({ code: 'c', iss: ORIGIN, state })).toBe(expired)
  })
})

describe('completing a sign-in', () => {
  test('exchanges the code and stores the connection', async () => {
    const { connections, start, state } = setup()
    const { state: sealed } = await start()
    expect(await connections.complete('alice', 'the-code', sealed)).toMatchObject({
      kind: 'connected',
      site: {
        connection: { connected: true, connected_at: new Date(START).toISOString(), needs_sign_in: false },
        id: ID,
      },
    })
    expect(asked('/oauth/token')).toEqual([
      expect.objectContaining({
        form: {
          client_id: CLIENT_DOCUMENT,
          code: 'the-code',
          code_verifier: expect.stringMatching(/^[\w-]{43}$/),
          grant_type: 'authorization_code',
          redirect_uri: CALLBACK,
        },
        method: 'POST',
      }),
    ])
    expect(state.row).toEqual(rowOf({ access_token: 'access-1', refresh_token: 'refresh-1' }))
    expect(revoked()).toEqual([])
  })

  test('replaces a former connection and withdraws its access', async () => {
    const { connections, start, state } = setup({ row: rowOf({ needs_sign_in: true }) })
    const { state: sealed } = await start()
    expect(state.row).toMatchObject({ access_token: 'access-0' })
    await connections.complete('alice', 'code', sealed)
    expect(state.row).toMatchObject({ access_token: 'access-1', needs_sign_in: false })
    expect(revoked()).toEqual(['refresh-0'])
  })

  test('refuses a sign-in started by another user, and says so in their log', async () => {
    const { auditWarn, connections, start, state } = setup()
    const { state: sealed } = await start()
    requests.length = 0
    expect(await connections.complete('bob', 'code', sealed)).toEqual({ kind: 'wrong_user' })
    expect(auditWarn).toHaveBeenCalledWith('bob', 'auth', expect.stringContaining('another account'))
    expect(requests).toEqual([])
    expect(state.row).toBeNull()
  })

  test('refuses a state that is tampered with, old, or of another kind, and a site that is gone', async () => {
    const { connections, pass, start } = setup()
    const { state } = await start()
    requests.length = 0
    const sealed = (site?: Partial<{ id: string; origin: string }>) =>
      sealState(
        {
          iat: START,
          recipe_site: site && { client_id: 'c', id: ID, origin: ORIGIN, sends_iss: true, ...site },
          user: 'alice',
          verifier: 'v',
        },
        SECRET,
      )
    const complete = (value: string) => connections.complete('alice', 'code', value)
    expect(await complete(`A${state}`)).toEqual({ kind: 'invalid_state' })
    expect(await complete(sealed())).toEqual({ kind: 'invalid_state' })
    expect(await complete(sealed({ origin: 'https://evil.example' }))).toEqual({ kind: 'invalid_state' })
    expect(await complete(sealed({ id: PLAIN_ID }))).toEqual({ kind: 'not_byggvir' })
    expect(await complete(sealed({ id: ID.replaceAll('1', '9') }))).toEqual({ kind: 'not_found' })
    pass(10 * 60_000 + 1)
    expect(await complete(state)).toEqual({ kind: 'invalid_state' })
    expect(requests).toEqual([])
  })

  test.each<[string, unknown]>([
    ['wider', 'recipes:read recipes:write'],
    ['missing', undefined],
  ])('gives back access whose scope is %s', async (_, scope) => {
    const { connections, start, state } = setup({
      answers: {
        '/oauth/token': () => json({ access_token: 'a', expires_in: 3600, refresh_token: 'r', scope }),
      },
      row: rowOf(),
    })
    const { state: sealed } = await start()
    expect(await connections.complete('alice', 'code', sealed)).toEqual({ kind: 'wrong_scope' })
    expect(revoked()).toEqual(['r'])
    expect(state.row).toEqual(rowOf())
  })

  test('a failed exchange leaves the connection, and its log holds no secret', async () => {
    const { auditWarn, connections, start, state } = setup({
      answers: {
        '/oauth/token': ({ form }) => json({ error: `${form.code} ${form.code_verifier}` }, 400),
      },
      row: rowOf(),
    })
    const { state: sealed } = await start()
    expect(await connections.complete('alice', 'the-code', sealed)).toEqual({ kind: 'auth_failed' })
    expect(state.row).toEqual(rowOf())
    expect(auditWarn).toHaveBeenCalledWith('alice', 'auth', 'Signing in to byggvir.example failed', {
      error: 'HTTP 400 [REDACTED] [REDACTED]',
    })
  })

  test('gives back access that could not be stored', async () => {
    const { connections, db, start } = setup()
    const { state } = await start()
    db.store = async () => {
      throw new Error('the site is gone')
    }
    expect(await connections.complete('alice', 'code', state)).toEqual({ kind: 'auth_failed' })
    expect(revoked()).toEqual(['refresh-1'])
  })

  test('counts as one recipe read each time, since a state can be sent again', async () => {
    const { connections, start } = setup({ limit: 2 })
    const { state } = await start()
    expect(await connections.complete('alice', 'code', state)).toMatchObject({ kind: 'connected' })
    requests.length = 0
    expect(await connections.complete('alice', 'code', state)).toEqual({ kind: 'rate_limited' })
    expect(requests).toEqual([])
  })

  test('checks the collection again, so endpoints that moved since are refused', async () => {
    const answers: Record<string, Answer> = {}
    const { connections, start } = setup({ answers })
    const { state } = await start()
    answers['/.well-known/oauth-authorization-server'] = () =>
      json({ ...DISCOVERY, token_endpoint: 'https://evil.example/token' })
    expect(await connections.complete('alice', 'code', state)).toEqual({ kind: 'foreign_endpoints' })
  })
})

describe('reading with the token', () => {
  test('sends it, without refreshing one that lasts', async () => {
    const { read } = setup({ row: rowOf() })
    expect(await read()).toEqual({ json: { recipes: [] }, kind: 'json' })
    expect(requests.map(({ headers }) => headers.Authorization)).toEqual(['Bearer access-0'])
  })

  test('without a connection, or with one that ended, nothing is asked', async () => {
    expect(await setup().read()).toEqual({ kind: 'not_connected' })
    const ended = rowOf({ expires_at: new Date(START - 1), needs_sign_in: true })
    expect(await setup({ row: ended }).read()).toEqual({ kind: 'needs_sign_in' })
    expect(requests).toEqual([])
  })

  test('two readers share the refresh of a token that ends within a minute', async () => {
    const { pass, read, state } = setup({ row: rowOf() })
    pass(HOUR - 59_000)
    expect(await Promise.all([read(), read()])).toEqual([
      { json: { recipes: [] }, kind: 'json' },
      { json: { recipes: [] }, kind: 'json' },
    ])
    expect(asked('/oauth/token').map(({ form }) => form)).toEqual([
      { client_id: CLIENT_DOCUMENT, grant_type: 'refresh_token', refresh_token: 'refresh-0' },
    ])
    expect(state.row).toMatchObject({ access_token: 'access-1', refresh_token: 'refresh-1' })
  })

  test('the new tokens are stored before the new access token is used', async () => {
    const { db, read } = setup({ row: rowOf({ expires_at: new Date(START) }) })
    const store = db.storeRefreshed
    db.storeRefreshed = async (...args) => {
      expect(asked('/api/recipes')).toEqual([])
      return store(...args)
    }
    expect(await read()).toMatchObject({ kind: 'json' })
  })

  test('a refused token is refreshed once', async () => {
    const { live, read, state } = setup({ row: rowOf() })
    live.access = 'none'
    expect(await read()).toMatchObject({ kind: 'json' })
    expect(asked('/oauth/token')).toHaveLength(1)
    expect(state.row).toMatchObject({ access_token: 'access-1', needs_sign_in: false })
  })

  test('a second refusal asks the person to sign in again', async () => {
    const { read, state } = setup({ answers: { '/api/recipes': invalidToken }, row: rowOf() })
    expect(await read()).toEqual({ kind: 'needs_sign_in' })
    expect(asked('/api/recipes')).toHaveLength(2)
    expect(state.row?.needs_sign_in).toBe(true)
  })

  test.each<[string, () => Response]>([
    ['invalid_grant', () => json({ error: 'invalid_grant' }, 400)],
    ['401', () => new Response('', { status: 401 })],
  ])('a refresh refused with %s asks the person to sign in again', async (_, refuse) => {
    const row = rowOf({ expires_at: new Date(START) })
    const { read, state } = setup({ answers: { '/oauth/token': refuse }, row })
    expect(await read()).toEqual({ kind: 'needs_sign_in' })
    expect(state.row).toEqual({ ...row, needs_sign_in: true })
    expect(asked('/api/recipes')).toEqual([])
  })

  test.each<[string, Answer]>([
    ['answers 503', () => new Response('', { status: 503 })],
    [
      'cannot be reached',
      () => {
        throw new Error('ECONNREFUSED')
      },
    ],
    ['redirects', () => new Response(null, { headers: { location: 'https://evil.example' }, status: 307 })],
    ['answers something else', () => json({ hello: 1 })],
  ])('a refresh that %s changes nothing', async (_, answer) => {
    const row = rowOf({ expires_at: new Date(START) })
    const { read, state } = setup({ answers: { '/oauth/token': answer }, row })
    expect(await read()).toEqual({ kind: 'failed' })
    expect(state.row).toEqual(row)
  })

  test('tokens another process stored meanwhile are used', async () => {
    const { live, read, state } = setup({
      answers: {
        '/oauth/token': () => {
          state.row = rowOf({ access_token: 'theirs', refresh_token: 'their-refresh' })
          live.access = 'theirs'
          return json({ error: 'invalid_grant' }, 400)
        },
      },
      row: rowOf({ expires_at: new Date(START) }),
    })
    expect(await read()).toMatchObject({ kind: 'json' })
    expect(state.row).toMatchObject({ access_token: 'theirs', needs_sign_in: false })
  })

  test('access given to someone who signed out meanwhile is given back', async () => {
    const { read, state, tokens } = setup({
      answers: {
        '/oauth/token': () => {
          state.row = null
          return tokens()
        },
      },
      row: rowOf({ expires_at: new Date(START) }),
    })
    expect(await read()).toEqual({ kind: 'not_connected' })
    expect(revoked()).toEqual(['refresh-1'])
    expect(state.row).toBeNull()
  })

  test.each<[string, Answer]>([
    [
      'a redirect, which is not followed',
      () => new Response(null, { headers: { location: 'https://evil.example/x' }, status: 302 }),
    ],
    ['a 401 that is not about the token', () => new Response('Who are you?', { status: 401 })],
    ['a page', () => new Response('<html>')],
  ])('%s is a failure and says nothing of the sign-in', async (_, answer) => {
    const { read, state } = setup({ answers: { '/api/recipes': answer }, row: rowOf() })
    expect(await read()).toEqual({ kind: 'failed' })
    expect(state.row).toEqual(rowOf())
  })

  test.each([404, 410])('a %i says that there is nothing the person can see', async (status) => {
    const answers = { '/api/recipes': () => json({ error: 'not_found' }, status) }
    const { read, state } = setup({ answers, row: rowOf() })
    expect(await read()).toEqual({ kind: 'missing' })
    expect(state.row).toEqual(rowOf())
  })

  test.each([
    ['/r/new.json?key=k', '/r/new.json?key=k'],
    ['https://byggvir.example/r/new.json', '/r/new.json'],
  ])('a redirect to %s in the collection is told, not followed', async (location, path) => {
    const moved = () => new Response(null, { headers: { location }, status: 301 })
    const { read, state } = setup({ answers: { '/api/recipes': moved }, row: rowOf() })
    expect(await read()).toEqual({ kind: 'moved', path })
    expect(requests).toHaveLength(1)
    expect(state.row).toEqual(rowOf())
  })

  test('the token does not go to an address outside the collection', async () => {
    const { connections, state } = setup({ row: rowOf() })
    expect(await connections.readJson('alice', SITE, '.evil.example/api')).toEqual({ kind: 'failed' })
    expect(await connections.readJson('alice', SITE, '@evil.example/api')).toEqual({ kind: 'failed' })
    state.row = rowOf({ expires_at: new Date(START), token_endpoint: 'https://evil.example/token' })
    expect(await connections.readJson('alice', SITE, '/api/recipes')).toEqual({ kind: 'failed' })
    expect(requests).toEqual([])
  })
})

describe('signing out', () => {
  test('withdraws the access and forgets it', async () => {
    const { connections, state } = setup({ row: rowOf() })
    expect(await connections.states('alice')).toEqual(
      new Map([[ID, expect.objectContaining({ site_id: ID })]]),
    )
    expect(await connections.disconnect('alice', ID)).toMatchObject({
      connection: { connected: false, needs_sign_in: false },
      id: ID,
    })
    expect(revoked()).toEqual(['refresh-0'])
    expect(state.row).toBeNull()
  })

  test('a collection that does not answer does not stop it', async () => {
    const { auditWarn, connections, state } = setup({
      answers: { '/oauth/revoke': ({ form }) => json({ error: form.token }, 500) },
      row: rowOf(),
    })
    expect(await connections.disconnect('alice', ID)).toMatchObject({ id: ID })
    expect(state.row).toBeNull()
    expect(auditWarn).toHaveBeenCalledWith('alice', 'auth', expect.any(String), {
      error: 'HTTP 500 [REDACTED]',
    })
  })

  test('also withdraws tokens that a refresh stored meanwhile', async () => {
    const { connections, state } = setup({
      answers: {
        '/oauth/revoke': () => {
          if (state.row) state.row = rowOf({ access_token: 'access-9', refresh_token: 'refresh-9' })
          return json({})
        },
      },
      row: rowOf(),
    })
    await connections.disconnect('alice', ID)
    expect(revoked()).toEqual(['refresh-0', 'refresh-9'])
  })

  test('signs out of every site at once, for an account that is deleted', async () => {
    const { connections, db, state } = setup({ row: rowOf() })
    await connections.disconnectAll('alice')
    expect(revoked()).toEqual(['refresh-0'])
    expect(state.row).toBeNull()
    expect(await db.states('alice')).toEqual([])
    await connections.disconnectAll('alice')
    expect(revoked()).toHaveLength(1)
  })

  test('is no error when not signed in, and unknown for an unknown site', async () => {
    const { connections } = setup()
    expect(await connections.disconnect('alice', ID)).toMatchObject({ id: ID })
    expect(await connections.disconnect('alice', 'nonsense')).toBeNull()
    expect(requests).toEqual([])
  })
})
