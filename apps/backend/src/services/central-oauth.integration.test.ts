import { randomBytes } from 'node:crypto'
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
    expect(await centralDb.consumeAuthorizationCode('the-code')).toMatchObject({ scope, used: true })
    expect(await centralDb.consumeAuthorizationCode('the-code')).toBeNull()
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
        scopes: 'profile',
        website: 'https://comments.example',
      },
      {
        client_id: 'aur_mcp',
        client_name: 'Claude',
        connected_at: new Date('2026-11-01T00:00:00Z'),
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
    expect(await centralDb.consumeAuthorizationCode('alice-app')).toBeNull()
    expect(await centralDb.consumeAuthorizationCode('bob-app')).not.toBeNull()
    expect(await centralDb.consumeAuthorizationCode('alice-mcp')).not.toBeNull()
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

  test('the cleanup leaves a token without an expiry alone', async () => {
    await save({ expires_at: past(), token: 'expired' })
    await save({ client_id: 'aur_app', expires_at: null, scope: 'profile', token: 'lasting' })

    await centralDb.cleanupExpiredOAuth()

    const { rows } = await pool.query('SELECT token FROM oauth_tokens')
    expect(rows).toEqual([{ token: 'lasting' }])
  })
})
