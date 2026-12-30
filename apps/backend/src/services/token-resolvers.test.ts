import { globSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const SRC = `${import.meta.dirname}/..`

const HOW_TO_ADD =
  'A new place resolves a credential. Say what scope it needs from an API token, test that a token for another source is refused, then add it here.'

const sources = globSync('**/*.ts', { cwd: SRC })
  .filter((path) => !/^test\/|\.test\.ts$|\/test-fixtures\.ts$/.test(path))
  .map((path) => ({ path, text: readFileSync(`${SRC}/${path}`, 'utf8') }))

const filesWith = (pattern: RegExp): string[] =>
  sources
    .filter(({ text }) => pattern.test(text))
    .map(({ path }) => path)
    .sort()

describe('the places that resolve a credential', () => {
  test('finds the sources', () => {
    expect(sources.length).toBeGreaterThan(300)
  })

  test('are the only ones that read the Authorization header of a request', () => {
    const reads =
      /\bheaders\??\.authorization\b|\bheaders\??\.?\[\s*['"`]authorization['"`]\s*\]|\.(?:get|header)\(\s*['"`]authorization['"`]\s*\)|\bauthorization\b[^{}]*\}\s*=\s*\w+\.headers\b|\bheaders\s*:\s*\{[^{}]*\bauthorization\s*[,}]|\brawHeaders\b/i
    expect(filesWith(reads), HOW_TO_ADD).toEqual([
      'api/middleware.ts',
      'api/rate-limit-middleware.ts',
      'api/scoped-auth.ts',
      'integrations/health-bridge/router.ts',
      'integrations/owntracks/router.ts',
      'integrations/scrobble-receiver/listenbrainz-router.ts',
      'mcp.ts',
      'services/bearer-user.ts',
    ])
  })

  test('ask for the token of a request only where a session is swapped, read about or checked again', () => {
    expect(filesWith(/\baskingToken\(/), HOW_TO_ADD).toEqual([
      'api/auth-routes.ts',
      'routes/account-router.ts',
      'routes/notifications-router.ts',
      'routes/oidc-router.ts',
      'routes/webauthn-router.ts',
    ])
  })

  test('ask whether a session has ended only where one is swapped or changes a way in', () => {
    expect(filesWith(/\bisSignedIn\(/), HOW_TO_ADD).toEqual([
      'api/auth-routes.ts',
      'services/password-change.ts',
      'services/ways-in.ts',
    ])
  })

  test('are the only ones that turn a session or OAuth token into a user', () => {
    expect(
      filesWith(/\b(?:getUsernameFromToken|readToken|sessionUser|validateAccessToken|validateScopedToken)\b/),
      HOW_TO_ADD,
    ).toEqual([
      'api/auth-routes.ts',
      'api/scoped-auth.ts',
      'auth.ts',
      'mcp.ts',
      'services/bearer-user.ts',
      'services/oauth.ts',
      'services/web-push.ts',
    ])
  })

  test('are the only ones that look an API token up or authorize one', () => {
    expect(filesWith(/\b(?:findApiTokenByHash|createApiTokenAuth|authorizeApiToken)\b/), HOW_TO_ADD).toEqual([
      'api.ts',
      'integrations/owntracks/router.ts',
      'integrations/scrobble-receiver/receive.ts',
      'mcp.ts',
      'services/api-tokens.ts',
      'services/central-api-tokens.ts',
    ])
  })

  test('are the only ones that can be handed a resolver of API tokens', () => {
    expect(filesWith(/\b(?:ApiTokenAuth|BearerAuth)\b/), HOW_TO_ADD).toEqual([
      'api/middleware.ts',
      'api/rate-limit-middleware.ts',
      'integrations/owntracks/router.ts',
      'integrations/scrobble-receiver/receive.ts',
      'mcp.ts',
      'services/api-tokens.ts',
      'services/bearer-user.ts',
    ])
  })

  test('take a user from a verdict: only the audit log asks whose token it is', () => {
    expect(filesWith(/\.holder\(/), HOW_TO_ADD).toEqual(['api/middleware.ts'])
  })
})
