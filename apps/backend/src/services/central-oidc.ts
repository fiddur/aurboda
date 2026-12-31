import type { OidcClient, OidcPreset } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'
import type { DynamicTokenEndpointAuthMethod } from './oidc-client.ts'

export const CREATE_OIDC_PROVIDERS_TABLE = `
  CREATE TABLE IF NOT EXISTS oidc_providers (
    id                    VARCHAR(31) PRIMARY KEY,
    display_name          TEXT NOT NULL,
    issuer                TEXT NOT NULL,
    client_id             TEXT NOT NULL,
    client_secret         TEXT NOT NULL,
    allowed_email_domains TEXT[] NOT NULL DEFAULT '{}',
    allow_signup          BOOLEAN NOT NULL DEFAULT FALSE,
    preset                TEXT,
    enabled               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`

export const CREATE_OIDC_LINKS_TABLE = `
  CREATE TABLE IF NOT EXISTS oidc_links (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id   VARCHAR(31) NOT NULL REFERENCES oidc_providers(id) ON DELETE CASCADE,
    issuer        TEXT NOT NULL,
    subject       TEXT NOT NULL,
    username      VARCHAR(255) NOT NULL,
    email         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ,
    UNIQUE (issuer, subject)
  )
`

export const CREATE_OIDC_FLOWS_TABLE = `
  CREATE TABLE IF NOT EXISTS oidc_flows (
    state_hash    TEXT PRIMARY KEY,
    provider_id   VARCHAR(31) NOT NULL REFERENCES oidc_providers(id) ON DELETE CASCADE,
    nonce         TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    intent        TEXT NOT NULL CHECK (intent IN ('login', 'link')),
    username      VARCHAR(255),
    invitation    TEXT,
    verifier_hash TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`

export const ALTER_OIDC_FLOWS_COLUMNS = ['ALTER TABLE oidc_flows ADD COLUMN IF NOT EXISTS client TEXT']

export const ALTER_OIDC_PROVIDERS_COLUMNS = [
  'ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS dynamic BOOLEAN NOT NULL DEFAULT FALSE',
  'ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS client_secret_expires_at TIMESTAMPTZ',
  'ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS token_endpoint_auth_method TEXT',
  "ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS discovered_domains TEXT[] NOT NULL DEFAULT '{}'",
  'ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ',
  'ALTER TABLE oidc_providers ADD COLUMN IF NOT EXISTS show_on_login BOOLEAN NOT NULL DEFAULT FALSE',
  'CREATE UNIQUE INDEX IF NOT EXISTS oidc_providers_dynamic_issuer_idx ON oidc_providers (issuer) WHERE dynamic',
]

/** The most email domains one dynamic provider remembers as having led to it. */
export const MAX_DISCOVERED_DOMAINS = 50

export const CREATE_OIDC_CODES_TABLE = `
  CREATE TABLE IF NOT EXISTS oidc_codes (
    code_hash      TEXT PRIMARY KEY,
    kind           TEXT NOT NULL CHECK (kind IN ('login', 'signup', 'link')),
    username       VARCHAR(255),
    provider_id    VARCHAR(31) NOT NULL REFERENCES oidc_providers(id) ON DELETE CASCADE,
    issuer         TEXT NOT NULL,
    subject        TEXT NOT NULL,
    email          TEXT,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    name           TEXT,
    invitation     TEXT,
    verifier_hash  TEXT NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`

export const ALTER_OIDC_CODES_COLUMNS = [
  'ALTER TABLE oidc_codes ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ',
]

export const CREATE_OIDC_INDEXES = [
  'CREATE INDEX IF NOT EXISTS oidc_links_username_idx ON oidc_links (username)',
  'CREATE INDEX IF NOT EXISTS oidc_flows_created_at_idx ON oidc_flows (created_at)',
  'CREATE INDEX IF NOT EXISTS oidc_codes_created_at_idx ON oidc_codes (created_at)',
]

export interface OidcProviderRecord {
  id: string
  display_name: string
  issuer: string
  client_id: string
  client_secret: string
  allowed_email_domains: string[]
  allow_signup: boolean
  preset: OidcPreset | null
  enabled: boolean
  /** Registered by Aurboda itself with an issuer found from an email (dynamic client registration). */
  dynamic: boolean
  client_secret_expires_at: Date | null
  token_endpoint_auth_method: DynamicTokenEndpointAuthMethod | null
  /** The email domains whose discovery led to this (dynamic) issuer. */
  discovered_domains: string[]
  last_used_at: Date | null
  /** A dynamic provider the admin adopted: a button on the login page, treated as configured. */
  show_on_login: boolean
  created_at: Date
  updated_at: Date
}

export type OidcProviderInput = Omit<
  OidcProviderRecord,
  | 'created_at'
  | 'updated_at'
  | 'dynamic'
  | 'client_secret_expires_at'
  | 'token_endpoint_auth_method'
  | 'discovered_domains'
  | 'last_used_at'
  | 'show_on_login'
> &
  Partial<
    Pick<
      OidcProviderRecord,
      | 'dynamic'
      | 'client_secret_expires_at'
      | 'token_endpoint_auth_method'
      | 'discovered_domains'
      | 'last_used_at'
      | 'show_on_login'
    >
  >

export type OidcProviderFields = Partial<
  Omit<
    OidcProviderInput,
    | 'id'
    | 'dynamic'
    | 'client_secret_expires_at'
    | 'token_endpoint_auth_method'
    | 'discovered_domains'
    | 'last_used_at'
  >
>

export interface DynamicOidcRegistration {
  client_id: string
  client_secret: string
  client_secret_expires_at: Date | null
  token_endpoint_auth_method: DynamicTokenEndpointAuthMethod
}

export interface OidcLinkRecord {
  id: string
  provider_id: string
  provider_display_name: string
  provider_enabled: boolean
  issuer: string
  subject: string
  username: string
  email: string | null
  created_at: Date
  last_login_at: Date | null
}

export interface OidcLinkInput {
  provider_id: string
  issuer: string
  subject: string
  username: string
  email: string | null
}

export type OidcIntent = 'login' | 'link'

/** The `confirm` ones sign someone in once more who is signed in already. */
export type OidcFlowClient = OidcClient | 'confirm' | 'app_confirm'

export interface OidcFlowRecord {
  state_hash: string
  provider_id: string
  nonce: string
  code_verifier: string
  intent: OidcIntent
  username: string | null
  invitation: string | null
  /** sha256 of the verifier `start` handed to the browser that began the flow. */
  verifier_hash: string
  /** Null for the web; the app's send the callback to its custom scheme, and `confirm` to the confirm page. */
  client: OidcFlowClient | null
  created_at: Date
}

export type OidcCodeKind = 'login' | 'signup' | 'link'

export interface OidcCodeRecord {
  code_hash: string
  kind: OidcCodeKind
  username: string | null
  provider_id: string
  issuer: string
  subject: string
  email: string | null
  email_verified: boolean
  name: string | null
  invitation: string | null
  verifier_hash: string
  /** When the provider's answer arrived, before it was checked. Null in a code of an older version. */
  answered_at: Date | null
  created_at: Date
}

export interface OidcApi {
  listOidcProviders: () => Promise<OidcProviderRecord[]>
  getOidcProvider: (id: string) => Promise<OidcProviderRecord | null>
  /** Resolves to null when the id is taken. */
  insertOidcProvider: (input: OidcProviderInput) => Promise<OidcProviderRecord | null>
  updateOidcProvider: (id: string, fields: OidcProviderFields) => Promise<OidcProviderRecord | null>
  /** Deletes the provider with its links, flows and codes. Resolves to the links removed, or null when there was no such provider. */
  deleteOidcProvider: (id: string) => Promise<number | null>
  /** Resolves to null when the (issuer, subject) is linked already. */
  insertOidcLink: (input: OidcLinkInput) => Promise<OidcLinkRecord | null>
  getOidcLinkBySubject: (issuer: string, subject: string) => Promise<OidcLinkRecord | null>
  listOidcLinksForUser: (username: string) => Promise<OidcLinkRecord[]>
  listOidcLinksForProvider: (providerId: string) => Promise<OidcLinkRecord[]>
  /** A link to a provider that is turned off signs nobody in, and is not counted. */
  countEnabledOidcLinks: (username: string) => Promise<number>
  deleteOidcLink: (username: string, id: string) => Promise<boolean>
  recordOidcLogin: (id: string, email: string | null, at: Date) => Promise<void>
  saveOidcFlow: (flow: OidcFlowRecord) => Promise<void>
  /** Single use: the row is deleted as it is read. */
  takeOidcFlow: (stateHash: string) => Promise<OidcFlowRecord | null>
  saveOidcCode: (code: OidcCodeRecord) => Promise<void>
  /** Single use: the row is deleted as it is read. */
  takeOidcCode: (codeHash: string) => Promise<OidcCodeRecord | null>
  peekOidcCode: (codeHash: string) => Promise<OidcCodeRecord | null>
  /** Deletes the flows created before `flowsBefore` and the codes created before `codesBefore`. */
  pruneOidcFlows: (flowsBefore: Date, codesBefore: Date) => Promise<void>
  getDynamicOidcProviderByIssuer: (issuer: string) => Promise<OidcProviderRecord | null>
  /** A new client from registering again; bumps `updated_at` so a cached discovery of the old client is dropped. */
  updateDynamicOidcRegistration: (
    id: string,
    registration: DynamicOidcRegistration,
  ) => Promise<OidcProviderRecord | null>
  /** Marks the registration as expired at `at`, so the next use registers again. */
  expireDynamicOidcRegistration: (id: string, at: Date) => Promise<void>
  /** Sets `last_used_at` and remembers `domain` as having led to this provider (up to a cap). */
  noteOidcDiscovery: (id: string, domain: string, at: Date) => Promise<void>
  /**
   * Deletes the dynamic providers no account is linked to that were last used before `unusedBefore`,
   * and those beyond the newest `keepUnlinked` unlinked ones, but never one a sign-in under way
   * (an `oidc_flows` row) still needs, nor one the admin shows on the login page (neither deleted
   * nor counted among those kept). Resolves to the count deleted.
   */
  pruneDynamicOidcProviders: (unusedBefore: Date, keepUnlinked: number) => Promise<number>
}

const PROVIDER_COLUMNS =
  'id, display_name, issuer, client_id, client_secret, allowed_email_domains, allow_signup, preset, enabled, dynamic, client_secret_expires_at, token_endpoint_auth_method, discovered_domains, last_used_at, show_on_login, created_at, updated_at'

const LINK_COLUMNS =
  'l.id, l.provider_id, p.display_name AS provider_display_name, p.enabled AS provider_enabled, l.issuer, l.subject, l.username, l.email, l.created_at, l.last_login_at'

const FLOW_COLUMNS =
  'state_hash, provider_id, nonce, code_verifier, intent, username, invitation, verifier_hash, client, created_at'

const CODE_COLUMNS =
  'code_hash, kind, username, provider_id, issuer, subject, email, email_verified, name, invitation, verifier_hash, answered_at, created_at'

const UPDATABLE = [
  'display_name',
  'issuer',
  'client_id',
  'client_secret',
  'allowed_email_domains',
  'allow_signup',
  'preset',
  'enabled',
  'show_on_login',
] as const

const selectLinks = (where: string) =>
  `SELECT ${LINK_COLUMNS} FROM oidc_links l JOIN oidc_providers p ON p.id = l.provider_id WHERE ${where}`

export const createOidcApi = (
  getClient: () => Promise<Queryable>,
  withTransaction: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>,
): OidcApi => ({
  countEnabledOidcLinks: async (username) => {
    const client = await getClient()
    const result = await client.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM oidc_links l JOIN oidc_providers p ON p.id = l.provider_id WHERE l.username = $1 AND p.enabled',
      [username],
    )
    return result.rows[0].count
  },

  deleteOidcLink: async (username, id) => {
    const client = await getClient()
    const result = await client.query('DELETE FROM oidc_links WHERE id = $1 AND username = $2', [
      id,
      username,
    ])
    return (result.rowCount ?? 0) > 0
  },

  deleteOidcProvider: (id) =>
    withTransaction(async (tx) => {
      const links = await tx.query('DELETE FROM oidc_links WHERE provider_id = $1', [id])
      const result = await tx.query('DELETE FROM oidc_providers WHERE id = $1', [id])
      return (result.rowCount ?? 0) > 0 ? (links.rowCount ?? 0) : null
    }),

  expireDynamicOidcRegistration: async (id, at) => {
    const client = await getClient()
    await client.query('UPDATE oidc_providers SET client_secret_expires_at = $2 WHERE id = $1 AND dynamic', [
      id,
      at,
    ])
  },

  getDynamicOidcProviderByIssuer: async (issuer) => {
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `SELECT ${PROVIDER_COLUMNS} FROM oidc_providers WHERE issuer = $1 AND dynamic`,
      [issuer],
    )
    return result.rows[0] ?? null
  },

  getOidcLinkBySubject: async (issuer, subject) => {
    const client = await getClient()
    const result = await client.query<OidcLinkRecord>(selectLinks('l.issuer = $1 AND l.subject = $2'), [
      issuer,
      subject,
    ])
    return result.rows[0] ?? null
  },

  getOidcProvider: async (id) => {
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `SELECT ${PROVIDER_COLUMNS} FROM oidc_providers WHERE id = $1`,
      [id],
    )
    return result.rows[0] ?? null
  },

  insertOidcLink: async (input) => {
    const client = await getClient()
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO oidc_links (provider_id, issuer, subject, username, email)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (issuer, subject) DO NOTHING
       RETURNING id`,
      [input.provider_id, input.issuer, input.subject, input.username, input.email],
    )
    if (inserted.rows.length === 0) return null
    const result = await client.query<OidcLinkRecord>(selectLinks('l.id = $1'), [inserted.rows[0].id])
    return result.rows[0] ?? null
  },

  insertOidcProvider: async (input) => {
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `INSERT INTO oidc_providers
         (id, display_name, issuer, client_id, client_secret, allowed_email_domains, allow_signup, preset, enabled,
          dynamic, client_secret_expires_at, token_endpoint_auth_method, discovered_domains, last_used_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT DO NOTHING
       RETURNING ${PROVIDER_COLUMNS}`,
      [
        input.id,
        input.display_name,
        input.issuer,
        input.client_id,
        input.client_secret,
        input.allowed_email_domains,
        input.allow_signup,
        input.preset,
        input.enabled,
        input.dynamic ?? false,
        input.client_secret_expires_at ?? null,
        input.token_endpoint_auth_method ?? null,
        input.discovered_domains ?? [],
        input.last_used_at ?? null,
      ],
    )
    return result.rows[0] ?? null
  },

  listOidcLinksForProvider: async (providerId) => {
    const client = await getClient()
    const result = await client.query<OidcLinkRecord>(
      `${selectLinks('l.provider_id = $1')} ORDER BY l.created_at`,
      [providerId],
    )
    return result.rows
  },

  listOidcLinksForUser: async (username) => {
    const client = await getClient()
    const result = await client.query<OidcLinkRecord>(
      `${selectLinks('l.username = $1')} ORDER BY l.created_at`,
      [username],
    )
    return result.rows
  },

  listOidcProviders: async () => {
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `SELECT ${PROVIDER_COLUMNS} FROM oidc_providers ORDER BY created_at, id`,
    )
    return result.rows
  },

  noteOidcDiscovery: async (id, domain, at) => {
    const client = await getClient()
    await client.query(
      `UPDATE oidc_providers
       SET last_used_at = $2,
           discovered_domains = CASE
             WHEN $3 = ANY(discovered_domains) OR cardinality(discovered_domains) >= $4 THEN discovered_domains
             ELSE array_append(discovered_domains, $3::text)
           END
       WHERE id = $1`,
      [id, at, domain, MAX_DISCOVERED_DOMAINS],
    )
  },

  peekOidcCode: async (codeHash) => {
    const client = await getClient()
    const result = await client.query<OidcCodeRecord>(
      `SELECT ${CODE_COLUMNS} FROM oidc_codes WHERE code_hash = $1`,
      [codeHash],
    )
    return result.rows[0] ?? null
  },

  pruneOidcFlows: async (flowsBefore, codesBefore) => {
    const client = await getClient()
    await client.query('DELETE FROM oidc_flows WHERE created_at < $1', [flowsBefore])
    await client.query('DELETE FROM oidc_codes WHERE created_at < $1', [codesBefore])
  },

  pruneDynamicOidcProviders: async (unusedBefore, keepUnlinked) => {
    const client = await getClient()
    const result = await client.query(
      `WITH unlinked AS (
         SELECT p.id, COALESCE(p.last_used_at, p.created_at) AS used_at
         FROM oidc_providers p
         WHERE p.dynamic AND p.enabled AND NOT p.show_on_login
           AND NOT EXISTS (SELECT 1 FROM oidc_links l WHERE l.provider_id = p.id)
       ),
       ranked AS (
         SELECT id, used_at, ROW_NUMBER() OVER (ORDER BY used_at DESC, id) AS position FROM unlinked
       )
       DELETE FROM oidc_providers p
       USING ranked r
       WHERE p.id = r.id
         AND (r.used_at < $1 OR r.position > $2)
         AND NOT EXISTS (SELECT 1 FROM oidc_links l WHERE l.provider_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM oidc_flows f WHERE f.provider_id = p.id)`,
      [unusedBefore, keepUnlinked],
    )
    return result.rowCount ?? 0
  },

  recordOidcLogin: async (id, email, at) => {
    const client = await getClient()
    await client.query(
      'UPDATE oidc_links SET last_login_at = $2, email = COALESCE($3, email) WHERE id = $1',
      [id, at, email],
    )
  },

  saveOidcCode: async (code) => {
    const client = await getClient()
    await client.query(
      `INSERT INTO oidc_codes (${CODE_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        code.code_hash,
        code.kind,
        code.username,
        code.provider_id,
        code.issuer,
        code.subject,
        code.email,
        code.email_verified,
        code.name,
        code.invitation,
        code.verifier_hash,
        code.answered_at,
        code.created_at,
      ],
    )
  },

  saveOidcFlow: async (flow) => {
    const client = await getClient()
    await client.query(
      `INSERT INTO oidc_flows (${FLOW_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        flow.state_hash,
        flow.provider_id,
        flow.nonce,
        flow.code_verifier,
        flow.intent,
        flow.username,
        flow.invitation,
        flow.verifier_hash,
        flow.client,
        flow.created_at,
      ],
    )
  },

  takeOidcCode: async (codeHash) => {
    const client = await getClient()
    const result = await client.query<OidcCodeRecord>(
      `DELETE FROM oidc_codes WHERE code_hash = $1 RETURNING ${CODE_COLUMNS}`,
      [codeHash],
    )
    return result.rows[0] ?? null
  },

  takeOidcFlow: async (stateHash) => {
    const client = await getClient()
    const result = await client.query<OidcFlowRecord>(
      `DELETE FROM oidc_flows WHERE state_hash = $1 RETURNING ${FLOW_COLUMNS}`,
      [stateHash],
    )
    return result.rows[0] ?? null
  },

  updateDynamicOidcRegistration: async (id, registration) => {
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `UPDATE oidc_providers
       SET client_id = $2, client_secret = $3, client_secret_expires_at = $4, token_endpoint_auth_method = $5,
           updated_at = GREATEST(NOW(), updated_at + INTERVAL '1 millisecond')
       WHERE id = $1 AND dynamic
       RETURNING ${PROVIDER_COLUMNS}`,
      [
        id,
        registration.client_id,
        registration.client_secret,
        registration.client_secret_expires_at,
        registration.token_endpoint_auth_method,
      ],
    )
    return result.rows[0] ?? null
  },

  updateOidcProvider: async (id, fields) => {
    const columns = UPDATABLE.filter((column) => fields[column] !== undefined)
    const assignments = [...columns.map((column, i) => `${column} = $${i + 2}`), 'updated_at = NOW()']
    const client = await getClient()
    const result = await client.query<OidcProviderRecord>(
      `UPDATE oidc_providers SET ${assignments.join(', ')} WHERE id = $1 RETURNING ${PROVIDER_COLUMNS}`,
      [id, ...columns.map((column) => fields[column])],
    )
    return result.rows[0] ?? null
  },
})
