import type { CentralDb, OAuthAuthorizationCode, OAuthClient, OAuthToken } from '../services/central-db.ts'

/** The OAuth tables of the central database in memory, live by the clock `now`. */
export const createFakeOAuthDb = (now: () => number = Date.now) => {
  const clients: OAuthClient[] = []
  const codes: OAuthAuthorizationCode[] = []
  const tokens: OAuthToken[] = []
  const live = (token: OAuthToken) =>
    !token.revoked && (token.expires_at === null || token.expires_at.getTime() > now())
  const isApp = (clientId: string) => clients.some((c) => c.client_id === clientId && c.scopes !== null)

  const centralDb = {
    consumeAuthorizationCode: async (stored, clientId) => {
      const found = codes.find(
        (c) =>
          stored.includes(c.code) && c.client_id === clientId && !c.used && c.expires_at.getTime() > now(),
      )
      if (!found) return null
      found.used = true
      return found
    },
    createOAuthClient: async (client) => {
      clients.push({
        client_secret_hash: null,
        scopes: null,
        website: null,
        ...client,
        created_at: new Date(now()),
      })
    },
    getOAuthClient: async (id) => clients.find((c) => c.client_id === id) ?? null,
    getLastOAuthScope: async (username, clientId) =>
      tokens
        .filter((t) => t.username === username && t.client_id === clientId)
        .toSorted((a, b) => b.created_at.getTime() - a.created_at.getTime())[0]?.scope,
    getOAuthToken: async (stored) => {
      const found = tokens.find((t) => stored.includes(t.token) && live(t))
      if (!found) return null
      const for_app = isApp(found.client_id)
      return found.scope === null && for_app ? null : { ...found, for_app }
    },
    grantOAuthAccess: async ({ client_id, scope, username }, next) => {
      const isReplaced = (row: OAuthAuthorizationCode | OAuthToken) =>
        row.client_id === client_id && row.username === username && row.scope !== scope
      for (const code of codes.filter(isReplaced)) code.used = true
      for (const token of tokens.filter(isReplaced)) token.revoked = true
      tokens.push(...next.map((token) => ({ ...token })))
    },
    listOAuthConnections: async (username) =>
      clients.flatMap(({ client_id, client_name, website }) => {
        const own = tokens.filter((t) => t.username === username && t.client_id === client_id)
        if (!own.some(live)) return []
        const connected_at = new Date(Math.min(...own.map((t) => t.created_at.getTime())))
        const for_app = isApp(client_id)
        const held = own.filter(live).map((t) => t.scope)
        const granted = held.filter((scope) => scope !== null)
        const isWhole = granted.length === 0 || (!for_app && held.includes(null))
        const scopes = isWhole ? null : [...new Set(granted)].join(' ')
        return [{ client_id, client_name, connected_at, for_app, scopes, website }]
      }),
    revokeOAuthToken: async (stored) => {
      const found = tokens.filter((t) => stored.includes(t.token))
      for (const token of found) token.revoked = true
      return found.length > 0
    },
    rotateOAuthRefreshToken: async (old, next) => {
      const refresh = tokens.find((t) => t.token === old.token && live(t))
      if (!refresh) return false
      refresh.revoked = true
      for (const token of tokens) if (token.token === old.parent_token) token.revoked = true
      tokens.push(...next.map((token) => ({ ...token })))
      return true
    },
    disconnectOAuthClient: async (username, clientId) => {
      for (const code of codes) {
        if (code.username === username && code.client_id === clientId) code.used = true
      }
      const found = tokens.filter((t) => t.username === username && t.client_id === clientId && live(t))
      for (const token of found) token.revoked = true
      return found.length
    },
    saveAuthorizationCode: async (code) => {
      codes.push({ ...code, used: false })
    },
    saveOAuthToken: async (token) => {
      tokens.push({ ...token })
    },
  } satisfies Partial<CentralDb>

  return { centralDb: centralDb as unknown as CentralDb, clients, codes, tokens }
}
