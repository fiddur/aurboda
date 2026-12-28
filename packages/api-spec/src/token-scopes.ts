export const sourceTokenScopes = ['source:owntracks', 'source:scrobbles', 'source:activitywatch'] as const

/** Makes a token good for one receiver of data and nothing else. */
export type SourceTokenScope = (typeof sourceTokenScopes)[number]

export const tokenScopes = [...sourceTokenScopes] as const

/** What a named API token may be limited to. A token without scopes has full access. */
export type TokenScope = (typeof tokenScopes)[number]

/** What an operation asks of an API token: a scope, or a token without scopes. */
export type TokenNeed = TokenScope | 'full'

export const tokenScopeInfo: Readonly<Record<TokenScope, { name: string; label: string }>> = {
  'source:activitywatch': { label: 'Send app usage from ActivityWatch', name: 'ActivityWatch' },
  'source:owntracks': { label: 'Send your location from OwnTracks', name: 'OwnTracks' },
  'source:scrobbles': { label: 'Send scrobbles and read them back', name: 'scrobbler apps' },
}

export const fullAccessLabel = 'Read and change all your data'

export const isTokenScope = (name: string): name is TokenScope =>
  (tokenScopes as readonly string[]).includes(name)

export const isSourceTokenScope = (name: string): name is SourceTokenScope =>
  (sourceTokenScopes as readonly string[]).includes(name)

/** Only `null` is full access: an empty list, or a scope this version does not know, opens nothing. */
export const tokenScopesAllow = (scopes: readonly string[] | null, need: TokenNeed): boolean =>
  scopes === null || (need !== 'full' && scopes.includes(need))

/**
 * `POST /ownTracks` and the scrobble receivers authenticate their requests themselves, so they name
 * their scope in their own routers and are not here.
 */
const OPERATION_SCOPES: ReadonlyMap<string, TokenScope> = new Map([
  ['POST /sync/activitywatch', 'source:activitywatch'],
])

/** What a bearer operation asks of an API token: full access for every operation not listed. */
export const requiredTokenScope = (method: string, path: string): TokenNeed => {
  const operationPath = path.endsWith('/') ? path.slice(0, -1) : path
  return OPERATION_SCOPES.get(`${method.toUpperCase()} ${operationPath}`) ?? 'full'
}
