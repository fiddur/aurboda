/**
 * Uses the shared 'aurboda' database (same as pg-boss queue) for:
 * - Server-wide configuration (signup mode, etc.)
 * - Admin user list
 */

import { NUTRIENT_FIELD_NAMES, type OfficialFeedSetting, type SmtpSecurity } from '@aurboda/api-spec'
import pg from 'pg'

import { createRolePool, type Queryable, type UserDb, withTransaction } from '../db/pool.ts'
import {
  type AccountEmailTokensApi,
  createAccountEmailTokensApi,
  CREATE_ACCOUNT_EMAIL_TOKENS_INDEXES,
  CREATE_ACCOUNT_EMAIL_TOKENS_TABLE,
} from './central-account-email-tokens.ts'
import {
  type ApiTokensApi,
  createApiTokensApi,
  ALTER_API_TOKENS_COLUMNS,
  CREATE_API_TOKENS_INDEX,
  CREATE_API_TOKENS_TABLE,
} from './central-api-tokens.ts'
import {
  createDeletedUsernamesApi,
  CREATE_DELETED_USERNAMES_TABLE,
  type DeletedUsernamesApi,
} from './central-deleted-usernames.ts'
import {
  ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS,
  createFederationDeliveryFailuresApi,
  CREATE_FEDERATION_DELIVERY_FAILURES_TABLE,
  type FederationDeliveryFailuresApi,
} from './central-federation-delivery.ts'
import {
  ALTER_SHARED_FOOD_ITEMS_COLUMNS,
  createSharedFoodItemsApi,
  CREATE_SHARED_FOOD_ITEMS_INDEXES,
  CREATE_SHARED_FOOD_ITEMS_TABLE,
  type SharedFoodItemsApi,
} from './central-food-items.ts'
import {
  ADD_HEALTH_BRIDGE_DEVICES_SLEEP_RESET_EPOCH,
  createHealthBridgeCentralApi,
  CREATE_HEALTH_BRIDGE_DEVICES_TABLE,
  CREATE_HEALTH_BRIDGE_INVITATIONS_INDEX,
  CREATE_HEALTH_BRIDGE_INVITATIONS_TABLE,
  type HealthBridgeCentralApi,
} from './central-health-bridge.ts'
import {
  createCentralImportJobsApi,
  CREATE_IMPORT_JOBS_INDEXES,
  CREATE_IMPORT_JOBS_TABLE,
  type CentralImportJobsApi,
} from './central-import-jobs.ts'
import { createLinkCardsApi, CREATE_LINK_CARDS_TABLE, type LinkCardsApi } from './central-link-cards.ts'
import {
  createSharedNutrientRecommendationsApi,
  CREATE_SHARED_NUTRIENT_RECOMMENDATIONS_TABLE,
  seedSharedNutrientRecommendations,
  type SharedNutrientRecommendationsApi,
} from './central-nutrient-recommendations.ts'
import {
  createOidcApi,
  ALTER_OIDC_CODES_COLUMNS,
  ALTER_OIDC_FLOWS_COLUMNS,
  ALTER_OIDC_PROVIDERS_COLUMNS,
  CREATE_OIDC_CODES_TABLE,
  CREATE_OIDC_FLOWS_TABLE,
  CREATE_OIDC_INDEXES,
  CREATE_OIDC_LINKS_TABLE,
  CREATE_OIDC_PROVIDERS_TABLE,
  type OidcApi,
} from './central-oidc.ts'
import {
  createPublicTagsApi,
  CREATE_INSTANCE_TAG_FOLLOWS_TABLE,
  ADD_PUBLIC_TAG_POSTS_ANNOUNCE_ACTORS,
  CREATE_PUBLIC_TAG_BLOCKS_TABLE,
  CREATE_PUBLIC_TAG_HIDDEN_TABLE,
  CREATE_PUBLIC_TAG_POSTS_INDEXES,
  CREATE_PUBLIC_TAG_POSTS_TABLE,
  type PublicTagsApi,
} from './central-public-tags.ts'
import {
  createRelaysApi,
  CREATE_INSTANCE_ACTOR_TABLE,
  CREATE_RELAYS_TABLE,
  type RelaysApi,
} from './central-relays.ts'
import {
  createSessionConfirmationsApi,
  CREATE_SESSION_CONFIRMATIONS_INDEX,
  CREATE_SESSION_CONFIRMATIONS_TABLE,
  type SessionConfirmationsApi,
} from './central-session-confirmations.ts'
import {
  ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
  ALTER_USER_ACCOUNTS_PASSKEY_COLUMNS,
  ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
  ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
  ALTER_USER_ACCOUNTS_SESSION_COLUMNS,
  createUserAccountsApi,
  CREATE_USER_ACCOUNTS_TABLE,
  type UserAccountsApi,
} from './central-user-accounts.ts'
import {
  createUserUsageApi,
  CREATE_USER_USAGE_DAILY_INDEXES,
  CREATE_USER_USAGE_DAILY_TABLE,
  type UserUsageApi,
} from './central-user-usage.ts'
import { createWebPushKeysApi, type WebPushKeysApi } from './central-web-push.ts'
import { separateSharedVerifiedEmails } from './shared-verified-emails.ts'

export type SignupMode = 'open' | 'invite_only' | 'closed'

export interface ServerSettings {
  audit_log_retention_days: number
  billing_enabled: boolean
  changelog_announced: string
  /** Legacy single-user blog, read as an official feed of that user until `official_feed` is written. */
  blog_username: string
  contact_fediverse: string
  contact_reddit: string
  default_relays_seeded: boolean
  garmin_client_id: string
  garmin_client_secret: string
  garmin_personal_key_enabled: boolean
  grace_days: number
  dropbox_app_key: string
  dropbox_app_secret: string
  wahoo_client_id: string
  wahoo_client_secret: string
  wahoo_webhook_token: string
  gravl_client_id: string
  gravl_client_secret: string
  invitations_cancelled_at: string
  lastfm_api_key: string
  oura_client_id: string
  oura_client_secret: string
  oura_webhook_enabled: boolean
  oura_webhook_verification_token: string
  official_feed: OfficialFeedSetting
  /** Sign-in through providers found from the email (dynamic client registration); absent reads as on. */
  oidc_dynamic_registration: boolean
  /** Whether passwords sign in; absent reads as on. */
  password_sign_in: boolean
  payment_url: string
  price_text: string
  public_tag_pages: string[]
  public_tag_retention_days: number
  sentry_dsn: string
  signup_mode: SignupMode
  smtp_from: string
  smtp_host: string
  smtp_password: string
  smtp_port: number
  smtp_security: SmtpSecurity
  smtp_user: string
  strava_client_id: string
  strava_client_secret: string
  tag_actor_host: string
  trial_days: number
  withings_client_id: string
  withings_client_secret: string
  /** The accounts still to be told that their email is no longer verified; see shared-verified-emails.ts. */
  withdrawn_email_verifications: string[]
}

export interface OuraUserMapping {
  oura_user_id: string
  username: string
  created_at: Date
  updated_at: Date
}

export interface OuraWebhookSubscription {
  oura_subscription_id: string
  data_type: string
  event_type: string
  callback_url: string
  expiration_time: Date | null
  created_at: Date
  updated_at: Date
}

export interface StravaAthleteMapping {
  strava_athlete_id: string
  username: string
  created_at: Date
  updated_at: Date
}

export interface OAuthClient {
  client_id: string
  client_name: string
  redirect_uris: string[]
  token_endpoint_auth_method: string
  /** SHA-256 hex of an app's secret; null for an MCP client, which has none. */
  client_secret_hash: string | null
  /** An app's registered scopes, space separated; null for an MCP client. */
  scopes: string | null
  website: string | null
  created_at: Date
}

export type NewOAuthClient = Omit<OAuthClient, 'client_secret_hash' | 'created_at' | 'scopes' | 'website'> &
  Partial<Pick<OAuthClient, 'client_secret_hash' | 'scopes' | 'website'>>

export interface OAuthAuthorizationCode {
  code: string
  client_id: string
  username: string
  redirect_uri: string
  code_challenge: string
  code_challenge_method: string
  /** What the token will open, as `OAuthToken.scope`. */
  scope: string | null
  expires_at: Date
  used: boolean
}

export interface OAuthToken {
  /** A hash of the token, or the token itself when it was issued before tokens were hashed. */
  token: string
  token_type: 'access' | 'refresh'
  client_id: string
  username: string
  /** What an app's token opens, or `read` for an MCP client that may only read; null for one with the whole account. */
  scope: string | null
  /** Null for a token that lasts until it is revoked. */
  expires_at: Date | null
  revoked: boolean
  /** The access token a refresh token belongs to, as `token` stores it. */
  parent_token: string | null
  created_at: Date
}

export interface FoundOAuthToken extends OAuthToken {
  /** Held by an app rather than an MCP client. */
  for_app: boolean
}

export interface OAuthConnection {
  client_id: string
  client_name: string
  website: string | null
  for_app: boolean
  /** The scopes of the user's live tokens, space separated and possibly repeated; null for the whole account. */
  scopes: string | null
  connected_at: Date
}

export interface CentralDbDeps {
  getClient: () => Promise<Queryable>
  withTransaction: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>
}

export interface CentralDb
  extends
    AccountEmailTokensApi,
    ApiTokensApi,
    SharedFoodItemsApi,
    CentralImportJobsApi,
    DeletedUsernamesApi,
    FederationDeliveryFailuresApi,
    HealthBridgeCentralApi,
    LinkCardsApi,
    OidcApi,
    PublicTagsApi,
    RelaysApi,
    SessionConfirmationsApi,
    SharedNutrientRecommendationsApi,
    UserAccountsApi,
    UserUsageApi,
    WebPushKeysApi {
  /** Creates the tables; resolves true when this call seeded `signup_mode`, i.e. on a fresh install. */
  initializeCentralDb: (initialSignupMode?: SignupMode) => Promise<boolean>
  getServerSetting: <K extends keyof ServerSettings>(key: K) => Promise<ServerSettings[K] | null>
  setServerSetting: <K extends keyof ServerSettings>(key: K, value: ServerSettings[K]) => Promise<void>
  getAuditLogRetentionDays: () => Promise<number>
  setAuditLogRetentionDays: (days: number) => Promise<void>
  getLastFmApiKey: () => Promise<string | null>
  setLastFmApiKey: (key: string | null) => Promise<void>
  getSignupMode: () => Promise<SignupMode>
  setSignupMode: (mode: SignupMode) => Promise<void>
  isAdmin: (username: string) => Promise<boolean>
  addAdmin: (username: string) => Promise<void>
  removeAdmin: (username: string) => Promise<boolean>
  getAdminCount: () => Promise<number>
  getAdmins: () => Promise<string[]>
  getOuraWebhookEnabled: () => Promise<boolean>
  setOuraWebhookEnabled: (enabled: boolean) => Promise<void>
  upsertOuraUserMapping: (ouraUserId: string, username: string) => Promise<void>
  getUsernameByOuraUserId: (ouraUserId: string) => Promise<string | null>
  deleteOuraUserMapping: (ouraUserId: string) => Promise<boolean>
  deleteOuraUserMappingsByUsername: (username: string) => Promise<number>
  upsertOuraWebhookSubscription: (
    sub: Omit<OuraWebhookSubscription, 'created_at' | 'updated_at'>,
  ) => Promise<void>
  getOuraWebhookSubscriptions: () => Promise<OuraWebhookSubscription[]>
  deleteOuraWebhookSubscription: (ouraSubscriptionId: string) => Promise<boolean>
  deleteAllOuraWebhookSubscriptions: () => Promise<number>
  upsertStravaAthleteMapping: (stravaAthleteId: string, username: string) => Promise<void>
  getUsernameByStravaAthleteId: (stravaAthleteId: string) => Promise<string | null>
  deleteStravaAthleteMapping: (stravaAthleteId: string) => Promise<boolean>
  deleteStravaAthleteMappingByUsername: (username: string) => Promise<boolean>
  /**
   * Map a Garmin user id to an Aurboda user, dropping any other mapping of that user.
   * Answers the previous owner of the Garmin user id when it was a different user.
   */
  upsertGarminUserMapping: (garminUserId: string, username: string) => Promise<string | null>
  getUsernameByGarminUserId: (garminUserId: string) => Promise<string | null>
  getGarminUserIdByUsername: (username: string) => Promise<string | null>
  deleteGarminUserMappingByUsername: (username: string) => Promise<boolean>
  /** Map a Withings user id to an Aurboda user, dropping any other mapping of that user. */
  upsertWithingsUserMapping: (withingsUserId: string, username: string) => Promise<void>
  getUsernameByWithingsUserId: (withingsUserId: string) => Promise<string | null>
  getWithingsUserIdByUsername: (username: string) => Promise<string | null>
  deleteWithingsUserMappingByUsername: (username: string) => Promise<boolean>
  /** Map a Wahoo user id to an Aurboda user, dropping any other mapping of that user. */
  upsertWahooUserMapping: (wahooUserId: string, username: string) => Promise<void>
  getUsernameByWahooUserId: (wahooUserId: string) => Promise<string | null>
  getWahooUserIdByUsername: (username: string) => Promise<string | null>
  deleteWahooUserMappingByUsername: (username: string) => Promise<boolean>
  createOAuthClient: (client: NewOAuthClient) => Promise<void>
  getOAuthClient: (clientId: string) => Promise<OAuthClient | null>
  saveAuthorizationCode: (code: Omit<OAuthAuthorizationCode, 'used'>) => Promise<void>
  /** By any of its stored forms, for the client it was issued to. */
  consumeAuthorizationCode: (
    stored: readonly string[],
    clientId: string,
  ) => Promise<OAuthAuthorizationCode | null>
  saveOAuthToken: (token: OAuthToken) => Promise<void>
  /** The live token stored as one of `stored`; never a token without a scope that an app holds. */
  getOAuthToken: (stored: readonly string[]) => Promise<FoundOAuthToken | null>
  /**
   * Stores the tokens of a grant, and ends what the user gave the client before with another scope: its live tokens and
   * the codes it has not exchanged yet.
   */
  grantOAuthAccess: (
    grant: Pick<OAuthToken, 'client_id' | 'scope' | 'username'>,
    tokens: readonly OAuthToken[],
  ) => Promise<void>
  /** The scope of the newest token the user gave the client, live or not; undefined when there is none. */
  getLastOAuthScope: (username: string, clientId: string) => Promise<string | null | undefined>
  revokeOAuthToken: (stored: readonly string[]) => Promise<boolean>
  /**
   * Revokes a refresh token, as `getOAuthToken` answered it, with its access token, and stores `next`.
   * Resolves false, storing nothing, when the refresh token is no longer live.
   */
  rotateOAuthRefreshToken: (old: OAuthToken, next: readonly OAuthToken[]) => Promise<boolean>
  /** Every client holding a live token of the user, newest first. */
  listOAuthConnections: (username: string) => Promise<OAuthConnection[]>
  /** Revokes the user's live tokens of one client and voids its unused codes; resolves how many tokens there were. */
  disconnectOAuthClient: (username: string, clientId: string) => Promise<number>
  /** Deletes expired codes, expired tokens but each sign-in's first, and week-old clients nobody used. */
  cleanupExpiredOAuth: () => Promise<void>
  /**
   * Get or create a stable random WebAuthn user handle for the given username.
   * The handle is what authenticators store as `userHandle` and is what the
   * server receives back on a discoverable-credential assertion.
   */
  getOrCreateWebAuthnUserHandle: (username: string) => Promise<string>
  /**
   * Insert a user-handle mapping with a *given* UUID. Used by passkey-only
   * signup so the same handle is bound through the entire ceremony.
   * Throws on conflict (i.e. username already mapped).
   */
  insertWebAuthnUserHandle: (username: string, userHandle: string) => Promise<void>
  /**
   * Remove a user-handle mapping. Used by signup rollback when something
   * fails after the row is inserted.
   */
  deleteWebAuthnUserHandle: (username: string) => Promise<void>
  getUsernameByWebAuthnUserHandle: (userHandle: string) => Promise<string | null>
}

const DEFAULT_CENTRAL_DB = 'aurboda'

const getDbParams = () => ({
  database: process.env.CENTRAL_DB || DEFAULT_CENTRAL_DB,
  host: process.env.PGHOST || 'localhost',
  password: process.env.PGPASSWORD,
  port: parseInt(process.env.PGPORT || '5432', 10),
  user: process.env.PGUSER,
})

const ensureDatabase = async (): Promise<boolean> => {
  const params = getDbParams()

  const targetClient = new pg.Client({ database: params.database })

  try {
    await targetClient.connect()
    await targetClient.end()
    return true
  } catch {
    await targetClient.end().catch(() => {})
  }

  const postgresClient = new pg.Client({ database: 'postgres' })

  try {
    await postgresClient.connect()
    await postgresClient.query(`CREATE DATABASE "${params.database}"`)
    console.info(`Created central database: ${params.database}`)
    return true
  } catch (error) {
    console.error(`Failed to create central database '${params.database}':`, error)
    return false
  } finally {
    await postgresClient.end()
  }
}

export const CREATE_SERVER_SETTINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS server_settings (
    key VARCHAR(100) PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
  )
`

const CREATE_ADMINS_TABLE = `
  CREATE TABLE IF NOT EXISTS admins (
    username VARCHAR(255) PRIMARY KEY,
    created_at TIMESTAMP DEFAULT NOW()
  )
`

const CREATE_OURA_USER_MAPPINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS oura_user_mappings (
    oura_user_id VARCHAR(255) PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_OURA_WEBHOOK_SUBSCRIPTIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS oura_webhook_subscriptions (
    oura_subscription_id VARCHAR(255) PRIMARY KEY,
    data_type VARCHAR(100) NOT NULL,
    event_type VARCHAR(20) NOT NULL,
    callback_url TEXT NOT NULL,
    expiration_time TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_STRAVA_ATHLETE_MAPPINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS strava_athlete_mappings (
    strava_athlete_id BIGINT PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_GARMIN_USER_MAPPINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS garmin_user_mappings (
    garmin_user_id VARCHAR(255) PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_WITHINGS_USER_MAPPINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS withings_user_mappings (
    withings_user_id VARCHAR(255) PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_WAHOO_USER_MAPPINGS_TABLE = `
  CREATE TABLE IF NOT EXISTS wahoo_user_mappings (
    wahoo_user_id VARCHAR(255) PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_OAUTH_CLIENTS_TABLE = `
  CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id VARCHAR(255) PRIMARY KEY,
    client_name VARCHAR(255) NOT NULL,
    redirect_uris JSONB NOT NULL DEFAULT '[]',
    token_endpoint_auth_method VARCHAR(50) NOT NULL DEFAULT 'none',
    created_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const CREATE_OAUTH_AUTHORIZATION_CODES_TABLE = `
  CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
    code VARCHAR(255) PRIMARY KEY,
    client_id VARCHAR(255) NOT NULL REFERENCES oauth_clients(client_id),
    username VARCHAR(255) NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge VARCHAR(255) NOT NULL,
    code_challenge_method VARCHAR(10) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN NOT NULL DEFAULT FALSE
  )
`

const CREATE_OAUTH_TOKENS_TABLE = `
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    token VARCHAR(255) PRIMARY KEY,
    token_type VARCHAR(10) NOT NULL CHECK (token_type IN ('access', 'refresh')),
    client_id VARCHAR(255) NOT NULL REFERENCES oauth_clients(client_id),
    username VARCHAR(255) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE,
    parent_token VARCHAR(255),
    created_at TIMESTAMPTZ DEFAULT NOW()
  )
`

const ALTER_OAUTH_TABLES = `
  ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS client_secret_hash TEXT;
  ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS scopes TEXT;
  ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS website TEXT;
  ALTER TABLE oauth_authorization_codes ADD COLUMN IF NOT EXISTS scope TEXT;
  ALTER TABLE oauth_tokens ADD COLUMN IF NOT EXISTS scope TEXT;
  ALTER TABLE oauth_tokens ALTER COLUMN expires_at DROP NOT NULL;
`

const CREATE_OAUTH_TOKENS_USER_CLIENT_INDEX = `
  CREATE INDEX IF NOT EXISTS oauth_tokens_user_client_idx ON oauth_tokens (username, client_id, created_at)
`

const LIVE_OAUTH_TOKEN = 'revoked = FALSE AND (expires_at IS NULL OR expires_at > NOW())'

/**
 * A token without a scope opens the whole account, so one held by an app is never found. This
 * version issues none, but a version from before apps can, to an app registered here, while a
 * deploy or a rollback has it running.
 */
const NOT_AN_APPS_UNSCOPED_TOKEN = `(
  oauth_tokens.scope IS NOT NULL
  OR NOT EXISTS (
    SELECT 1 FROM oauth_clients c WHERE c.client_id = oauth_tokens.client_id AND c.scopes IS NOT NULL
  )
)`

const insertOAuthToken = async (client: Queryable, token: OAuthToken): Promise<void> => {
  await client.query(
    `INSERT INTO oauth_tokens (token, token_type, client_id, username, expires_at, revoked, parent_token, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      token.token,
      token.token_type,
      token.client_id,
      token.username,
      token.expires_at,
      token.revoked,
      token.parent_token,
      token.scope,
    ],
  )
}

/**
 * Serialises rotating and disconnecting one sign-in: a disconnect beside an uncommitted rotation
 * would not see the new pair, and would leave it live.
 */
const lockOAuthGrant = async (tx: Queryable, username: string, clientId: string): Promise<void> => {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`oauth_grant:${username}:${clientId}`])
}

const CREATE_WEBAUTHN_USER_HANDLES_TABLE = `
  CREATE TABLE IF NOT EXISTS webauthn_user_handles (
    user_handle UUID PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`

/**
 * A provider's `<provider>_user_mappings` table, which maps its user id to an Aurboda user so webhook events find
 * them. A user has at most one mapping: storing a new one drops the old.
 */
export const externalUserMappings = (
  deps: CentralDbDeps,
  table: `${string}_user_mappings`,
  idColumn: `${string}_user_id`,
) => ({
  upsert: async (externalId: string, username: string): Promise<void> =>
    deps.withTransaction(async (tx) => {
      await tx.query(`DELETE FROM ${table} WHERE username = $1 AND ${idColumn} <> $2`, [username, externalId])
      await tx.query(
        `INSERT INTO ${table} (${idColumn}, username, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (${idColumn}) DO UPDATE SET username = $2, updated_at = NOW()`,
        [externalId, username],
      )
    }),

  getUsername: async (externalId: string): Promise<string | null> => {
    const client = await deps.getClient()
    const result = await client.query<{ username: string }>(
      `SELECT username FROM ${table} WHERE ${idColumn} = $1`,
      [externalId],
    )
    return result.rows[0]?.username ?? null
  },

  getExternalId: async (username: string): Promise<string | null> => {
    const client = await deps.getClient()
    const result = await client.query<{ external_id: string }>(
      `SELECT ${idColumn} AS external_id FROM ${table} WHERE username = $1`,
      [username],
    )
    return result.rows[0]?.external_id ?? null
  },

  deleteByUsername: async (username: string): Promise<boolean> => {
    const client = await deps.getClient()
    const result = await client.query(`DELETE FROM ${table} WHERE username = $1`, [username])
    return (result.rowCount ?? 0) > 0
  },
})

export const createCentralDb = (deps: CentralDbDeps): CentralDb => {
  const { getClient } = deps
  const withingsMappings = externalUserMappings(deps, 'withings_user_mappings', 'withings_user_id')
  const wahooMappings = externalUserMappings(deps, 'wahoo_user_mappings', 'wahoo_user_id')

  return {
    addAdmin: async (username: string): Promise<void> => {
      const client = await getClient()
      await client.query(`INSERT INTO admins (username) VALUES ($1) ON CONFLICT (username) DO NOTHING`, [
        username,
      ])
    },

    deleteAllOuraWebhookSubscriptions: async (): Promise<number> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM oura_webhook_subscriptions')
      return result.rowCount ?? 0
    },

    deleteOuraUserMapping: async (ouraUserId: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM oura_user_mappings WHERE oura_user_id = $1', [
        ouraUserId,
      ])
      return (result.rowCount ?? 0) > 0
    },

    deleteOuraUserMappingsByUsername: async (username: string): Promise<number> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM oura_user_mappings WHERE username = $1', [username])
      return result.rowCount ?? 0
    },

    deleteOuraWebhookSubscription: async (ouraSubscriptionId: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query(
        'DELETE FROM oura_webhook_subscriptions WHERE oura_subscription_id = $1',
        [ouraSubscriptionId],
      )
      return (result.rowCount ?? 0) > 0
    },

    getAdminCount: async (): Promise<number> => {
      const client = await getClient()
      const result = await client.query('SELECT COUNT(*)::integer as count FROM admins')
      return result.rows[0].count
    },

    getAdmins: async (): Promise<string[]> => {
      const client = await getClient()
      const result = await client.query('SELECT username FROM admins ORDER BY created_at')
      return result.rows.map((row) => row.username)
    },

    getAuditLogRetentionDays: async (): Promise<number> => {
      const client = await getClient()
      const result = await client.query('SELECT value FROM server_settings WHERE key = $1', [
        'audit_log_retention_days',
      ])
      if (result.rows.length === 0) return 3
      return result.rows[0].value as number
    },

    getLastFmApiKey: async (): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query('SELECT value FROM server_settings WHERE key = $1', [
        'lastfm_api_key',
      ])
      if (result.rows.length === 0) return null
      return result.rows[0].value as string
    },

    getOuraWebhookEnabled: async (): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('SELECT value FROM server_settings WHERE key = $1', [
        'oura_webhook_enabled',
      ])
      if (result.rows.length === 0) return false
      return result.rows[0].value as boolean
    },

    getOuraWebhookSubscriptions: async (): Promise<OuraWebhookSubscription[]> => {
      const client = await getClient()
      const result = await client.query(
        'SELECT oura_subscription_id, data_type, event_type, callback_url, expiration_time, created_at, updated_at FROM oura_webhook_subscriptions ORDER BY created_at',
      )
      return result.rows
    },

    getServerSetting: async <K extends keyof ServerSettings>(key: K): Promise<ServerSettings[K] | null> => {
      const client = await getClient()
      const result = await client.query('SELECT value FROM server_settings WHERE key = $1', [key])
      if (result.rows.length === 0) return null
      return result.rows[0].value as ServerSettings[K]
    },

    getSignupMode: async (): Promise<SignupMode> => {
      const client = await getClient()
      const result = await client.query('SELECT value FROM server_settings WHERE key = $1', ['signup_mode'])
      if (result.rows.length === 0) return 'open'
      return result.rows[0].value as SignupMode
    },

    getUsernameByOuraUserId: async (ouraUserId: string): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query('SELECT username FROM oura_user_mappings WHERE oura_user_id = $1', [
        ouraUserId,
      ])
      if (result.rows.length === 0) return null
      return result.rows[0].username
    },

    initializeCentralDb: async (initialSignupMode = 'open') => {
      const client = await getClient()
      await client.query(CREATE_SERVER_SETTINGS_TABLE)
      await client.query(CREATE_ADMINS_TABLE)
      await client.query(CREATE_OURA_USER_MAPPINGS_TABLE)
      await client.query(CREATE_OURA_WEBHOOK_SUBSCRIPTIONS_TABLE)
      await client.query(CREATE_STRAVA_ATHLETE_MAPPINGS_TABLE)
      await client.query(CREATE_GARMIN_USER_MAPPINGS_TABLE)
      await client.query(CREATE_WITHINGS_USER_MAPPINGS_TABLE)
      await client.query(CREATE_WAHOO_USER_MAPPINGS_TABLE)
      await client.query(CREATE_OAUTH_CLIENTS_TABLE)
      await client.query(CREATE_OAUTH_AUTHORIZATION_CODES_TABLE)
      await client.query(CREATE_OAUTH_TOKENS_TABLE)
      await client.query(ALTER_OAUTH_TABLES)
      await client.query(CREATE_OAUTH_TOKENS_USER_CLIENT_INDEX)
      await client.query(CREATE_WEBAUTHN_USER_HANDLES_TABLE)
      await client.query(CREATE_API_TOKENS_TABLE)
      await client.query(CREATE_API_TOKENS_INDEX)
      await client.query(ALTER_API_TOKENS_COLUMNS)
      await client.query(CREATE_HEALTH_BRIDGE_INVITATIONS_TABLE)
      await client.query(CREATE_HEALTH_BRIDGE_INVITATIONS_INDEX)
      await client.query(CREATE_HEALTH_BRIDGE_DEVICES_TABLE)
      await client.query(ADD_HEALTH_BRIDGE_DEVICES_SLEEP_RESET_EPOCH)
      await client.query(CREATE_SHARED_FOOD_ITEMS_TABLE)
      // Idempotently bring shared_food_items in line with the current
      // NUTRIENT_FIELD_NAMES — `CREATE TABLE IF NOT EXISTS` doesn't add new
      // columns to an existing table, so each new nutrient field needs an
      // explicit ADD COLUMN here.
      for (const field of NUTRIENT_FIELD_NAMES) {
        await client.query(`ALTER TABLE shared_food_items ADD COLUMN IF NOT EXISTS ${field} DOUBLE PRECISION`)
      }
      // Backfill a base unit for every shared food that lacks one, so all
      // foods have at least one (base) unit to log in. Central rows are
      // reference data measured per 100 g (e.g. Livsmedelsverket) — use 100 g
      // where there's no other signal. (Per-user foods get 1 portion — see
      // db/connection.ts.)
      await client.query(
        `ALTER TABLE shared_food_items ADD COLUMN IF NOT EXISTS default_quantity DOUBLE PRECISION`,
      )
      await client.query(`ALTER TABLE shared_food_items ADD COLUMN IF NOT EXISTS default_unit VARCHAR(100)`)
      await client.query(`UPDATE shared_food_items SET default_quantity = 100 WHERE default_quantity IS NULL`)
      await client.query(
        `UPDATE shared_food_items SET default_unit = 'g' WHERE default_unit IS NULL OR default_unit = ''`,
      )
      for (const stmt of ALTER_SHARED_FOOD_ITEMS_COLUMNS) await client.query(stmt)
      for (const stmt of CREATE_SHARED_FOOD_ITEMS_INDEXES) await client.query(stmt)
      await client.query(CREATE_IMPORT_JOBS_TABLE)
      for (const stmt of CREATE_IMPORT_JOBS_INDEXES) await client.query(stmt)

      await client.query(CREATE_USER_ACCOUNTS_TABLE)
      for (const stmt of [
        ...ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
        ...ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
        ...ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
        ...ALTER_USER_ACCOUNTS_PASSKEY_COLUMNS,
        ...ALTER_USER_ACCOUNTS_SESSION_COLUMNS,
      ]) {
        await client.query(stmt)
      }
      await deps.withTransaction(separateSharedVerifiedEmails)
      await client.query(CREATE_ACCOUNT_EMAIL_TOKENS_TABLE)
      for (const stmt of CREATE_ACCOUNT_EMAIL_TOKENS_INDEXES) await client.query(stmt)
      await client.query(CREATE_SESSION_CONFIRMATIONS_TABLE)
      await client.query(CREATE_SESSION_CONFIRMATIONS_INDEX)
      await client.query(CREATE_DELETED_USERNAMES_TABLE)
      await client.query(CREATE_USER_USAGE_DAILY_TABLE)
      for (const stmt of CREATE_USER_USAGE_DAILY_INDEXES) await client.query(stmt)

      await client.query(CREATE_INSTANCE_ACTOR_TABLE)
      await client.query(CREATE_RELAYS_TABLE)
      await client.query(CREATE_FEDERATION_DELIVERY_FAILURES_TABLE)
      for (const stmt of ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS) await client.query(stmt)
      await client.query(CREATE_INSTANCE_TAG_FOLLOWS_TABLE)
      await client.query(CREATE_PUBLIC_TAG_POSTS_TABLE)
      await client.query(ADD_PUBLIC_TAG_POSTS_ANNOUNCE_ACTORS)
      for (const stmt of CREATE_PUBLIC_TAG_POSTS_INDEXES) await client.query(stmt)
      await client.query(CREATE_PUBLIC_TAG_HIDDEN_TABLE)
      await client.query(CREATE_PUBLIC_TAG_BLOCKS_TABLE)
      await client.query(CREATE_LINK_CARDS_TABLE)

      await client.query(CREATE_OIDC_PROVIDERS_TABLE)
      for (const stmt of ALTER_OIDC_PROVIDERS_COLUMNS) await client.query(stmt)
      await client.query(CREATE_OIDC_LINKS_TABLE)
      await client.query(CREATE_OIDC_FLOWS_TABLE)
      for (const stmt of ALTER_OIDC_FLOWS_COLUMNS) await client.query(stmt)
      for (const stmt of [CREATE_OIDC_CODES_TABLE, ...ALTER_OIDC_CODES_COLUMNS, ...CREATE_OIDC_INDEXES]) {
        await client.query(stmt)
      }

      await client.query(CREATE_SHARED_NUTRIENT_RECOMMENDATIONS_TABLE)
      await deps.withTransaction((tx) => seedSharedNutrientRecommendations(tx))

      const seeded = await client.query(
        `INSERT INTO server_settings (key, value)
         VALUES ('signup_mode', $1)
         ON CONFLICT (key) DO NOTHING
         RETURNING key`,
        [JSON.stringify(initialSignupMode)],
      )
      return (seeded.rowCount ?? 0) > 0
    },

    ...createAccountEmailTokensApi(getClient, deps.withTransaction),
    ...createApiTokensApi(getClient, deps.withTransaction),
    ...createSharedFoodItemsApi(getClient),
    ...createCentralImportJobsApi(getClient),
    ...createDeletedUsernamesApi(getClient, deps.withTransaction),
    ...createFederationDeliveryFailuresApi(getClient),
    ...createHealthBridgeCentralApi(getClient, deps.withTransaction),
    ...createLinkCardsApi(getClient),
    ...createOidcApi(getClient, deps.withTransaction),
    ...createPublicTagsApi(getClient),
    ...createRelaysApi(getClient),
    ...createSessionConfirmationsApi(getClient, deps.withTransaction),
    ...createSharedNutrientRecommendationsApi(getClient),
    ...createUserAccountsApi(getClient),
    ...createUserUsageApi(getClient),
    ...createWebPushKeysApi(getClient),

    isAdmin: async (username: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('SELECT 1 FROM admins WHERE username = $1', [username])
      return result.rows.length > 0
    },

    removeAdmin: async (username: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM admins WHERE username = $1', [username])
      return (result.rowCount ?? 0) > 0
    },

    setAuditLogRetentionDays: async (days: number): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO server_settings (key, value, updated_at)
         VALUES ('audit_log_retention_days', $1, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
        [JSON.stringify(days)],
      )
    },

    setLastFmApiKey: async (key: string | null): Promise<void> => {
      const client = await getClient()
      if (key === null) {
        await client.query('DELETE FROM server_settings WHERE key = $1', ['lastfm_api_key'])
      } else {
        await client.query(
          `INSERT INTO server_settings (key, value, updated_at)
           VALUES ('lastfm_api_key', $1, NOW())
           ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
          [JSON.stringify(key)],
        )
      }
    },

    setOuraWebhookEnabled: async (enabled: boolean): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO server_settings (key, value, updated_at)
         VALUES ('oura_webhook_enabled', $1, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
        [JSON.stringify(enabled)],
      )
    },

    setServerSetting: async <K extends keyof ServerSettings>(
      key: K,
      value: ServerSettings[K],
    ): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO server_settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
        [key, JSON.stringify(value)],
      )
    },

    setSignupMode: async (mode: SignupMode): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO server_settings (key, value, updated_at)
         VALUES ('signup_mode', $1, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = NOW()`,
        [JSON.stringify(mode)],
      )
    },

    upsertOuraUserMapping: async (ouraUserId: string, username: string): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO oura_user_mappings (oura_user_id, username, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (oura_user_id) DO UPDATE SET username = $2, updated_at = NOW()`,
        [ouraUserId, username],
      )
    },

    upsertStravaAthleteMapping: async (stravaAthleteId: string, username: string): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO strava_athlete_mappings (strava_athlete_id, username, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (strava_athlete_id) DO UPDATE SET username = $2, updated_at = NOW()`,
        [stravaAthleteId, username],
      )
    },

    getUsernameByStravaAthleteId: async (stravaAthleteId: string): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query(
        'SELECT username FROM strava_athlete_mappings WHERE strava_athlete_id = $1',
        [stravaAthleteId],
      )
      if (result.rows.length === 0) return null
      return result.rows[0].username
    },

    deleteStravaAthleteMapping: async (stravaAthleteId: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM strava_athlete_mappings WHERE strava_athlete_id = $1', [
        stravaAthleteId,
      ])
      return (result.rowCount ?? 0) > 0
    },

    deleteStravaAthleteMappingByUsername: async (username: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM strava_athlete_mappings WHERE username = $1', [username])
      return (result.rowCount ?? 0) > 0
    },

    upsertGarminUserMapping: async (garminUserId: string, username: string): Promise<string | null> =>
      deps.withTransaction(async (tx) => {
        const current = await tx.query<{ username: string }>(
          'SELECT username FROM garmin_user_mappings WHERE garmin_user_id = $1 FOR UPDATE',
          [garminUserId],
        )
        const previous = current.rows[0]?.username ?? null
        await tx.query('DELETE FROM garmin_user_mappings WHERE username = $1 AND garmin_user_id <> $2', [
          username,
          garminUserId,
        ])
        await tx.query(
          `INSERT INTO garmin_user_mappings (garmin_user_id, username, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (garmin_user_id) DO UPDATE SET username = $2, updated_at = NOW()`,
          [garminUserId, username],
        )
        return previous !== null && previous !== username ? previous : null
      }),

    getUsernameByGarminUserId: async (garminUserId: string): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query<{ username: string }>(
        'SELECT username FROM garmin_user_mappings WHERE garmin_user_id = $1',
        [garminUserId],
      )
      return result.rows[0]?.username ?? null
    },

    getGarminUserIdByUsername: async (username: string): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query<{ garmin_user_id: string }>(
        'SELECT garmin_user_id FROM garmin_user_mappings WHERE username = $1',
        [username],
      )
      return result.rows[0]?.garmin_user_id ?? null
    },

    deleteGarminUserMappingByUsername: async (username: string): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('DELETE FROM garmin_user_mappings WHERE username = $1', [username])
      return (result.rowCount ?? 0) > 0
    },

    upsertWithingsUserMapping: withingsMappings.upsert,
    getUsernameByWithingsUserId: withingsMappings.getUsername,
    getWithingsUserIdByUsername: withingsMappings.getExternalId,
    deleteWithingsUserMappingByUsername: withingsMappings.deleteByUsername,

    upsertWahooUserMapping: wahooMappings.upsert,
    getUsernameByWahooUserId: wahooMappings.getUsername,
    getWahooUserIdByUsername: wahooMappings.getExternalId,
    deleteWahooUserMappingByUsername: wahooMappings.deleteByUsername,

    upsertOuraWebhookSubscription: async (
      sub: Omit<OuraWebhookSubscription, 'created_at' | 'updated_at'>,
    ): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO oura_webhook_subscriptions (oura_subscription_id, data_type, event_type, callback_url, expiration_time, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (oura_subscription_id) DO UPDATE SET
           data_type = $2, event_type = $3, callback_url = $4, expiration_time = $5, updated_at = NOW()`,
        [sub.oura_subscription_id, sub.data_type, sub.event_type, sub.callback_url, sub.expiration_time],
      )
    },

    createOAuthClient: async (client_data: NewOAuthClient): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash, scopes, website)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          client_data.client_id,
          client_data.client_name,
          JSON.stringify(client_data.redirect_uris),
          client_data.token_endpoint_auth_method,
          client_data.client_secret_hash ?? null,
          client_data.scopes ?? null,
          client_data.website ?? null,
        ],
      )
    },

    getOAuthClient: async (clientId: string): Promise<OAuthClient | null> => {
      const client = await getClient()
      const result = await client.query(
        `SELECT client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash, scopes, website, created_at
         FROM oauth_clients
         WHERE client_id = $1`,
        [clientId],
      )
      if (result.rows.length === 0) return null
      return result.rows[0]
    },

    saveAuthorizationCode: async (code: Omit<OAuthAuthorizationCode, 'used'>): Promise<void> => {
      const client = await getClient()
      await client.query(
        `INSERT INTO oauth_authorization_codes (code, client_id, username, redirect_uri, code_challenge, code_challenge_method, expires_at, scope)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          code.code,
          code.client_id,
          code.username,
          code.redirect_uri,
          code.code_challenge,
          code.code_challenge_method,
          code.expires_at,
          code.scope,
        ],
      )
    },

    consumeAuthorizationCode: async (
      stored: readonly string[],
      clientId: string,
    ): Promise<OAuthAuthorizationCode | null> => {
      const client = await getClient()
      const result = await client.query(
        `UPDATE oauth_authorization_codes
         SET used = TRUE
         WHERE code = ANY($1) AND client_id = $2 AND used = FALSE AND expires_at > NOW()
         RETURNING code, client_id, username, redirect_uri, code_challenge, code_challenge_method, scope, expires_at, used`,
        [stored, clientId],
      )
      if (result.rows.length === 0) return null
      return result.rows[0]
    },

    saveOAuthToken: async (token: OAuthToken): Promise<void> => insertOAuthToken(await getClient(), token),

    grantOAuthAccess: (
      { client_id, scope, username }: Pick<OAuthToken, 'client_id' | 'scope' | 'username'>,
      tokens: readonly OAuthToken[],
    ): Promise<void> =>
      deps.withTransaction(async (tx) => {
        await lockOAuthGrant(tx, username, client_id)
        const others = [username, client_id, scope]
        await tx.query(
          `UPDATE oauth_authorization_codes SET used = TRUE
           WHERE username = $1 AND client_id = $2 AND used = FALSE AND scope IS DISTINCT FROM $3`,
          others,
        )
        await tx.query(
          `UPDATE oauth_tokens SET revoked = TRUE
           WHERE username = $1 AND client_id = $2 AND ${LIVE_OAUTH_TOKEN} AND scope IS DISTINCT FROM $3`,
          others,
        )
        for (const token of tokens) await insertOAuthToken(tx, token)
      }),

    getLastOAuthScope: async (username: string, clientId: string): Promise<string | null | undefined> => {
      const client = await getClient()
      const result = await client.query<Pick<OAuthToken, 'scope'>>(
        'SELECT scope FROM oauth_tokens WHERE username = $1 AND client_id = $2 ORDER BY created_at DESC, token DESC LIMIT 1',
        [username, clientId],
      )
      return result.rows[0]?.scope
    },

    getOAuthToken: async (stored: readonly string[]): Promise<FoundOAuthToken | null> => {
      const client = await getClient()
      const result = await client.query(
        `SELECT token, token_type, client_id, username, scope, expires_at, revoked, parent_token, created_at,
                EXISTS (
                  SELECT 1 FROM oauth_clients c WHERE c.client_id = oauth_tokens.client_id AND c.scopes IS NOT NULL
                ) AS for_app
         FROM oauth_tokens
         WHERE token = ANY($1) AND ${LIVE_OAUTH_TOKEN} AND ${NOT_AN_APPS_UNSCOPED_TOKEN}`,
        [stored],
      )
      if (result.rows.length === 0) return null
      return result.rows[0]
    },

    revokeOAuthToken: async (stored: readonly string[]): Promise<boolean> => {
      const client = await getClient()
      const result = await client.query('UPDATE oauth_tokens SET revoked = TRUE WHERE token = ANY($1)', [
        stored,
      ])
      return (result.rowCount ?? 0) > 0
    },

    rotateOAuthRefreshToken: (old: OAuthToken, next: readonly OAuthToken[]): Promise<boolean> =>
      deps.withTransaction(async (tx) => {
        await lockOAuthGrant(tx, old.username, old.client_id)
        const ended = await tx.query(
          `UPDATE oauth_tokens SET revoked = TRUE WHERE token = $1 AND ${LIVE_OAUTH_TOKEN} RETURNING token`,
          [old.token],
        )
        if (ended.rows.length === 0) return false
        if (old.parent_token) {
          await tx.query('UPDATE oauth_tokens SET revoked = TRUE WHERE token = $1', [old.parent_token])
        }
        for (const token of next) await insertOAuthToken(tx, token)
        return true
      }),

    listOAuthConnections: async (username: string): Promise<OAuthConnection[]> => {
      const client = await getClient()
      const result = await client.query<OAuthConnection>(
        `SELECT c.client_id, c.client_name, c.website, t.connected_at, c.scopes IS NOT NULL AS for_app,
                CASE WHEN c.scopes IS NULL AND t.has_whole_account THEN NULL ELSE t.scopes END AS scopes
         FROM (
           SELECT client_id,
                  MIN(created_at) AS connected_at,
                  BOOL_OR(scope IS NULL) FILTER (WHERE ${LIVE_OAUTH_TOKEN}) AS has_whole_account,
                  STRING_AGG(DISTINCT scope, ' ') FILTER (WHERE ${LIVE_OAUTH_TOKEN}) AS scopes
           FROM oauth_tokens
           WHERE username = $1
           GROUP BY client_id
           HAVING BOOL_OR(${LIVE_OAUTH_TOKEN})
         ) t
         JOIN oauth_clients c ON c.client_id = t.client_id
         ORDER BY t.connected_at DESC, c.client_id`,
        [username],
      )
      return result.rows
    },

    disconnectOAuthClient: (username: string, clientId: string): Promise<number> =>
      deps.withTransaction(async (tx) => {
        await lockOAuthGrant(tx, username, clientId)
        await tx.query(
          'UPDATE oauth_authorization_codes SET used = TRUE WHERE username = $1 AND client_id = $2 AND used = FALSE',
          [username, clientId],
        )
        const result = await tx.query(
          `UPDATE oauth_tokens SET revoked = TRUE WHERE username = $1 AND client_id = $2 AND ${LIVE_OAUTH_TOKEN}`,
          [username, clientId],
        )
        return result.rowCount ?? 0
      }),

    cleanupExpiredOAuth: async (): Promise<void> => {
      const client = await getClient()
      await client.query('DELETE FROM oauth_authorization_codes WHERE expires_at < NOW()')
      // Two rows of each user and client stay: `listOAuthConnections` reads "connected since" from the oldest, and
      // `getLastOAuthScope` reads the newest.
      await client.query(
        `DELETE FROM oauth_tokens t
         WHERE t.expires_at < NOW()
           AND EXISTS (
             SELECT 1 FROM oauth_tokens older
             WHERE older.username = t.username AND older.client_id = t.client_id
               AND (older.created_at, older.token) < (t.created_at, t.token)
           )
           AND EXISTS (
             SELECT 1 FROM oauth_tokens newer
             WHERE newer.username = t.username AND newer.client_id = t.client_id
               AND (newer.created_at, newer.token) > (t.created_at, t.token)
           )`,
      )
      await client.query(
        `DELETE FROM oauth_clients c
         WHERE c.created_at < NOW() - INTERVAL '7 days'
           AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = c.client_id)
           AND NOT EXISTS (SELECT 1 FROM oauth_authorization_codes a WHERE a.client_id = c.client_id)`,
      )
    },

    getOrCreateWebAuthnUserHandle: async (username: string): Promise<string> => {
      const client = await getClient()
      const existing = await client.query<{ user_handle: string }>(
        'SELECT user_handle FROM webauthn_user_handles WHERE username = $1',
        [username],
      )
      if (existing.rows.length > 0) return existing.rows[0].user_handle
      const inserted = await client.query<{ user_handle: string }>(
        `INSERT INTO webauthn_user_handles (user_handle, username)
         VALUES (gen_random_uuid(), $1)
         ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username
         RETURNING user_handle`,
        [username],
      )
      return inserted.rows[0].user_handle
    },

    insertWebAuthnUserHandle: async (username: string, userHandle: string): Promise<void> => {
      const client = await getClient()
      await client.query(`INSERT INTO webauthn_user_handles (user_handle, username) VALUES ($1, $2)`, [
        userHandle,
        username,
      ])
    },

    deleteWebAuthnUserHandle: async (username: string): Promise<void> => {
      const client = await getClient()
      await client.query('DELETE FROM webauthn_user_handles WHERE username = $1', [username])
    },

    getUsernameByWebAuthnUserHandle: async (userHandle: string): Promise<string | null> => {
      const client = await getClient()
      const result = await client.query<{ username: string }>(
        'SELECT username FROM webauthn_user_handles WHERE user_handle = $1',
        [userHandle],
      )
      return result.rows[0]?.username ?? null
    },
  }
}

const CENTRAL_POOL_MAX = 5
const CENTRAL_POOL_IDLE_TIMEOUT_MS = 30_000
const CENTRAL_POOL_CONNECTION_TIMEOUT_MS = 30_000

let centralPool: Promise<UserDb> | null = null
let centralDbInstance: CentralDb | null = null

const createCentralPool = async (): Promise<UserDb> => {
  const dbReady = await ensureDatabase()
  if (!dbReady) {
    throw new Error('Failed to initialize central database')
  }
  return createRolePool({
    connectionTimeoutMillis: CENTRAL_POOL_CONNECTION_TIMEOUT_MS,
    database: getDbParams().database,
    idleTimeoutMillis: CENTRAL_POOL_IDLE_TIMEOUT_MS,
    max: CENTRAL_POOL_MAX,
  })
}

/** Cached as a promise so concurrent first callers share one pool; a failure is not cached. */
const getCentralDbClient = (): Promise<UserDb> => {
  if (!centralPool) {
    centralPool = createCentralPool().catch((err: unknown) => {
      centralPool = null
      throw err
    })
  }
  return centralPool
}

/** Ends the central pool, if one was opened. A later query opens a fresh one. */
export const closeCentralDb = async (): Promise<void> => {
  const pool = centralPool
  centralPool = null
  if (pool) await (await pool).end()
}

/**
 * Call initializeCentralDb() before using other methods.
 */
export const getCentralDb = (): CentralDb => {
  if (!centralDbInstance) {
    centralDbInstance = createCentralDb({
      getClient: getCentralDbClient,
      withTransaction: async (fn) => withTransaction(await getCentralDbClient(), fn),
    })
  }
  return centralDbInstance
}

const allowSignupOpen = ['true', '1', 'yes', 'on']
const allowSignupClosed = ['false', '0', 'no', 'off']

const normalizeAllowSignup = (allowSignup: string | undefined): string =>
  (allowSignup ?? '').trim().toLowerCase()

/**
 * `ALLOW_SIGNUP` only seeds a fresh install. It is never applied again: re-applying it on every
 * start closed signups an admin had opened, at each deploy. An unrecognised value closes signups.
 */
export const signupModeFromEnv = (allowSignup: string | undefined): SignupMode => {
  const value = normalizeAllowSignup(allowSignup)
  return value === '' || allowSignupOpen.includes(value) ? 'open' : 'closed'
}

export const signupEnvWarning = (allowSignup: string | undefined): string | null => {
  const value = normalizeAllowSignup(allowSignup)
  if (value === '' || allowSignupOpen.includes(value) || allowSignupClosed.includes(value)) return null
  return `ALLOW_SIGNUP=${allowSignup} is not recognised and starts a fresh install with signups closed; accepted values are ${allowSignupOpen.join(', ')} (open) and ${allowSignupClosed.join(', ')} (closed).`
}

const signupModeDescriptions: Record<SignupMode, string> = {
  closed: 'signups are closed',
  invite_only: 'signups are by invitation only',
  open: 'signups are open',
}

export const signupEnvNotice = (
  allowSignup: string | undefined,
  seeded: boolean,
  storedMode: SignupMode,
): string | null => {
  if (allowSignup === undefined || seeded || signupModeFromEnv(allowSignup) === storedMode) return null
  return `ALLOW_SIGNUP=${allowSignup} is ignored: ${signupModeDescriptions[storedMode]} in the admin settings, which decide after the first start.`
}

/**
 * Should be called once at server startup.
 */
export const initializeCentralDb = async (): Promise<void> => {
  const db = getCentralDb()
  const allowSignupEnv = process.env.ALLOW_SIGNUP
  const warning = signupEnvWarning(allowSignupEnv)
  if (warning) console.warn(warning)
  const seeded = await db.initializeCentralDb(signupModeFromEnv(allowSignupEnv))
  if (allowSignupEnv !== undefined && !seeded) {
    const notice = signupEnvNotice(allowSignupEnv, seeded, await db.getSignupMode())
    if (notice) console.info(notice)
  }

  console.info('Central database initialized')
}
