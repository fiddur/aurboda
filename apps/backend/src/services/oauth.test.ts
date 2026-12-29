import type { McpClientAccess } from '@aurboda/api-spec'

import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb, FoundOAuthToken, OAuthAuthorizationCode, OAuthClient } from './central-db.ts'

import { createFakeOAuthDb } from '../test/fake-oauth-db.ts'
import {
  authorizeClient,
  disconnectClient,
  exchangeAppCode,
  exchangeAuthorizationCode,
  getClientInfo,
  isOAuthAccessToken,
  listConnections,
  refreshAccessToken,
  registerApp,
  type RegisterAppInput,
  registerClient,
  revokeAppToken,
  storedReadToken,
  storedScopedCode,
  storedToken,
  type TokenResult,
  validateAccessToken,
  validateScopedToken,
  verifyApp,
  verifyClientSecret,
} from './oauth.ts'

const createMockCentralDb = () =>
  ({
    createOAuthClient: vi.fn(),
    getOAuthClient: vi.fn(),
    saveAuthorizationCode: vi.fn(),
    consumeAuthorizationCode: vi.fn(),
    saveOAuthToken: vi.fn(),
    getOAuthToken: vi.fn(),
    getLastOAuthScope: vi.fn(),
    grantOAuthAccess: vi.fn(),
    revokeOAuthToken: vi.fn(),
    rotateOAuthRefreshToken: vi.fn(),
    cleanupExpiredOAuth: vi.fn(),
  }) as unknown as CentralDb & {
    createOAuthClient: ReturnType<typeof vi.fn>
    getOAuthClient: ReturnType<typeof vi.fn>
    saveAuthorizationCode: ReturnType<typeof vi.fn>
    consumeAuthorizationCode: ReturnType<typeof vi.fn>
    saveOAuthToken: ReturnType<typeof vi.fn>
    getOAuthToken: ReturnType<typeof vi.fn>
    getLastOAuthScope: ReturnType<typeof vi.fn>
    grantOAuthAccess: ReturnType<typeof vi.fn>
    revokeOAuthToken: ReturnType<typeof vi.fn>
    rotateOAuthRefreshToken: ReturnType<typeof vi.fn>
    cleanupExpiredOAuth: ReturnType<typeof vi.fn>
  }

const makePkce = () => {
  const verifier = 'test-code-verifier-that-is-long-enough'
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

describe('oauth service', () => {
  let mockDb: ReturnType<typeof createMockCentralDb>
  let deps: { centralDb: CentralDb }

  beforeEach(() => {
    vi.clearAllMocks()
    mockDb = createMockCentralDb()
    deps = { centralDb: mockDb }
  })

  describe('registerClient', () => {
    test('creates client with generated client_id', async () => {
      const result = await registerClient(deps, {
        client_name: 'Test Client',
        redirect_uris: ['https://example.com/callback'],
      })

      expect(result.client_id).toMatch(/^aur_/)
      expect(result.client_name).toBe('Test Client')
      expect(result.redirect_uris).toEqual(['https://example.com/callback'])
      expect(result.token_endpoint_auth_method).toBe('none')
      expect(mockDb.createOAuthClient).toHaveBeenCalledWith(
        expect.objectContaining({ client_name: 'Test Client' }),
      )
    })
  })

  describe('authorizeClient', () => {
    const client: OAuthClient = {
      client_id: 'aur_test',
      client_name: 'Test',
      redirect_uris: ['https://example.com/cb?keep=1'],
      token_endpoint_auth_method: 'none',
      client_secret_hash: null,
      scopes: null,
      website: null,
      created_at: new Date(),
    }
    const params = {
      client_id: 'aur_test',
      username: 'testuser',
      redirect_uri: 'https://example.com/cb?keep=1',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
    }

    test('answers the redirect URI carrying the saved code and the state', async () => {
      mockDb.getOAuthClient.mockResolvedValue(client)

      const result = await authorizeClient(deps, { ...params, state: 's1' })

      expect(result.ok).toBe(true)
      const url = new URL(result.ok ? result.redirect_url : '')
      expect(url.searchParams.get('keep')).toBe('1')
      expect(url.searchParams.get('state')).toBe('s1')
      expect(mockDb.saveAuthorizationCode).toHaveBeenCalledWith(
        expect.objectContaining({
          client_id: 'aur_test',
          code: url.searchParams.get('code'),
          code_challenge: 'challenge',
          username: 'testuser',
        }),
      )
    })

    test('omits state when none is given', async () => {
      mockDb.getOAuthClient.mockResolvedValue(client)

      const result = await authorizeClient(deps, params)

      expect(result.ok && new URL(result.redirect_url).searchParams.has('state')).toBe(false)
    })

    test.each([
      ['an unknown client', null, {}, 'Unknown client_id'],
      [
        'an unregistered redirect URI',
        client,
        { redirect_uri: 'https://evil.com/cb' },
        'Invalid redirect_uri',
      ],
      [
        'a registered redirect URI the browser would run as script',
        { ...client, redirect_uris: ['javascript://client.test/%0aalert(1)'] },
        { redirect_uri: 'javascript://client.test/%0aalert(1)' },
        'Invalid redirect_uri',
      ],
      [
        'a registered redirect URI that is not a URL',
        { ...client, redirect_uris: ['not a url'] },
        { redirect_uri: 'not a url' },
        'Invalid redirect_uri',
      ],
      [
        'a plain challenge',
        client,
        { code_challenge_method: 'plain' },
        'Only S256 code_challenge_method is supported',
      ],
    ])('refuses %s without saving a code', async (_name, found, override, error) => {
      mockDb.getOAuthClient.mockResolvedValue(found)

      expect(await authorizeClient(deps, { ...params, ...override })).toEqual({ error, ok: false })
      expect(mockDb.saveAuthorizationCode).not.toHaveBeenCalled()
    })
  })

  describe('getClientInfo', () => {
    test('answers the client without its storage details', async () => {
      mockDb.getOAuthClient.mockResolvedValue({
        client_id: 'aur_test',
        client_name: 'Test',
        redirect_uris: ['https://example.com/cb'],
        scopes: null,
        token_endpoint_auth_method: 'none',
        created_at: new Date(),
      })

      expect(await getClientInfo(deps, 'alice', 'aur_test')).toEqual({
        client_id: 'aur_test',
        client_name: 'Test',
        redirect_uris: ['https://example.com/cb'],
      })
    })

    test('answers null for an unknown client', async () => {
      mockDb.getOAuthClient.mockResolvedValue(null)

      expect(await getClientInfo(deps, 'alice', 'nope')).toBeNull()
    })
  })

  describe('exchangeAuthorizationCode', () => {
    test('exchanges valid code for tokens', async () => {
      const pkce = makePkce()
      const authCode: OAuthAuthorizationCode = {
        code: 'test-code',
        client_id: 'aur_test',
        username: 'testuser',
        redirect_uri: 'https://example.com/cb',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        scope: null,
        expires_at: new Date(Date.now() + 600_000),
        used: true,
      }
      mockDb.consumeAuthorizationCode.mockResolvedValue(authCode)

      const result = await exchangeAuthorizationCode(deps, {
        code: 'test-code',
        client_id: 'aur_test',
        redirect_uri: 'https://example.com/cb',
        code_verifier: pkce.verifier,
      })

      expect(result).toEqual({
        access_token: expect.stringMatching(/^aur_at_/),
        expires_in: 3600,
        refresh_token: expect.stringMatching(/^aur_rt_/),
        token_type: 'bearer',
      })
      expect(mockDb.grantOAuthAccess).toHaveBeenCalledExactlyOnceWith(authCode, [
        expect.objectContaining({ scope: null, token_type: 'access' }),
        expect.objectContaining({ scope: null, token_type: 'refresh' }),
      ])
    })

    test('rejects invalid code', async () => {
      mockDb.consumeAuthorizationCode.mockResolvedValue(null)

      await expect(
        exchangeAuthorizationCode(deps, {
          code: 'invalid',
          client_id: 'aur_test',
          redirect_uri: 'https://example.com/cb',
          code_verifier: 'anything',
        }),
      ).rejects.toThrow('Invalid or expired authorization code')
    })

    test('rejects bad PKCE verifier', async () => {
      const pkce = makePkce()
      mockDb.consumeAuthorizationCode.mockResolvedValue({
        code: 'test-code',
        client_id: 'aur_test',
        username: 'testuser',
        redirect_uri: 'https://example.com/cb',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        expires_at: new Date(Date.now() + 600_000),
        used: true,
      })

      await expect(
        exchangeAuthorizationCode(deps, {
          code: 'test-code',
          client_id: 'aur_test',
          redirect_uri: 'https://example.com/cb',
          code_verifier: 'wrong-verifier',
        }),
      ).rejects.toThrow('PKCE verification failed')
    })
  })

  describe('refreshAccessToken', () => {
    test('rotates tokens on valid refresh', async () => {
      const oldRefresh: FoundOAuthToken = {
        token: 'aur_rt_old',
        token_type: 'refresh',
        client_id: 'aur_test',
        username: 'testuser',
        expires_at: new Date(Date.now() + 86400_000),
        revoked: false,
        parent_token: 'aur_at_old',
        for_app: false,
        scope: null,
        created_at: new Date(),
      }
      mockDb.getOAuthToken.mockResolvedValue(oldRefresh)
      mockDb.rotateOAuthRefreshToken.mockResolvedValue(true)

      const result = await refreshAccessToken(deps, {
        refresh_token: 'aur_rt_old',
        client_id: 'aur_test',
      })

      expect(result.access_token).toMatch(/^aur_at_/)
      expect(result.refresh_token).toMatch(/^aur_rt_/)
      const owner = { client_id: 'aur_test', revoked: false, scope: null, username: 'testuser' }
      const access = storedToken(result.access_token)
      expect(mockDb.rotateOAuthRefreshToken.mock.calls).toEqual([
        [
          oldRefresh,
          [
            expect.objectContaining({ ...owner, parent_token: null, token: access, token_type: 'access' }),
            expect.objectContaining({
              ...owner,
              parent_token: access,
              token: storedToken(result.refresh_token),
              token_type: 'refresh',
            }),
          ],
        ],
      ])
      expect(mockDb.saveOAuthToken).not.toHaveBeenCalled()
    })

    test('rejects invalid refresh token', async () => {
      mockDb.getOAuthToken.mockResolvedValue(null)

      await expect(
        refreshAccessToken(deps, { refresh_token: 'invalid', client_id: 'aur_test' }),
      ).rejects.toThrow('Invalid or expired refresh token')
    })

    test('rejects client_id mismatch', async () => {
      mockDb.getOAuthToken.mockResolvedValue({
        token: 'aur_rt_old',
        token_type: 'refresh',
        client_id: 'aur_other',
        username: 'testuser',
        for_app: false,
        scope: null,
        expires_at: new Date(Date.now() + 86400_000),
        revoked: false,
        parent_token: null,
        created_at: new Date(),
      })

      await expect(
        refreshAccessToken(deps, { refresh_token: 'aur_rt_old', client_id: 'aur_test' }),
      ).rejects.toThrow('client_id mismatch')
    })
  })

  describe('validateAccessToken', () => {
    test('returns username for valid access token', async () => {
      mockDb.getOAuthToken.mockResolvedValue({
        token: 'aur_at_test',
        token_type: 'access',
        client_id: 'aur_test',
        username: 'testuser',
        for_app: false,
        scope: null,
        expires_at: new Date(Date.now() + 3600_000),
        revoked: false,
        parent_token: null,
        created_at: new Date(),
      })

      const result = await validateAccessToken(deps, 'aur_at_test')

      expect(result).toEqual({ scopes: null, username: 'testuser' })
    })

    test('returns null for invalid token', async () => {
      mockDb.getOAuthToken.mockResolvedValue(null)

      const result = await validateAccessToken(deps, 'invalid')

      expect(result).toBeNull()
    })

    test('returns null for refresh token', async () => {
      mockDb.getOAuthToken.mockResolvedValue({
        token: 'aur_rt_test',
        token_type: 'refresh',
        client_id: 'aur_test',
        username: 'testuser',
        for_app: false,
        scope: null,
        expires_at: new Date(Date.now() + 86400_000),
        revoked: false,
        parent_token: null,
        created_at: new Date(),
      })

      const result = await validateAccessToken(deps, 'aur_rt_test')

      expect(result).toBeNull()
    })
  })

  describe('isOAuthAccessToken', () => {
    test('returns true for aur_at_ prefix', () => {
      expect(isOAuthAccessToken('aur_at_something')).toBe(true)
    })

    test('returns false for AES token', () => {
      expect(isOAuthAccessToken('abc123-def456-ghi789')).toBe(false)
    })

    test('returns false for refresh token', () => {
      expect(isOAuthAccessToken('aur_rt_something')).toBe(false)
    })
  })
})

describe('apps and stored tokens', () => {
  const HOUR = 3_600_000
  const whole = { scopes: null, username: 'alice' }
  const readOnly = { scopes: ['read'], username: 'alice' }
  const redirect_uri = 'https://comments.example/callback'
  const appInput: RegisterAppInput = {
    client_name: 'Comments',
    redirect_uris: [redirect_uri],
    scopes: 'profile write:statuses',
    website: 'https://comments.example',
  }
  const mcpInput = { client_name: 'Claude', redirect_uris: [redirect_uri] }

  const setup = () => {
    const clock = { now: Date.now() }
    const db = createFakeOAuthDb(() => clock.now)
    const deps = { centralDb: db.centralDb }
    const pkce = makePkce()

    const register = async (input: Partial<RegisterAppInput> = {}) => {
      const result = await registerApp(deps, { ...appInput, ...input })
      if (!result.ok) throw new Error(result.error)
      return result.app
    }
    const authorize = async (client_id: string, scope?: string, access?: McpClientAccess) => {
      const result = await authorizeClient(deps, {
        access,
        client_id,
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        redirect_uri,
        ...(scope === undefined ? {} : { scope }),
        username: 'alice',
      })
      if (!result.ok) throw new Error(result.error)
      return {
        client_id,
        code: new URL(result.redirect_url).searchParams.get('code') ?? '',
        code_verifier: pkce.verifier,
        redirect_uri,
      }
    }
    const connect = async (scope?: string) => {
      const app = await register()
      const token = await exchangeAppCode(deps, {
        ...(await authorize(app.client_id, scope)),
        client_secret: app.client_secret,
      })
      return { app, token }
    }
    const connectMcp = async () => {
      const client = await registerClient(deps, mcpInput)
      const pair = await exchangeAuthorizationCode(deps, await authorize(client.client_id, 'profile'))
      return { client, pair: pair as TokenResult }
    }
    /** Another sign-in of an MCP client that is registered. */
    const signIn = async (client_id: string, access?: McpClientAccess) =>
      (await exchangeAuthorizationCode(deps, await authorize(client_id, undefined, access))) as TokenResult
    const connectReader = async () => {
      const client = await registerClient(deps, mcpInput)
      return { client, pair: await signIn(client.client_id, 'read') }
    }
    return { ...db, authorize, clock, connect, connectMcp, connectReader, deps, register, signIn }
  }

  describe('registerApp', () => {
    test('answers the secret once and stores only its hash', async () => {
      const { clients, register } = setup()
      const app = await register()

      expect(app).toMatchObject({
        client_id: expect.stringMatching(/^aur_/),
        client_name: 'Comments',
        redirect_uris: [redirect_uri],
        scopes: ['profile', 'write:statuses'],
        website: 'https://comments.example',
      })
      expect(clients).toEqual([
        expect.objectContaining({
          client_secret_hash: storedToken(app.client_secret),
          scopes: 'profile write:statuses',
          token_endpoint_auth_method: 'client_secret_post',
        }),
      ])
      expect(JSON.stringify(clients)).not.toContain(app.client_secret)
    })

    test.each([undefined, '', '  '])('asks for profile alone when scopes is %j', async (scopes) => {
      expect((await setup().register({ scopes })).scopes).toEqual(['profile'])
    })

    test.each([
      undefined,
      '',
      'not a url',
      'javascript:alert(1)',
      'ftp://comments.example',
      `https://comments.example/${'x'.repeat(2000)}`,
    ])('drops the website %j', async (website) => {
      expect((await setup().register({ website })).website).toBeNull()
    })

    test.each<[string, Partial<RegisterAppInput>, string]>([
      ['no redirect URI', { redirect_uris: [] }, 'At least one redirect URI is required'],
      [
        'more than ten redirect URIs',
        { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://comments.example/${i}`) },
        'At most 10 redirect URIs are allowed',
      ],
      [
        'a redirect URI over 2,000 characters',
        { redirect_uris: [`https://comments.example/${'x'.repeat(2000)}`] },
        'A redirect URI can be at most 2000 characters',
      ],
      [
        'a redirect URI the browser would run as script',
        { redirect_uris: [redirect_uri, 'javascript:alert(1)'] },
        'A redirect URI is not an address a browser can be sent to',
      ],
      [
        'the out-of-band redirect URI',
        { redirect_uris: ['urn:ietf:wg:oauth:2.0:oob'] },
        'A redirect URI is not an address a browser can be sent to',
      ],
      [
        'an unknown scope',
        { scopes: 'profile read' },
        'Unknown scope. The scopes are profile, read:accounts, write:statuses',
      ],
    ])('refuses %s, storing nothing', async (_what, input, error) => {
      const { clients, deps } = setup()
      expect(await registerApp(deps, { ...appInput, ...input })).toEqual({ error, ok: false })
      expect(clients).toEqual([])
    })
  })

  describe('client secrets', () => {
    test('only the right secret of an app verifies', async () => {
      const { connectMcp, deps, register } = setup()
      const { client_id, client_secret } = await register()
      const other = await register()
      const { client } = await connectMcp()

      expect(await verifyApp(deps, { client_id, client_secret })).toBe(true)
      expect(await verifyApp(deps, { client_id, client_secret: other.client_secret })).toBe(false)
      expect(await verifyApp(deps, { client_id, client_secret: storedToken(client_secret) })).toBe(false)
      expect(await verifyApp(deps, { client_id: 'aur_nobody', client_secret })).toBe(false)
      expect(await verifyApp(deps, { client_id: client.client_id, client_secret: '' })).toBe(false)
    })

    test('a client without a stored hash has no right secret', () => {
      expect(verifyClientSecret({ client_secret_hash: null }, '')).toBe(false)
      expect(verifyClientSecret({ client_secret_hash: 'short' }, 'short')).toBe(false)
    })
  })

  describe('the scope of an authorization', () => {
    test('is what the app asks for, or all it registered', async () => {
      const { authorize, codes, register } = setup()
      const { client_id } = await register()
      await authorize(client_id, ' profile  profile ')
      await authorize(client_id)
      expect(codes.map((code) => code.scope)).toEqual(['profile', 'profile write:statuses'])
    })

    test.each(['read:accounts', 'profile read:accounts', 'profile everything', '', '  '])(
      'cannot be %j, outside what the app registered',
      async (scope) => {
        const { authorize, codes, register } = setup()
        const { client_id } = await register()
        await expect(authorize(client_id, scope)).rejects.toThrow('Invalid scope')
        expect(codes).toEqual([])
      },
    )

    test("is stored with the hash of an app's code, which no exchange without the secret finds", async () => {
      const { authorize, codes, deps, register, tokens } = setup()
      const { client_id } = await register()
      const request = await authorize(client_id)

      expect(codes.map((code) => code.code)).toEqual([storedScopedCode(request.code)])
      const asMcp = { ...request, client_id: (await registerClient(deps, mcpInput)).client_id }
      await expect(exchangeAuthorizationCode(deps, asMcp)).rejects.toMatchObject({
        oauth_error: 'invalid_grant',
      })
      expect(codes.map((code) => code.used)).toEqual([false])
      expect(tokens).toEqual([])
    })

    test('is ignored for an MCP client', async () => {
      const { codes, connectMcp, tokens } = setup()
      await connectMcp()
      expect(codes.map((code) => code.scope)).toEqual([null])
      expect(tokens.map((token) => token.scope)).toEqual([null, null])
    })
  })

  describe('exchanging the code of an app', () => {
    test('gives one lasting token of the allowed scopes, and no refresh token', async () => {
      const { clock, connect, tokens } = setup()
      const { app, token } = await connect('write:statuses')

      expect(token).toEqual({
        access_token: expect.stringMatching(/^aur_at_/),
        created_at: expect.any(Number),
        scope: 'write:statuses',
        token_type: 'Bearer',
      })
      expect(Math.abs(token.created_at - clock.now / 1000)).toBeLessThan(5)
      expect(tokens).toEqual([
        expect.objectContaining({
          client_id: app.client_id,
          expires_at: null,
          scope: 'write:statuses',
          token: storedToken(token.access_token),
          token_type: 'access',
          username: 'alice',
        }),
      ])
    })

    test.each([
      ['no secret', undefined],
      ['a wrong secret', 'wrong'],
    ])('is refused with %s, and leaves the code usable', async (_what, client_secret) => {
      const { authorize, deps, register, tokens } = setup()
      const app = await register()
      const code = await authorize(app.client_id)

      await expect(
        exchangeAuthorizationCode(deps, { ...code, ...(client_secret ? { client_secret } : {}) }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_client' })
      expect(tokens).toEqual([])

      const token = await exchangeAuthorizationCode(deps, { ...code, client_secret: app.client_secret })
      expect(token).not.toHaveProperty('refresh_token')
      expect(tokens).toEqual([expect.objectContaining({ expires_at: null, scope: 'profile write:statuses' })])
    })

    test('is refused to another client, whether an MCP client or another app', async () => {
      const { authorize, connectMcp, deps, register, tokens } = setup()
      const app = await register()
      const other = await register()
      const { client } = await connectMcp()
      const before = tokens.length

      await expect(
        exchangeAuthorizationCode(deps, {
          ...(await authorize(app.client_id)),
          client_id: client.client_id,
        }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
      await expect(
        exchangeAppCode(deps, {
          ...(await authorize(app.client_id)),
          client_id: other.client_id,
          client_secret: other.client_secret,
        }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
      expect(tokens).toHaveLength(before)
    })

    test('still needs the PKCE verifier', async () => {
      const { authorize, deps, register } = setup()
      const { client_id, client_secret } = await register()
      await expect(
        exchangeAppCode(deps, {
          ...(await authorize(client_id)),
          client_secret,
          code_verifier: 'another-verifier',
        }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
    })

    test('never gives a token without a scope, even for a code stored without one', async () => {
      const { authorize, codes, deps, register, tokens } = setup()
      const { client_id, client_secret } = await register()
      const code = await authorize(client_id)
      for (const stored of codes) stored.scope = null

      await expect(exchangeAuthorizationCode(deps, { ...code, client_secret })).rejects.toMatchObject({
        oauth_error: 'invalid_grant',
      })
      expect(tokens).toEqual([])
    })
  })

  describe('whom a token opens the account to', () => {
    test("an app's token is good for its scopes only, after an hour too", async () => {
      const { clock, connect, deps } = setup()
      const { app, token } = await connect('profile')
      clock.now += 1000 * 24 * HOUR

      expect(await validateAccessToken(deps, token.access_token)).toBeNull()
      expect(await validateScopedToken(deps, token.access_token, ['read:accounts', 'profile'])).toEqual({
        client_id: app.client_id,
        scopes: ['profile'],
        username: 'alice',
      })
      expect(await validateScopedToken(deps, token.access_token, ['write:statuses'])).toBeNull()
      expect(await validateScopedToken(deps, token.access_token, [])).toBeNull()
    })

    test("an MCP client's token opens the account, has no scope, and expires in an hour", async () => {
      const { clock, connectMcp, deps } = setup()
      const { pair } = await connectMcp()

      expect(await validateAccessToken(deps, pair.access_token)).toEqual(whole)
      expect(await validateScopedToken(deps, pair.access_token, ['profile'])).toBeNull()
      expect(await validateAccessToken(deps, pair.refresh_token)).toBeNull()
      clock.now += HOUR + 1000
      expect(await validateAccessToken(deps, pair.access_token)).toBeNull()
    })
  })

  describe('an MCP client connected with read only', () => {
    const refreshed = (deps: { centralDb: CentralDb }, client_id: string, pair: TokenResult) =>
      refreshAccessToken(deps, { client_id, refresh_token: pair.refresh_token })

    test('answers what was given, and nothing for an app, which may not be given it', async () => {
      const { codes, deps, register } = setup()
      const { client_id } = await registerClient(deps, mcpInput)
      const app = await register()
      const ask = (id: string, access?: McpClientAccess) =>
        authorizeClient(deps, {
          access,
          client_id: id,
          code_challenge: 'challenge',
          code_challenge_method: 'S256',
          redirect_uri,
          username: 'alice',
        })

      expect(await ask(client_id, 'read')).toMatchObject({ access: 'read', ok: true })
      expect(await ask(client_id, 'full')).toMatchObject({ access: 'full', ok: true })
      expect(await ask(client_id)).toMatchObject({ access: 'full', ok: true })
      expect(await ask(app.client_id)).toEqual({ ok: true, redirect_url: expect.any(String) })
      expect(codes.map(({ scope }) => scope)).toEqual(['read', null, null, 'profile write:statuses'])
      for (const access of ['read', 'full'] as const) {
        expect(await ask(app.client_id, access)).toEqual({
          error: 'access is for an MCP client: an app has scopes',
          ok: false,
        })
      }
      expect(codes).toHaveLength(4)
    })

    test('may only read, after each refresh too', async () => {
      const { connectReader, deps, tokens } = setup()
      const { client, pair } = await connectReader()
      expect(await validateAccessToken(deps, pair.access_token)).toEqual(readOnly)

      const second = await refreshed(deps, client.client_id, pair)
      const third = await refreshed(deps, client.client_id, second)
      expect(await validateAccessToken(deps, third.access_token)).toEqual(readOnly)
      expect(await validateAccessToken(deps, second.access_token)).toBeNull()
      expect(tokens.map(({ scope }) => scope)).toEqual(Array.from({ length: 6 }, () => 'read'))
      expect(third).not.toHaveProperty('scope')
    })

    test('has its code and tokens stored in forms that an older version does not look up', async () => {
      const { authorize, codes, deps, tokens } = setup()
      const { client_id } = await registerClient(deps, mcpInput)
      const request = await authorize(client_id, undefined, 'read')
      const pair = (await exchangeAuthorizationCode(deps, request)) as TokenResult
      await refreshed(deps, client_id, pair)

      expect(codes.map(({ code }) => code)).toEqual([storedScopedCode(request.code)])
      expect(tokens[1]).toMatchObject({
        parent_token: storedReadToken(pair.access_token),
        token: storedReadToken(pair.refresh_token),
      })
      const plain = [pair.access_token, pair.refresh_token].flatMap((token) => [token, storedToken(token)])
      for (const { parent_token, token } of tokens) {
        expect(plain).not.toContain(token)
        expect(plain).not.toContain(parent_token)
        expect(token).toMatch(/^read:/)
      }
    })

    test("opens nothing of an app's, nor an app's token anything at /mcp, whatever the word in it", async () => {
      const { connect, connectReader, deps, tokens } = setup()
      const { pair } = await connectReader()
      expect(await validateScopedToken(deps, pair.access_token, ['profile', 'read:accounts'])).toBeNull()

      const { app, token } = await connect('profile')
      for (const row of tokens) if (row.client_id === app.client_id) row.scope = 'read'
      expect(await validateAccessToken(deps, token.access_token)).toBeNull()
      for (const row of tokens) if (row.client_id === app.client_id) row.token_type = 'refresh'
      await expect(
        refreshAccessToken(deps, { client_id: app.client_id, refresh_token: token.access_token }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
      for (const row of tokens) if (row.client_id === app.client_id) row.token_type = 'access'
      for (const row of tokens) if (row.scope === 'read') row.scope = 'profile'
      expect(await validateScopedToken(deps, pair.access_token, ['profile'])).toBeNull()
      expect(await validateScopedToken(deps, token.access_token, ['profile'])).not.toBeNull()
    })

    test.each(['', ' ', 'READ', 'write:food', 'read write:food', 'profile'])(
      'opens nothing with the scope %j, which this version does not know',
      async (scope) => {
        const { authorize, codes, connectReader, deps, tokens } = setup()
        const { client, pair } = await connectReader()
        const pending = await authorize(client.client_id, undefined, 'read')
        for (const row of [...codes, ...tokens]) row.scope = scope

        expect(await validateAccessToken(deps, pair.access_token)).toBeNull()
        await expect(refreshed(deps, client.client_id, pair)).rejects.toMatchObject({
          oauth_error: 'invalid_grant',
        })
        await expect(exchangeAuthorizationCode(deps, pending)).rejects.toMatchObject({
          oauth_error: 'invalid_grant',
        })
        expect(tokens.map(({ revoked }) => revoked)).toEqual([false, false])
        expect((await listConnections(deps, 'alice'))[0]?.scopes).toEqual([])
      },
    )

    test("another client's code is no use, and stays good for its own", async () => {
      const { authorize, deps } = setup()
      const [own, other] = [await registerClient(deps, mcpInput), await registerClient(deps, mcpInput)]
      for (const access of ['full', 'read'] as const) {
        const params = await authorize(own.client_id, undefined, access)
        await expect(
          exchangeAuthorizationCode(deps, { ...params, client_id: other.client_id }),
        ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
        expect(await exchangeAuthorizationCode(deps, params)).toHaveProperty('access_token')
      }
    })

    test('a code opens the whole account only when it was stored as issued, without a scope', async () => {
      const { authorize, codes, deps, tokens } = setup()
      const { client_id } = await registerClient(deps, mcpInput)
      const read = await authorize(client_id, undefined, 'read')
      codes[0]!.scope = null
      await expect(exchangeAuthorizationCode(deps, read)).rejects.toMatchObject({
        oauth_error: 'invalid_grant',
      })
      const full = await authorize(client_id)
      codes[1]!.scope = 'read'
      await expect(exchangeAuthorizationCode(deps, full)).rejects.toMatchObject({
        oauth_error: 'invalid_grant',
      })
      expect(tokens).toEqual([])
    })
  })

  describe('connecting a client that is connected', () => {
    test.each([
      ['read', 'full', whole],
      ['full', 'read', readOnly],
    ] as const)('with other access ends what it had: %s, then %s', async (first, then, owner) => {
      const { authorize, connectMcp, deps, signIn } = setup()
      const { client } = await connectMcp()
      const { client: another, pair: untouched } = await connectMcp()
      const { client_id } = client
      const old = await signIn(client_id, first)
      const pending = await authorize(client_id, undefined, first)

      const pair = await signIn(client_id, then)
      expect(await validateAccessToken(deps, pair.access_token)).toEqual(owner)
      expect(await validateAccessToken(deps, old.access_token)).toBeNull()
      await expect(
        refreshAccessToken(deps, { client_id, refresh_token: old.refresh_token }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
      await expect(exchangeAuthorizationCode(deps, pending)).rejects.toMatchObject({
        oauth_error: 'invalid_grant',
      })
      expect(await validateAccessToken(deps, untouched.access_token)).toEqual(whole)
      const listed = await listConnections(deps, 'alice')
      expect(listed.map((app) => [app.client_id, app.scopes])).toEqual([
        [client_id, owner.scopes],
        [another.client_id, null],
      ])
    })

    test.each(['full', 'read'] as const)('with the same access, %s, leaves what it had', async (access) => {
      const { deps, signIn } = setup()
      const { client_id } = await registerClient(deps, mcpInput)
      const first = await signIn(client_id, access)
      await signIn(client_id, access)
      expect(await validateAccessToken(deps, first.access_token)).not.toBeNull()
    })

    test('is listed with the whole account while any of its live tokens opens that', async () => {
      const { connectReader, deps, tokens } = setup()
      const { client } = await connectReader()
      // As a version from before the choice does, which ends nothing.
      tokens.push({ ...tokens[0]!, scope: null, token: 'of the older version' })
      expect((await listConnections(deps, 'alice'))[0]).toMatchObject({
        client_id: client.client_id,
        scopes: null,
      })
      tokens.at(-1)!.revoked = true
      expect((await listConnections(deps, 'alice'))[0]?.scopes).toEqual(['read'])
    })

    test('says what this user gave it the last time, connected or not', async () => {
      const { connect, deps, signIn, tokens } = setup()
      const { client_id } = await registerClient(deps, mcpInput)
      const last = async (username = 'alice') => (await getClientInfo(deps, username, client_id))?.last_access
      expect(await getClientInfo(deps, 'alice', client_id)).not.toHaveProperty('last_access')

      await signIn(client_id, 'read')
      expect([await last(), await last('bob')]).toEqual(['read', undefined])
      await disconnectClient(deps, 'alice', client_id)
      expect(await last()).toBe('read')
      for (const token of tokens) token.created_at = new Date(token.created_at.getTime() - 1000)
      await signIn(client_id, 'full')
      expect(await last()).toBe('full')
      for (const token of tokens) token.scope = 'write:tomorrow'
      expect(await last()).toBe('read')

      const { app } = await connect()
      expect(await getClientInfo(deps, 'alice', app.client_id)).not.toHaveProperty('last_access')
    })
  })

  describe('stored tokens', () => {
    test('are hashes, and a hash read out of the table is not a token', async () => {
      const { connectMcp, deps, tokens } = setup()
      const { client, pair } = await connectMcp()
      expect(tokens.map(({ parent_token, token }) => [token, parent_token])).toEqual([
        [storedToken(pair.access_token), null],
        [storedToken(pair.refresh_token), storedToken(pair.access_token)],
      ])
      expect(await validateAccessToken(deps, storedToken(pair.access_token))).toBeNull()
      await expect(
        refreshAccessToken(deps, {
          client_id: client.client_id,
          refresh_token: storedToken(pair.refresh_token),
        }),
      ).rejects.toThrow('Invalid or expired refresh token')
    })

    test('a refresh revokes both old tokens', async () => {
      const { connectMcp, deps } = setup()
      const { client, pair } = await connectMcp()
      const refresh = { client_id: client.client_id, refresh_token: pair.refresh_token }

      const next = await refreshAccessToken(deps, refresh)

      expect(await validateAccessToken(deps, next.access_token)).toEqual(whole)
      expect(await validateAccessToken(deps, pair.access_token)).toBeNull()
      await expect(refreshAccessToken(deps, refresh)).rejects.toThrow('Invalid or expired refresh token')
    })

    test('a refresh whose sign-in is disconnected after its token was read issues nothing', async () => {
      const { connectMcp, deps, tokens } = setup()
      const { client, pair } = await connectMcp()
      const { client_id } = client
      const centralDb: CentralDb = {
        ...deps.centralDb,
        getOAuthToken: async (stored) => {
          const found = await deps.centralDb.getOAuthToken(stored)
          await disconnectClient(deps, 'alice', client_id)
          return found
        },
      }

      await expect(
        refreshAccessToken({ centralDb }, { client_id, refresh_token: pair.refresh_token }),
      ).rejects.toMatchObject({
        message: 'Invalid or expired refresh token',
        oauth_error: 'invalid_grant',
      })
      expect(tokens.map(({ revoked }) => revoked)).toEqual([true, true])
    })

    test('ones issued before they were hashed still work, refresh and are revoked', async () => {
      const { connectMcp, deps, tokens } = setup()
      const { client, pair } = await connectMcp()
      const [access, refresh] = tokens
      Object.assign(access!, { token: pair.access_token })
      Object.assign(refresh!, { parent_token: pair.access_token, token: pair.refresh_token })

      expect(await validateAccessToken(deps, pair.access_token)).toEqual(whole)
      const next = await refreshAccessToken(deps, {
        client_id: client.client_id,
        refresh_token: pair.refresh_token,
      })
      expect(await validateAccessToken(deps, pair.access_token)).toBeNull()
      expect(await validateAccessToken(deps, next.access_token)).toEqual(whole)
      expect([access!.revoked, refresh!.revoked]).toEqual([true, true])
    })
  })

  describe('revokeAppToken', () => {
    test("ends the app's own token", async () => {
      const { connect, deps } = setup()
      const { app, token } = await connect()
      const { client_id, client_secret } = app

      await revokeAppToken(deps, { client_id, client_secret, token: token.access_token })

      expect(await validateScopedToken(deps, token.access_token, ['profile'])).toBeNull()
    })

    test('is refused without the right secret', async () => {
      const { connect, deps } = setup()
      const { app, token } = await connect()

      await expect(
        revokeAppToken(deps, {
          client_id: app.client_id,
          client_secret: 'wrong',
          token: token.access_token,
        }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_client' })
      expect(await validateScopedToken(deps, token.access_token, ['profile'])).not.toBeNull()
    })

    test("leaves another client's token, an unknown one and a hash alone", async () => {
      const { connect, connectMcp, deps, register, tokens } = setup()
      const { token } = await connect()
      const { pair } = await connectMcp()
      const { client_id, client_secret } = await register()

      for (const other of [token.access_token, pair.access_token, 'aur_at_unknown', tokens[0]!.token]) {
        await revokeAppToken(deps, { client_id, client_secret, token: other })
      }
      expect(tokens.filter((stored) => stored.revoked)).toEqual([])
    })
  })

  test('a whole-account token pair held by an app, as a version from before apps could issue, opens nothing', async () => {
    const { deps, register, tokens } = setup()
    const { client_id } = await register()
    const issued = { client_id, created_at: new Date(), revoked: false, scope: null, username: 'alice' }
    const expires_at = new Date(Date.now() + HOUR)
    tokens.push(
      { ...issued, expires_at, parent_token: null, token: 'aur_at_old', token_type: 'access' },
      { ...issued, expires_at, parent_token: 'aur_at_old', token: 'aur_rt_old', token_type: 'refresh' },
    )

    expect(await validateAccessToken(deps, 'aur_at_old')).toBeNull()
    await expect(refreshAccessToken(deps, { client_id, refresh_token: 'aur_rt_old' })).rejects.toMatchObject({
      oauth_error: 'invalid_grant',
    })
    expect(tokens).toHaveLength(2)
  })

  describe('connections', () => {
    test('lists the clients holding a live token with what was granted, an MCP client without scopes', async () => {
      const { connect, connectMcp, deps } = setup()
      const { app } = await connect('profile')
      const { client } = await connectMcp()

      const listed = await listConnections(deps, 'alice')
      expect(listed).toEqual([
        {
          client_id: app.client_id,
          connected_at: expect.stringMatching(/Z$/),
          name: 'Comments',
          scopes: ['profile'],
          website: 'https://comments.example',
        },
        {
          client_id: client.client_id,
          connected_at: expect.any(String),
          name: 'Claude',
          scopes: null,
          website: null,
        },
      ])
      expect(await listConnections(deps, 'bob')).toEqual([])
    })

    test('lists the scopes of every live token of an app once, in their fixed order', async () => {
      const { authorize, deps, register } = setup()
      const app = await register()
      for (const scope of ['write:statuses', 'profile write:statuses']) {
        await exchangeAppCode(deps, {
          ...(await authorize(app.client_id, scope)),
          client_secret: app.client_secret,
        })
      }
      expect((await listConnections(deps, 'alice'))[0]?.scopes).toEqual(['profile', 'write:statuses'])
    })

    test('disconnecting voids a code the app has not exchanged yet', async () => {
      const { authorize, connect, deps } = setup()
      const { app } = await connect()
      const pending = await authorize(app.client_id)

      expect(await disconnectClient(deps, 'alice', app.client_id)).toBe(true)
      await expect(
        exchangeAppCode(deps, { ...pending, client_secret: app.client_secret }),
      ).rejects.toMatchObject({ oauth_error: 'invalid_grant' })
    })

    test('disconnecting ends every token of the client, for that user only', async () => {
      const { connect, deps } = setup()
      const { app, token } = await connect()

      expect(await disconnectClient(deps, 'bob', app.client_id)).toBe(false)
      expect(await validateScopedToken(deps, token.access_token, ['profile'])).not.toBeNull()
      expect(await disconnectClient(deps, 'alice', app.client_id)).toBe(true)
      expect(await validateScopedToken(deps, token.access_token, ['profile'])).toBeNull()
      expect(await disconnectClient(deps, 'alice', app.client_id)).toBe(false)
      expect(await listConnections(deps, 'alice')).toEqual([])
    })
  })

  test('getClientInfo names the website and scopes of an app, never its secret', async () => {
    const { deps, register } = setup()
    const { client_id } = await register()
    expect(await getClientInfo(deps, 'alice', client_id)).toEqual({
      client_id,
      client_name: 'Comments',
      redirect_uris: [redirect_uri],
      scopes: ['profile', 'write:statuses'],
      website: 'https://comments.example',
    })
  })
})
