import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { type CentralDb, createCentralDb, type NewOAuthClient, type OAuthToken } from './central-db.ts'

const CONTAINER_TIMEOUT = 120_000
const HOUR = 3_600_000

const adminUri = () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  return new URL(uri)
}

const centralDatabase = `central_oauth_${randomBytes(4).toString('hex')}`
let admin: Client
let pool: UserDb
let centralDb: CentralDb

// The tables as they were before apps existed.
const BEFORE_APPS = [
  `CREATE TABLE oauth_clients (
     client_id VARCHAR(255) PRIMARY KEY,
     client_name VARCHAR(255) NOT NULL,
     redirect_uris JSONB NOT NULL DEFAULT '[]',
     token_endpoint_auth_method VARCHAR(50) NOT NULL DEFAULT 'none',
     created_at TIMESTAMPTZ DEFAULT NOW()
   )`,
  `CREATE TABLE oauth_tokens (
     token VARCHAR(255) PRIMARY KEY,
     token_type VARCHAR(10) NOT NULL CHECK (token_type IN ('access', 'refresh')),
     client_id VARCHAR(255) NOT NULL REFERENCES oauth_clients(client_id),
     username VARCHAR(255) NOT NULL,
     expires_at TIMESTAMPTZ NOT NULL,
     revoked BOOLEAN NOT NULL DEFAULT FALSE,
     parent_token VARCHAR(255),
     created_at TIMESTAMPTZ DEFAULT NOW()
   )`,
  `INSERT INTO oauth_clients (client_id, client_name) VALUES ('aur_old', 'Old client')`,
  `INSERT INTO oauth_tokens (token, token_type, client_id, username, expires_at)
   VALUES ('aur_at_old', 'access', 'aur_old', 'alice', NOW() + INTERVAL '1 hour')`,
]

beforeAll(async () => {
  admin = new Client({ connectionString: adminUri().toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  const uri = adminUri()
  uri.pathname = `/${centralDatabase}`
  pool = createRolePool({ connectionString: uri.toString(), max: 3 })
  centralDb = createCentralDb({
    getClient: async () => pool,
    withTransaction: (fn) => withTransaction(pool, fn),
  })
  for (const stmt of BEFORE_APPS) await pool.query(stmt)
  // Twice, as every start runs it.
  await centralDb.initializeCentralDb()
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await pool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

const mcpClient: NewOAuthClient = {
  client_id: 'aur_mcp',
  client_name: 'Claude',
  redirect_uris: ['https://client.test/cb'],
  token_endpoint_auth_method: 'none',
}
const app: NewOAuthClient = {
  client_id: 'aur_app',
  client_name: 'Comments',
  client_secret_hash: 'secret-hash',
  redirect_uris: ['https://comments.example/cb'],
  scopes: 'profile write:statuses',
  token_endpoint_auth_method: 'client_secret_post',
  website: 'https://comments.example',
}

const save = (token: Partial<OAuthToken> & Pick<OAuthToken, 'token'>) =>
  centralDb.saveOAuthToken({
    client_id: 'aur_mcp',
    created_at: new Date(),
    expires_at: new Date(Date.now() + HOUR),
    parent_token: null,
    revoked: false,
    scope: null,
    token_type: 'access',
    username: 'alice',
    ...token,
  })

const past = () => new Date(Date.now() - 1000)

test('tables from before apps gain the columns, and their rows read as an MCP client’s', async () => {
  expect(await centralDb.getOAuthClient('aur_old')).toMatchObject({
    client_secret_hash: null,
    scopes: null,
    website: null,
  })
  expect(await centralDb.getOAuthToken(['aur_at_old'])).toMatchObject({ scope: null, username: 'alice' })
})

describe('OAuth clients, codes and tokens', () => {
  beforeEach(async () => {
    await pool.query('TRUNCATE TABLE oauth_tokens, oauth_authorization_codes, oauth_clients')
    await centralDb.createOAuthClient(mcpClient)
    await centralDb.createOAuthClient(app)
  })

  test('a client keeps its secret’s hash, scopes and website, which an MCP client has none of', async () => {
    expect(await centralDb.getOAuthClient('aur_app')).toEqual({ ...app, created_at: expect.any(Date) })
    expect(await centralDb.getOAuthClient('aur_mcp')).toEqual({
      ...mcpClient,
      client_secret_hash: null,
      created_at: expect.any(Date),
      scopes: null,
      website: null,
    })
    expect(await centralDb.getOAuthClient('aur_nobody')).toBeNull()
  })

  test.each(['profile', null])('a code carries the scope %j and is consumed once', async (scope) => {
    await centralDb.saveAuthorizationCode({
      client_id: 'aur_app',
      code: 'the-code',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      expires_at: new Date(Date.now() + HOUR),
      redirect_uri: 'https://comments.example/cb',
      scope,
      username: 'alice',
    })
    expect(await centralDb.consumeAuthorizationCode(['the-code'], 'aur_app')).toMatchObject({
      scope,
      used: true,
    })
    expect(await centralDb.consumeAuthorizationCode(['the-code'], 'aur_app')).toBeNull()
  })

  test('a token is found by any of the stored forms while it is live', async () => {
    await save({ token: 'hash-1' })
    await save({ expires_at: past(), token: 'hash-expired' })
    await save({ revoked: true, token: 'hash-revoked' })
    await save({ client_id: 'aur_app', expires_at: null, scope: 'profile', token: 'hash-lasting' })

    expect(await centralDb.getOAuthToken(['raw-1', 'hash-1'])).toMatchObject({ scope: null, token: 'hash-1' })
    expect(await centralDb.getOAuthToken(['hash-lasting'])).toMatchObject({
      expires_at: null,
      scope: 'profile',
    })
    expect(await centralDb.getOAuthToken(['hash-expired', 'hash-revoked', 'raw-1'])).toBeNull()
  })

  test('a token without a scope is not found when an app holds it', async () => {
    await save({ client_id: 'aur_app', token: 'app-unscoped' })
    await save({ client_id: 'aur_app', token: 'app-unscoped-refresh', token_type: 'refresh' })
    await save({ client_id: 'aur_app', scope: 'profile', token: 'app-scoped' })
    await save({ token: 'mcp-unscoped' })

    expect(await centralDb.getOAuthToken(['app-unscoped'])).toBeNull()
    expect(await centralDb.getOAuthToken(['app-unscoped-refresh'])).toBeNull()
    expect(await centralDb.getOAuthToken(['app-scoped'])).not.toBeNull()
    expect(await centralDb.getOAuthToken(['mcp-unscoped'])).not.toBeNull()
  })

  test('a token is revoked by any of its stored forms', async () => {
    await save({ expires_at: null, token: 'hash-1' })
    await save({ token: 'hash-2' })

    expect(await centralDb.revokeOAuthToken(['raw-1', 'hash-1'])).toBe(true)
    expect(await centralDb.revokeOAuthToken(['raw-3'])).toBe(false)
    expect(await centralDb.getOAuthToken(['hash-1'])).toBeNull()
    expect(await centralDb.getOAuthToken(['hash-2'])).not.toBeNull()
  })

  test('connections are the clients with a live token of the user, newest first', async () => {
    await save({ expires_at: past(), token: 'mcp-access' })
    await save({ token: 'mcp-refresh', token_type: 'refresh' })
    await save({ client_id: 'aur_app', expires_at: null, scope: 'profile', token: 'app-1' })
    await save({ client_id: 'aur_app', revoked: true, scope: 'profile', token: 'app-0' })
    await save({
      client_id: 'aur_app',
      expires_at: past(),
      scope: 'profile',
      token: 'bob-1',
      username: 'bob',
    })
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-11-01T00:00:00Z'`)
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-12-01T00:00:00Z' WHERE token = 'app-0'`)
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-12-05T00:00:00Z' WHERE token = 'app-1'`)

    expect(await centralDb.listOAuthConnections('alice')).toEqual([
      {
        client_id: 'aur_app',
        client_name: 'Comments',
        connected_at: new Date('2026-12-01T00:00:00Z'),
        for_app: true,
        scopes: 'profile',
        website: 'https://comments.example',
      },
      {
        client_id: 'aur_mcp',
        client_name: 'Claude',
        connected_at: new Date('2026-11-01T00:00:00Z'),
        for_app: false,
        scopes: null,
        website: null,
      },
    ])
    expect(await centralDb.listOAuthConnections('bob')).toEqual([])
  })

  test('disconnecting voids the unused codes of that user and client alone', async () => {
    const code = {
      client_id: 'aur_app',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      expires_at: new Date(Date.now() + HOUR),
      redirect_uri: 'https://comments.example/cb',
      scope: 'profile',
      username: 'alice',
    }
    await centralDb.saveAuthorizationCode({ ...code, code: 'alice-app' })
    await centralDb.saveAuthorizationCode({ ...code, code: 'bob-app', username: 'bob' })
    await centralDb.saveAuthorizationCode({ ...code, client_id: 'aur_mcp', code: 'alice-mcp', scope: null })

    await centralDb.disconnectOAuthClient('alice', 'aur_app')
    expect(await centralDb.consumeAuthorizationCode(['alice-app'], 'aur_app')).toBeNull()
    expect(await centralDb.consumeAuthorizationCode(['bob-app'], 'aur_app')).not.toBeNull()
    expect(await centralDb.consumeAuthorizationCode(['alice-mcp'], 'aur_mcp')).not.toBeNull()
  })

  test('disconnecting revokes the live tokens of that user and client alone', async () => {
    await save({ token: 'mcp-access' })
    await save({ token: 'mcp-refresh', token_type: 'refresh' })
    await save({ expires_at: past(), token: 'mcp-expired' })
    await save({ client_id: 'aur_app', expires_at: null, scope: 'profile', token: 'app-1' })
    await save({ token: 'bob-1', username: 'bob' })

    expect(await centralDb.disconnectOAuthClient('alice', 'aur_mcp')).toBe(2)
    expect(await centralDb.disconnectOAuthClient('alice', 'aur_mcp')).toBe(0)
    expect(await centralDb.getOAuthToken(['mcp-access', 'mcp-refresh'])).toBeNull()
    expect(await centralDb.getOAuthToken(['app-1'])).not.toBeNull()
    expect(await centralDb.getOAuthToken(['bob-1'])).not.toBeNull()
  })

  const column = async (sql: string) =>
    (await pool.query<{ value: string }>(sql)).rows.map(({ value }) => value)
  const storedTokens = () => column('SELECT token AS value FROM oauth_tokens ORDER BY token')
  const saveCode = (code: string, client_id: string, expires_at: Date, scope: string | null = null) =>
    centralDb.saveAuthorizationCode({
      client_id,
      code,
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      expires_at,
      redirect_uri: 'https://client.test/cb',
      scope,
      username: 'alice',
    })

  test('a code is consumed by any of its stored forms, and only for its own client', async () => {
    await saveCode('stored', 'aur_mcp', new Date(Date.now() + HOUR))
    expect(await centralDb.consumeAuthorizationCode(['stored'], 'aur_app')).toBeNull()
    expect(await centralDb.consumeAuthorizationCode(['another-form', 'stored'], 'aur_mcp')).toMatchObject({
      code: 'stored',
    })
  })

  test('a token says whether an app holds it', async () => {
    await save({ scope: 'read', token: 'mcp' })
    await save({ client_id: 'aur_app', scope: 'read', token: 'app' })
    expect(await centralDb.getOAuthToken(['mcp'])).toMatchObject({ for_app: false, scope: 'read' })
    expect(await centralDb.getOAuthToken(['app'])).toMatchObject({ for_app: true, scope: 'read' })
  })

  test('an MCP client is listed with the whole account while one of its live tokens opens that', async () => {
    const scopes = async () => (await centralDb.listOAuthConnections('alice')).map((row) => row.scopes)
    await save({ scope: 'read', token: 'read-access' })
    await save({ scope: 'read', token: 'read-refresh', token_type: 'refresh' })
    await save({ expires_at: past(), token: 'expired' })
    await save({ revoked: true, token: 'revoked' })
    expect(await scopes()).toEqual(['read'])
    await save({ token: 'whole', token_type: 'refresh' })
    expect(await scopes()).toEqual([null])
  })

  test('an app is listed by its scopes beside a token without one, which opens nothing', async () => {
    await save({ client_id: 'aur_app', expires_at: null, scope: 'profile', token: 'app-1' })
    await save({ client_id: 'aur_app', token: 'app-unscoped' })
    expect((await centralDb.listOAuthConnections('alice'))[0]?.scopes).toBe('profile')
  })

  test('the last scope is that of the newest token of that user and client, live or not', async () => {
    const last = () => centralDb.getLastOAuthScope('alice', 'aur_mcp')
    expect(await last()).toBeUndefined()
    await save({ expires_at: past(), revoked: true, scope: 'read', token: 'newer' })
    await save({ token: 'older' })
    await save({ client_id: 'aur_app', scope: 'profile', token: 'app-1' })
    await save({ token: 'bob-1', username: 'bob' })
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-12-01T00:00:00Z' WHERE token = 'newer'`)
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-11-01T00:00:00Z' WHERE token = 'older'`)
    expect(await last()).toBe('read')
    await pool.query(`UPDATE oauth_tokens SET created_at = '2026-12-02T00:00:00Z' WHERE token = 'older'`)
    expect(await last()).toBeNull()
  })

  describe('granting access', () => {
    const grant = (scope: string | null, names: readonly string[]) =>
      centralDb.grantOAuthAccess(
        { client_id: 'aur_mcp', scope, username: 'alice' },
        names.map((token) => ({
          client_id: 'aur_mcp',
          created_at: new Date(),
          expires_at: new Date(Date.now() + HOUR),
          parent_token: null,
          revoked: false,
          scope,
          token,
          token_type: 'access' as const,
          username: 'alice',
        })),
      )
    const live = () =>
      column(
        'SELECT token AS value FROM oauth_tokens WHERE NOT revoked AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY token',
      )

    test.each([
      [null, 'read'],
      ['read', null],
      ['write:tomorrow', 'read'],
    ])(
      'ends what the user gave that client before with another scope: %j, then %j',
      async (before, after) => {
        await save({ scope: before, token: 'before' })
        await save({ scope: after, token: 'same' })
        await save({ scope: before, token: 'bob', username: 'bob' })
        await save({ client_id: 'aur_app', scope: 'profile', token: 'app' })
        await grant(after, ['new-1', 'new-2'])
        expect(await live()).toEqual(['app', 'bob', 'new-1', 'new-2', 'same'])
      },
    )

    test('voids the codes for another scope that the client has not exchanged', async () => {
      const expires_at = new Date(Date.now() + HOUR)
      await saveCode('whole', 'aur_mcp', expires_at)
      await saveCode('read', 'aur_mcp', expires_at, 'read')
      await grant('read', ['new'])
      expect(await centralDb.consumeAuthorizationCode(['whole'], 'aur_mcp')).toBeNull()
      expect(await centralDb.consumeAuthorizationCode(['read'], 'aur_mcp')).not.toBeNull()
    })

    test('ends nothing when the new tokens cannot be stored', async () => {
      await save({ token: 'before' })
      await expect(grant('read', ['new', 'before'])).rejects.toThrow()
      expect(await live()).toEqual(['before'])
    })
  })

  describe('the cleanup', () => {
    test('deletes expired tokens but the first of each user and client, which dates the connection, and the last', async () => {
      await save({ expires_at: past(), token: 'first' })
      await save({ expires_at: past(), token: 'second' })
      await save({ token: 'third' })
      await save({ expires_at: past(), token: 'bob-a', username: 'bob' })
      await save({ expires_at: past(), token: 'bob-b', username: 'bob' })
      await save({ expires_at: past(), token: 'bob-c', username: 'bob' })
      await pool.query(`UPDATE oauth_tokens SET created_at = '2026-10-01T00:00:00Z' WHERE token = 'first'`)
      await pool.query(`UPDATE oauth_tokens SET created_at = '2026-11-01T00:00:00Z' WHERE token = 'second'`)
      // A pair stored in one transaction shares its time.
      await pool.query(`UPDATE oauth_tokens SET created_at = '2026-11-01T00:00:00Z' WHERE username = 'bob'`)

      await centralDb.cleanupExpiredOAuth()

      expect(await storedTokens()).toEqual(['bob-a', 'bob-c', 'first', 'third'])
      expect(await centralDb.listOAuthConnections('alice')).toMatchObject([
        { client_id: 'aur_mcp', connected_at: new Date('2026-10-01T00:00:00Z') },
      ])
    })

    test('keeps what the user gave the client the last time', async () => {
      for (const [day, scope] of [
        ['01', null],
        ['02', 'read'],
        ['03', 'read'],
      ] as const) {
        await save({ expires_at: past(), scope, token: day })
        await pool.query('UPDATE oauth_tokens SET created_at = $2 WHERE token = $1', [day, `2026-10-${day}`])
      }
      await centralDb.cleanupExpiredOAuth()
      expect(await storedTokens()).toEqual(['01', '03'])
      expect(await centralDb.getLastOAuthScope('alice', 'aur_mcp')).toBe('read')
    })

    test('leaves tokens without an expiry alone', async () => {
      const lasting = { client_id: 'aur_app', expires_at: null, scope: 'profile' }
      await save({ ...lasting, token: 'lasting-1' })
      await save({ ...lasting, token: 'lasting-2' })
      await save({ ...lasting, revoked: true, token: 'lasting-revoked' })

      await centralDb.cleanupExpiredOAuth()

      expect(await storedTokens()).toEqual(['lasting-1', 'lasting-2', 'lasting-revoked'])
    })

    test('deletes expired codes', async () => {
      await saveCode('expired', 'aur_mcp', past())
      await saveCode('live', 'aur_mcp', new Date(Date.now() + HOUR))

      await centralDb.cleanupExpiredOAuth()

      expect(await column('SELECT code AS value FROM oauth_authorization_codes')).toEqual(['live'])
    })

    test('deletes clients of either kind that nobody used in the 7 days since they registered', async () => {
      for (const client_id of ['with-code', 'with-token', 'fresh']) {
        await centralDb.createOAuthClient({ ...mcpClient, client_id })
      }
      await saveCode('live', 'with-code', new Date(Date.now() + HOUR))
      await save({ client_id: 'with-token', expires_at: past(), revoked: true, token: 'expired' })
      await pool.query(`UPDATE oauth_clients SET created_at = NOW() - INTERVAL '8 days'`)
      await pool.query(
        `UPDATE oauth_clients SET created_at = NOW() - INTERVAL '6 days' WHERE client_id = 'fresh'`,
      )

      await centralDb.cleanupExpiredOAuth()
      await centralDb.cleanupExpiredOAuth()

      expect(await column('SELECT client_id AS value FROM oauth_clients ORDER BY client_id')).toEqual([
        'fresh',
        'with-code',
        'with-token',
      ])
    })
  })

  describe('rotating a refresh token', () => {
    const newToken = (token: Pick<OAuthToken, 'parent_token' | 'token' | 'token_type'>): OAuthToken => ({
      client_id: 'aur_mcp',
      created_at: new Date(),
      expires_at: new Date(Date.now() + HOUR),
      revoked: false,
      scope: null,
      username: 'alice',
      ...token,
    })
    const pair = (name: string) => [
      newToken({ parent_token: null, token: `access-${name}`, token_type: 'access' }),
      newToken({ parent_token: `access-${name}`, token: `refresh-${name}`, token_type: 'refresh' }),
    ]
    const liveTokens = () =>
      column(
        'SELECT token AS value FROM oauth_tokens WHERE NOT revoked AND expires_at > NOW() ORDER BY token',
      )
    const signIn = async () => {
      for (const token of pair('old')) await centralDb.saveOAuthToken(token)
      const old = await centralDb.getOAuthToken(['refresh-old'])
      if (!old) throw new Error('the refresh token is not live')
      return old
    }
    const waitForLockWaiters = async (count: number) => {
      for (let tries = 0; tries < 400; tries++) {
        const waiting = await admin.query<{ count: number }>(
          "SELECT COUNT(*)::integer AS count FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
          [centralDatabase],
        )
        if ((waiting.rows[0]?.count ?? 0) >= count) return
        await sleep(25)
      }
      throw new Error(`never saw ${count} sessions waiting on a lock`)
    }

    test('ends the old pair and stores the new one', async () => {
      expect(await centralDb.rotateOAuthRefreshToken(await signIn(), pair('new'))).toBe(true)
      expect(await liveTokens()).toEqual(['access-new', 'refresh-new'])
    })

    test('keeps the old pair when the new one cannot be stored', async () => {
      const old = await signIn()
      const [access, refresh] = pair('new')

      await expect(
        centralDb.rotateOAuthRefreshToken(old, [access!, { ...refresh!, client_id: 'unknown' }]),
      ).rejects.toThrow()

      expect(await storedTokens()).toEqual(['access-old', 'refresh-old'])
      expect(await liveTokens()).toEqual(['access-old', 'refresh-old'])
    })

    test('of two rotations of one token that both found it live, exactly one succeeds', async () => {
      const old = await signIn()
      const results = await Promise.all(
        ['a', 'b'].map((name) => centralDb.rotateOAuthRefreshToken(old, pair(name))),
      )

      expect(results.toSorted()).toEqual([false, true])
      expect(await liveTokens()).toEqual(results[0] ? ['access-a', 'refresh-a'] : ['access-b', 'refresh-b'])
    })

    test('stores nothing once the client was disconnected', async () => {
      const old = await signIn()
      expect(await centralDb.disconnectOAuthClient('alice', 'aur_mcp')).toBe(2)

      expect(await centralDb.rotateOAuthRefreshToken(old, pair('new'))).toBe(false)

      expect(await storedTokens()).toEqual(['access-old', 'refresh-old'])
      expect(await liveTokens()).toEqual([])
    })

    test('a disconnect during a rotation ends the pair the rotation stores', async () => {
      const old = await signIn()

      // The client's row held for update stops the rotation at its first insert, whose foreign key needs it.
      const blocker = await pool.connect()
      try {
        await blocker.query('BEGIN')
        await blocker.query("SELECT 1 FROM oauth_clients WHERE client_id = 'aur_mcp' FOR UPDATE")
        const rotating = centralDb.rotateOAuthRefreshToken(old, pair('new'))
        await waitForLockWaiters(1)
        const disconnecting = centralDb.disconnectOAuthClient('alice', 'aur_mcp')
        await waitForLockWaiters(2)
        await blocker.query('COMMIT')

        expect(await Promise.all([rotating, disconnecting])).toEqual([true, 2])
        expect(await liveTokens()).toEqual([])
      } finally {
        // Destroyed rather than pooled: a failure before the COMMIT leaves its transaction open.
        blocker.release(true)
      }
    })

    test('other access given during a rotation ends the pair the rotation stores', async () => {
      const old = await signIn()
      const [access] = pair('read')

      const blocker = await pool.connect()
      try {
        await blocker.query('BEGIN')
        await blocker.query("SELECT 1 FROM oauth_clients WHERE client_id = 'aur_mcp' FOR UPDATE")
        const rotating = centralDb.rotateOAuthRefreshToken(old, pair('new'))
        await waitForLockWaiters(1)
        const granting = centralDb.grantOAuthAccess(
          { client_id: 'aur_mcp', scope: 'read', username: 'alice' },
          [{ ...access!, scope: 'read' }],
        )
        await waitForLockWaiters(2)
        await blocker.query('COMMIT')

        expect(await rotating).toBe(true)
        await granting
        expect(await liveTokens()).toEqual(['access-read'])
      } finally {
        blocker.release(true)
      }
    })
  })
})
