export const sourceTokenScopes = ['source:owntracks', 'source:scrobbles', 'source:activitywatch'] as const

/** Makes a token good for one receiver of data and nothing else. */
export type SourceTokenScope = (typeof sourceTokenScopes)[number]

export const writeTokenScopes = [
  'write:activities',
  'write:body',
  'write:food',
  'write:journal',
  'write:locations',
  'write:screen',
  'write:social',
  'write:sources',
  'write:settings',
] as const

/** Opens the changes of one area of the account. It does not open reading. */
export type WriteTokenScope = (typeof writeTokenScopes)[number]

export const tokenScopes = [...sourceTokenScopes, 'read', ...writeTokenScopes, 'account', 'admin'] as const

/** What a named API token may be limited to. A token without scopes has full access. */
export type TokenScope = (typeof tokenScopes)[number]

/**
 * What an operation asks of an API token. `unlisted` is an operation nobody chose a scope for, or one that no token
 * may do: a token with scopes is refused, whatever they are.
 */
export type TokenNeed = TokenScope | 'unlisted'

/**
 * What `used_scopes` holds of a use from before the needs were told apart, and of one that an older version
 * serves beside this one: anything but a source.
 */
export const LEGACY_FULL_USE = 'full'

export const fullAccessLabel = 'Read and change all your data'

export const tokenScopeInfo: Readonly<Record<TokenScope, { name: string; label: string }>> = {
  account: { label: fullAccessLabel, name: 'your whole account' },
  admin: { label: 'Run this server', name: 'server administration' },
  read: { label: 'Read all your data', name: 'reading your data' },
  'source:activitywatch': { label: 'Send app usage from ActivityWatch', name: 'ActivityWatch' },
  'source:owntracks': { label: 'Send your location from OwnTracks', name: 'OwnTracks' },
  'source:scrobbles': { label: 'Send scrobbles and read them back', name: 'scrobbler apps' },
  'write:activities': { label: 'Change activities and check-ins', name: 'activities' },
  'write:body': { label: 'Change body metrics and lab reports', name: 'body metrics' },
  'write:food': { label: 'Change meals and food items', name: 'food' },
  'write:journal': { label: 'Change the journal and people', name: 'the journal' },
  'write:locations': { label: 'Change named places', name: 'places' },
  'write:screen': { label: 'Change screen time and media', name: 'screen time' },
  'write:settings': { label: 'Change settings', name: 'settings' },
  'write:social': { label: 'Post, follow and share as you', name: 'the feed' },
  'write:sources': { label: 'Connect, sync and import data sources', name: 'data sources' },
}

export const isTokenScope = (name: string): name is TokenScope =>
  (tokenScopes as readonly string[]).includes(name)

export const isSourceTokenScope = (name: string): name is SourceTokenScope =>
  (sourceTokenScopes as readonly string[]).includes(name)

/** Scopes that are given alone: a source opens nothing else, and the whole account leaves nothing to add. */
export const isLoneTokenScope = (scope: TokenScope): boolean =>
  scope === 'account' || isSourceTokenScope(scope)

/** Whoever may push records under `/sync/` may also push what the ActivityWatch agent does. */
const alsoAllowedBy = (need: TokenNeed): TokenScope | null =>
  need === 'source:activitywatch' ? 'write:sources' : null

/**
 * `null` is full access, and `account` the same without running the server. An empty list, or a scope this version does
 * not know, opens nothing.
 */
export const tokenScopesAllow = (scopes: readonly string[] | null, need: TokenNeed): boolean => {
  if (scopes === null) return true
  if (need === 'unlisted') return false
  if (need !== 'admin' && scopes.includes('account')) return true
  const wider = alsoAllowedBy(need)
  return scopes.includes(need) || (wider !== null && scopes.includes(wider))
}

/** Whether a change of scopes lets a token do something it could not do before. */
export const tokenScopesWiden = (from: readonly string[] | null, to: readonly string[] | null): boolean =>
  tokenScopes.some((need) => tokenScopesAllow(to, need) && !tokenScopesAllow(from, need))

/** Whether a token gets in at `/mcp` at all. What it finds there is decided per tool. */
export const tokenScopesOpenMcp = (scopes: readonly string[] | null): boolean =>
  scopes === null || scopes.some((scope) => isTokenScope(scope) && !isSourceTokenScope(scope))
