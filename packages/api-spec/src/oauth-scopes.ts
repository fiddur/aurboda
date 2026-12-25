/**
 * What an app a user connects may ask for. An MCP client has no scope: it gets the whole account.
 */
export const oauthScopes = ['profile', 'read:accounts', 'write:statuses'] as const

export type OAuthScope = (typeof oauthScopes)[number]

/** What each scope lets the app do, for the consent page and the connected apps list. */
export const oauthScopeLabels: Readonly<Record<OAuthScope, string>> = {
  profile: 'See your name and picture',
  'read:accounts': 'See your name and picture',
  'write:statuses': 'Publish, edit and delete posts as you',
}

export const isOAuthScope = (name: string): name is OAuthScope =>
  (oauthScopes as readonly string[]).includes(name)

/** The distinct names in a space-separated scope parameter, in the order given, unknown ones included. */
export const parseOAuthScopes = (text: string): string[] => [
  ...new Set(text.split(/\s+/).filter((name) => name !== '')),
]

export const unknownOAuthScopes = (text: string): string[] =>
  parseOAuthScopes(text).filter((name) => !isOAuthScope(name))

export const hasOAuthScope = (granted: readonly string[], wanted: OAuthScope): boolean =>
  granted.includes(wanted)
