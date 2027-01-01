import type { Duplex } from 'node:stream'

import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'
import { Socket } from 'node:net'
import { Client, type QueryResult, type QueryResultRow } from 'pg'
import format from 'pg-format'

import { httpError } from '../http-error.ts'
import { createTableStatements, schemaFingerprint, tableCreationOrder } from '../schema.ts'
import { normalizeStructuredActivity } from '../services/activitypub/quant-wire.ts'
import { createConnectionBudget, userConnectionsMax } from './connection-budget.ts'
import { rekeyStoredItemIcons } from './item-icons-migration.ts'
import { createRolePool, type MakePool, type Queryable, type UserDb, withTransaction } from './pool.ts'
import { repairGarminSleepStages } from './repair-garmin-sleep-stages.ts'
import { repairGarminSleepTimes } from './repair-garmin-sleep-times.ts'
import { preparedPassword, scramSha256Verifier } from './scram.ts'
import { backfillVeryFitSleepNotes } from './veryfit-sleep-backfill.ts'

const dbByUser = new Map<string, Promise<UserDb>>()

export const USER_DB_PREFIX = 'aurboda_'

/** `LIKE` pattern matching every per-user database; `\_` keeps the underscore literal, not a wildcard. */
export const USER_DB_LIKE_PATTERN = `${USER_DB_PREFIX.replaceAll('_', '\\_')}%`

export const userDbName = (user: string) => `${USER_DB_PREFIX}${user}`

/**
 * How long to wait for a Postgres connection before giving up. `pg` defaults
 * to waiting forever, so an unreachable or saturated server would leave a
 * caller hanging until the OS TCP timeout — minutes.
 */
const CONNECT_TIMEOUT_MS = 10_000

/**
 * Per-user pool sizing. pg-pool applies `connectionTimeoutMillis` both to
 * connecting and to waiting for a free slot, hence longer than a bare connect.
 * Idle pools drain to zero, but the scheduled jobs visit every user within one
 * idle timeout, so `userConnections` caps what all the pools hold together.
 */
const USER_POOL_MAX = 5
const POOL_IDLE_TIMEOUT_MS = 30_000
const POOL_CONNECTION_TIMEOUT_MS = 30_000

/** Without it, a query waiting on a host that is gone never ends, and keeps its place in `userConnections`. */
const POOL_KEEPALIVE_DELAY_MS = 60_000

const userConnections = createConnectionBudget(
  userConnectionsMax(process.env.USER_DB_CONNECTIONS_MAX, USER_POOL_MAX),
)

/**
 * Postgres SQLSTATEs that mean "the credentials are wrong", as opposed to
 * "the database could not be reached": 28P01 invalid_password and 28000
 * invalid_authorization_specification. Anything else is a server-side fault
 * and must not be reported to the caller as a bad password.
 */
const INVALID_CREDENTIAL_CODES = new Set(['28000', '28P01'])

/**
 * True when Postgres rejected the credentials themselves. Prefers the
 * SQLSTATE; falls back to the message because some drivers and the OwnTracks
 * path surface only `password authentication failed for user "…"`.
 */
export const isInvalidPasswordError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code
  if (code) return INVALID_CREDENTIAL_CODES.has(code)
  return error.message.includes('authentication failed')
}

/** @internal Exported for testing with testcontainers. */
export const _setDbForUser = (user: string, db: UserDb) => {
  dbByUser.set(user, Promise.resolve(db))
}

/**
 * Includes missing tables/columns and NOT NULL violations (from columns
 * that became nullable but the migration hasn't run yet).
 * @internal Exported for testing.
 */
export const _isSchemaError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as Error & { code?: string }).code
  // 42P01 = undefined_table, 42703 = undefined_column, 23502 = not_null_violation
  return code === '42P01' || code === '42703' || code === '23502'
}

const migrationInProgress: Record<
  string,
  { done: Promise<void>; forced: boolean; promise: Promise<boolean> } | undefined
> = {}

/**
 * Run migration for a user, coalescing concurrent calls.
 *
 * The default migration FORCES a full sweep, ignoring the schema fingerprint:
 * this is the lazy repair path, reached from `query` when a statement hit a
 * schema error. The error proves something is missing, so the recorded
 * fingerprint has to be treated as a lie.
 *
 * Coalescing accounts for that difference. A forced caller joins an in-flight
 * forced run, and an in-flight gated one only when that run turns out to have
 * swept: a gated run that skipped on the fingerprint repaired nothing, so the
 * forced caller waits for it to settle and sweeps itself when it skipped or
 * failed. A `migrate` that resolves to nothing counts as having swept.
 *
 * @internal Exported for testing — pass a custom migrate function in tests.
 */
export const _runMigrationOnce = (
  user: string,
  migrate: (user: string) => Promise<boolean | void> = (u) => migrateSchema(u, { force: true }),
  forced = true,
): Promise<void> => {
  const existing = migrationInProgress[user]
  if (existing && (existing.forced || !forced)) return existing.done

  const run = async () => (await migrate(user)) ?? true
  // Only the chained case defers: with nothing in flight, `migrate` is invoked
  // synchronously, as callers of this function have always been able to assume.
  const swept = existing
    ? existing.promise.then(
        (didSweep) => didSweep || run(),
        () => run(),
      )
    : run()
  const promise: Promise<boolean> = swept.finally(() => {
    // Only clear our own entry: a forced run chained behind this one has
    // already replaced it.
    if (migrationInProgress[user]?.promise === promise) delete migrationInProgress[user]
  })
  const done = promise.then(() => {})
  migrationInProgress[user] = { done, forced, promise }
  return done
}

/**
 * Migrate a user only when this build's schema fingerprint is not already
 * recorded in their database, coalescing concurrent callers. Normally one
 * `SELECT` — the entry point for the deploy-time sweep and for the auth
 * middleware, neither of which has evidence that anything is missing.
 */
export const migrateSchemaIfNeeded = (user: string): Promise<void> =>
  _runMigrationOnce(user, (u) => migrateSchema(u), false)

/**
 * Sweep every user's database, so a deploy's migrations land in the background
 * rather than on whoever makes the first authenticated request.
 *
 * Sequential on purpose: a parallel sweep opens a connection per user at once.
 * One user's broken database is logged and skipped rather than stopping the rest.
 */
export const migrateAllUsers = async (
  adminClient: Client,
): Promise<{ failed: number; migrated: number; skipped: number }> => {
  const users = await listUserNames(adminClient)
  const summary = { failed: 0, migrated: 0, skipped: 0 }

  for (const user of users) {
    try {
      // Classify before migrating, so the deploy log says how many databases
      // this build actually changed. One extra cheap marker read per user, in
      // a background task that visits each user once.
      const alreadyCurrent = await schemaUpToDate(await getDbForUser(user), schemaFingerprint())
      await migrateSchemaIfNeeded(user)
      if (alreadyCurrent) summary.skipped += 1
      else summary.migrated += 1
    } catch (error) {
      summary.failed += 1
      console.error(`⚠️ Schema migration failed for ${user}:`, error)
    }
  }

  return summary
}

export const query = async <T extends QueryResultRow = QueryResultRow>(
  dbOrUser: Queryable | string,
  queryStr: string,
  params?: unknown[],
  /** @internal Override migration function for testing. */
  migrate?: (user: string) => Promise<void>,
) => {
  const db = typeof dbOrUser === 'string' ? await getDbForUser(dbOrUser) : dbOrUser

  try {
    return await db.query<T>(queryStr, params)
  } catch (error) {
    if (typeof dbOrUser === 'string' && _isSchemaError(error)) {
      console.info(`Schema error for user ${dbOrUser}, running migration and retrying: ${error}`)
      await _runMigrationOnce(dbOrUser, migrate)
      return await db.query<T>(queryStr, params)
    }
    throw error
  }
}

/**
 * Authenticate a user by connecting to their database as that Postgres role.
 * Throws when the connection fails; `isInvalidPasswordError` separates a wrong
 * password from an unreachable database.
 *
 * This ALWAYS opens a connection and always closes it again: it is purely a
 * password check. The user's pool connects as the service role and does
 * `SET ROLE`, so a warm pool proves nothing about the password.
 *
 * The password as typed is tried first: a role whose verifier Postgres computed itself, from a
 * password its SASLprep refused (a code point outside Unicode 3.2, an emoji say), was stored raw.
 */
export const loginToUserDb = async (user: string, password: string) => {
  try {
    await connectOnce(user, password)
  } catch (error) {
    const prepared = preparedPassword(password)
    if (prepared === password || !isInvalidPasswordError(error)) throw error
    await connectOnce(user, prepared)
  }
}

export const PASSWORD_NOT_CHECKED_ERROR =
  'Password sign-in does not work on this server right now. Its administrator can find the reason in the server log.'

export const passwordNotAskedMessage = (user: string | undefined): string =>
  `PostgreSQL let "${user}" in without asking for a password, so no password can be checked and password ` +
  'sign-in is refused. Require scram-sha-256 in pg_hba.conf for the address Aurboda connects from: see ' +
  '"PostgreSQL must check passwords" in docs/docker.md.'

/**
 * `pg` throws inside the stream's `data` handler on a server message it does not know, such as a request
 * for Kerberos (`gss`). Nothing can catch it there, so it would stop the process.
 */
const failOnUnreadableMessage = (stream: Duplex): void => {
  const emit = stream.emit.bind(stream)
  stream.emit = (event: string | symbol, ...args: unknown[]): boolean => {
    if (event !== 'data') return emit(event, ...args)
    try {
      return emit(event, ...args)
    } catch (error) {
      stream.destroy(error as Error)
      return true
    }
  }
}

/**
 * Connects as `user` and leaves again. `onPrompt` gives the password; `pg` calls it only when the server
 * asks for one, which it never does under `trust`, `peer` and `cert`.
 */
const connectAndLeave = async (
  user: string | undefined,
  database: string,
  onPrompt: (stream: Socket) => string,
): Promise<void> => {
  const stream = new Socket()
  const client = new Client({
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    database,
    password: () => onPrompt(stream),
    stream: () => stream,
    user,
  })
  failOnUnreadableMessage(stream)
  client.connection.once('sslconnect', () => failOnUnreadableMessage(client.connection.stream))
  // The server may end the connection between letting it in and `end()`; unheard, that is thrown.
  client.on('error', () => {})
  const deadline = setTimeout(() => stream.destroy(), 2 * CONNECT_TIMEOUT_MS)

  try {
    await client.connect()
  } finally {
    await client.end().catch(() => {})
    clearTimeout(deadline)
  }
}

const connectOnce = async (user: string, password: string) => {
  let asked = false
  await connectAndLeave(user, userDbName(user), () => {
    asked = true
    return password
  })
  if (!asked) {
    throw Object.assign(httpError(503, PASSWORD_NOT_CHECKED_ERROR), { cause: passwordNotAskedMessage(user) })
  }
}

/**
 * Whether Postgres asks for a password before it lets `user` in. Drops the connection at the prompt,
 * since a wrong password would be logged there as a failed sign-in.
 */
export const asksForPassword = async (user: string | undefined, database: string): Promise<boolean> => {
  let asked = false
  try {
    await connectAndLeave(user, database, (stream) => {
      asked = true
      stream.destroy()
      return ''
    })
  } catch (error) {
    if (!asked) throw error
  }
  return asked
}

/** Creates the login role with a SCRAM verifier, so the clear password is never in the statement. */
export const createUserRole = async (adminClient: Queryable, user: string, password: string) => {
  await query(adminClient, format('CREATE USER %I WITH PASSWORD %L', user, scramSha256Verifier(password)))
}

export const makeNewUserDb = async (adminClient: Client, user: string, password: string) => {
  const database = userDbName(user)
  console.info(`New user ${user}`)
  await createUserRole(adminClient, user, password)
  await query(adminClient, format('GRANT %I TO %I', user, process.env.PGUSER))
  await query(adminClient, format('CREATE DATABASE %I OWNER %I', database, user))

  // Connect to the new database to create PostGIS extension (requires superuser privileges)
  // We need a separate connection because CREATE EXTENSION operates on the current database
  const newDbClient = new Client({ database })
  await newDbClient.connect()
  await query(newDbClient, 'CREATE EXTENSION IF NOT EXISTS postgis')
  // Search extensions used for fuzzy/accent-insensitive food-item lookup.
  // Belt-and-braces: also created idempotently from food_items_search_setup
  // (trusted in PG13+, db owner can install). Doing it here too keeps new
  // users working even if the trusted-extension policy changes.
  await query(newDbClient, 'CREATE EXTENSION IF NOT EXISTS pg_trgm')
  await query(newDbClient, 'CREATE EXTENSION IF NOT EXISTS unaccent')
  await newDbClient.end()

  await initializeSchema(user)
}

/**
 * Sets a user's password: the Postgres role's, which `loginToUserDb` checks. The caller validates
 * the username (`isValidUsername`) and refuses an empty password.
 */
export const setUserPassword = async (adminClient: Client, user: string, password: string) => {
  if (!password) throw new Error('A password must not be empty')
  await query(adminClient, format('ALTER USER %I WITH PASSWORD %L', user, scramSha256Verifier(password)))
}

/**
 * Drop a user's database and role: signup rollback and account deletion.
 * Every step runs even when an earlier one fails, so a failed DROP DATABASE
 * still drops what it can; the first DROP failure is rethrown at the end.
 */
export const dropUserDb = async (adminClient: Client, user: string) => {
  const database = userDbName(user)
  // Close the per-user pool so DROP DATABASE isn't blocked by an open conn.
  const existing = dbByUser.get(user)
  if (existing) {
    dbByUser.delete(user)
    try {
      await (await existing).end()
    } catch {}
  }
  await query(
    adminClient,
    format(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %L AND pid <> pg_backend_pid()`,
      database,
    ),
  ).catch(() => {})
  const failures: unknown[] = []
  await query(adminClient, format('DROP DATABASE IF EXISTS %I', database)).catch((e) => failures.push(e))
  await query(adminClient, format('DROP USER IF EXISTS %I', user)).catch((e) => failures.push(e))
  if (failures.length > 0) throw failures[0]
}

/**
 * Every user with a per-user database (`aurboda_<user>`), for background sweeps
 * that must visit all users without anyone being logged in. Needs a client on
 * the cluster (any database) — `pg_database` is cluster-wide.
 */
export const listUserNames = async (client: Client): Promise<string[]> => {
  const result = await query<{ datname: string }>(
    client,
    `SELECT datname FROM pg_database WHERE datname LIKE $1 ORDER BY datname`,
    [USER_DB_LIKE_PATTERN],
  )
  return result.rows.map((row) => row.datname.slice(USER_DB_PREFIX.length))
}

/** Whether `user` is among {@link listUserNames}, by one lookup of its database instead of listing them all. */
export const userExists = async (client: Client, user: string): Promise<boolean> => {
  const result = await query(client, `SELECT 1 FROM pg_database WHERE datname = $1`, [userDbName(user)])
  return result.rows.length > 0
}

/**
 * The user's pool, created once and shared by every caller. It connects as the
 * service role (PG* env) and applies `SET ROLE <user>` on each physical
 * connection. The cached value is a promise so concurrent first callers can
 * never each build a pool. A name without a database is forgotten on its first
 * failed connect, since public routes look up whatever username they are given.
 */
export const getDbForUser = (
  user: string,
  /** @internal Override the pool factory for testing. */
  makePool?: MakePool,
): Promise<UserDb> =>
  dbByUser.getOrInsertComputed(user, () => {
    const db: Promise<UserDb> = Promise.resolve(
      createRolePool(
        {
          connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
          database: userDbName(user),
          idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
          keepAlive: true,
          keepAliveInitialDelayMillis: POOL_KEEPALIVE_DELAY_MS,
          max: USER_POOL_MAX,
        },
        user,
        makePool ?? userConnections.makePool,
        () => {
          if (dbByUser.get(user) === db) dbByUser.delete(user)
        },
      ),
    )
    return db
  })

/** Ends every cached user pool. A later `getDbForUser` builds a fresh one. */
export const closeAllUserPools = async (): Promise<void> => {
  const pools = [...dbByUser.values()]
  dbByUser.clear()
  await Promise.all(pools.map(async (db) => (await db).end()))
}

/**
 * A dedicated, unpooled connection to the user's database, for session state
 * a pooled connection must not carry (`LISTEN`). The caller connects and ends it.
 */
export const createUserListenClient = (user: string): Client =>
  new Client({ connectionTimeoutMillis: CONNECT_TIMEOUT_MS, database: userDbName(user) })

/**
 * Run `fn` in a transaction on one of the user's connections. Every statement
 * of the transaction must be issued through `tx`, never through `user`.
 */
export const withUserTransaction = async <T>(user: string, fn: (tx: Queryable) => Promise<T>): Promise<T> =>
  withTransaction(await getDbForUser(user), fn)

/**
 * Run one statement that Postgres cancels after `limitMs` (`isStatementTimeout`). The limit is set
 * per statement, not on the pool: the same pool runs `migrateSchema`, whose steps take minutes on a
 * database with years of data.
 */
export const queryWithTimeLimit = <T extends QueryResultRow = QueryResultRow>(
  user: string,
  sql: string,
  params: unknown[],
  limitMs: number,
): Promise<QueryResult<T>> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `SET LOCAL statement_timeout = ${Math.trunc(limitMs)}`)
    return query<T>(tx, sql, params)
  })

/**
 * PostGIS extension is created in makeNewUserDb before this is called.
 *
 * On an empty database the creates alone produce this build's schema, so the
 * fingerprint is recorded and the first `migrateSchema` skips its sweep. On a
 * database that already held tables (the legacy importer in `migrate.ts`), the
 * `IF NOT EXISTS` creates leave those tables as they were, so the sweep must
 * still run and nothing is recorded.
 */
export const initializeSchema = async (user: string) => {
  const db = await getDbForUser(user)
  const existing = await query(
    db,
    `SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'spatial_ref_sys'
      LIMIT 1`,
  )

  for (const key of tableCreationOrder) {
    await query(db, createTableStatements[key])
  }

  if (existing.rowCount === 0) await recordSchemaFingerprint(db, schemaFingerprint())
}

/**
 * Backfill tag_key for Oura tags that were already mapped via tag_mappings in user settings.
 * Reverses the mapping (display name -> programmatic key) to populate tag_key.
 */
const backfillTagKeysFromMappings = async (db: Queryable, existingTableNames: Set<string>) => {
  if (!existingTableNames.has('user_settings')) return

  const settingsResult = await query(db, `SELECT settings FROM user_settings LIMIT 1`)
  if (settingsResult.rows.length === 0) return

  const settings = settingsResult.rows[0].settings as Record<string, unknown>
  const tagMappings = (settings.tag_mappings ?? settings.tagMappings) as Record<string, string> | undefined
  if (!tagMappings) return

  for (const [tagKey, displayName] of Object.entries(tagMappings)) {
    // Match tags stored with the mapped display name
    await query(
      db,
      `UPDATE tags SET tag_key = $1, tag = $2
       WHERE tag_key IS NULL AND source = 'oura' AND tag = $3`,
      [tagKey, displayName, displayName],
    )
    // Also catch tags still stored with the raw programmatic key as tag name
    await query(
      db,
      `UPDATE tags SET tag_key = $1, tag = $2
       WHERE tag_key IS NULL AND source = 'oura' AND tag = $3`,
      [tagKey, displayName, tagKey],
    )
  }
}

const backfillCreateOrLinkDefinition = async (
  db: Queryable,
  createdByLowerName: Map<string, string>,
  name: string,
  icon: string | null,
  aliases: string[],
  linkQuery: string,
  linkParams: (defId: string) => unknown[],
) => {
  const lowerName = name.toLowerCase()
  if (createdByLowerName.has(lowerName)) {
    const existingId = createdByLowerName.get(lowerName)!
    for (const alias of aliases) {
      if (alias !== lowerName) {
        await query(
          db,
          `UPDATE tag_definitions SET aliases = array_append(aliases, $1) WHERE id = $2 AND NOT ($1 = ANY(aliases))`,
          [alias, existingId],
        )
      }
    }
    await query(db, linkQuery, linkParams(existingId))
    return
  }

  const allAliases = [lowerName, ...aliases.filter((a) => a !== lowerName)]
  const result = await query(
    db,
    `INSERT INTO tag_definitions (name, icon, aliases) VALUES ($1, $2, $3) RETURNING id`,
    [name, icon, allAliases],
  )
  const defId = result.rows[0].id as string
  createdByLowerName.set(lowerName, defId)
  await query(db, linkQuery, linkParams(defId))
}

const readTagSettingsForBackfill = async (
  db: Queryable,
  existingTableNames: Set<string>,
): Promise<{ tagMappings: Record<string, string>; itemIcons: Record<string, string> }> => {
  if (!existingTableNames.has('user_settings')) return { itemIcons: {}, tagMappings: {} }
  const settingsResult = await query(db, `SELECT settings FROM user_settings LIMIT 1`)
  if (settingsResult.rows.length === 0) return { itemIcons: {}, tagMappings: {} }
  const settings = settingsResult.rows[0].settings as Record<string, unknown>
  return {
    itemIcons: ((settings.item_icons ?? settings.tag_icons) as Record<string, string>) ?? {},
    tagMappings: ((settings.tag_mappings ?? settings.tagMappings) as Record<string, string>) ?? {},
  }
}

const backfillFromMappings = async (
  db: Queryable,
  createdByLowerName: Map<string, string>,
  tagMappings: Record<string, string>,
  itemIcons: Record<string, string>,
) => {
  for (const [tagKey, displayName] of Object.entries(tagMappings)) {
    const icon = itemIcons[displayName] ?? itemIcons[tagKey] ?? null
    const aliases = tagKey.toLowerCase() !== displayName.toLowerCase() ? [tagKey.toLowerCase()] : []
    await backfillCreateOrLinkDefinition(
      db,
      createdByLowerName,
      displayName,
      icon,
      aliases,
      `UPDATE tags SET tag_definition_id = $1 WHERE (tag_key = $2 OR (tag_definition_id IS NULL AND tag = $3 AND source IN ('aurboda', 'manual', 'oura')))`,
      (defId) => [defId, tagKey, displayName],
    )
  }
}

const backfillFromOuraTags = async (
  db: Queryable,
  createdByLowerName: Map<string, string>,
  itemIcons: Record<string, string>,
) => {
  const rows = await query(
    db,
    `SELECT tag_key, tag FROM tags
     WHERE tag_key IS NOT NULL AND tag_definition_id IS NULL AND deleted_at IS NULL AND source = 'oura'
     GROUP BY tag_key, tag ORDER BY MAX(start_time) DESC`,
  )
  for (const row of rows.rows) {
    const tagName = row.tag as string
    const tagKey = row.tag_key as string
    const icon = itemIcons[tagName] ?? null
    const aliases = tagKey.toLowerCase() !== tagName.toLowerCase() ? [tagKey.toLowerCase()] : []
    await backfillCreateOrLinkDefinition(
      db,
      createdByLowerName,
      tagName,
      icon,
      aliases,
      `UPDATE tags SET tag_definition_id = $1 WHERE tag_key = $2 AND tag_definition_id IS NULL`,
      (defId) => [defId, tagKey],
    )
  }
}

const backfillFromManualTags = async (
  db: Queryable,
  createdByLowerName: Map<string, string>,
  itemIcons: Record<string, string>,
) => {
  const rows = await query(
    db,
    `SELECT tag FROM tags
     WHERE tag_definition_id IS NULL AND deleted_at IS NULL AND source IN ('aurboda', 'manual') AND tag_key IS NULL
     GROUP BY tag ORDER BY MAX(start_time) DESC`,
  )
  for (const row of rows.rows) {
    const tagName = row.tag as string
    const icon = itemIcons[tagName] ?? null
    await backfillCreateOrLinkDefinition(
      db,
      createdByLowerName,
      tagName,
      icon,
      [],
      `UPDATE tags SET tag_definition_id = $1 WHERE tag_definition_id IS NULL AND lower(tag) = $2 AND source IN ('aurboda', 'manual')`,
      (defId) => [defId, tagName.toLowerCase()],
    )
  }
}

const backfillTagDefinitions = async (db: Queryable, existingTableNames: Set<string>) => {
  if (!existingTableNames.has('tag_definitions') && !existingTableNames.has('tags')) return

  const countResult = await query(db, `SELECT count(*) FROM tag_definitions`)
  if (parseInt(countResult.rows[0].count, 10) > 0) return

  const { tagMappings, itemIcons } = await readTagSettingsForBackfill(db, existingTableNames)
  const createdByLowerName = new Map<string, string>()

  await backfillFromMappings(db, createdByLowerName, tagMappings, itemIcons)
  await backfillFromOuraTags(db, createdByLowerName, itemIcons)
  await backfillFromManualTags(db, createdByLowerName, itemIcons)
}

const migrateTagDefinitionFk = async (db: Queryable) => {
  await query(db, `ALTER TABLE tags ADD COLUMN IF NOT EXISTS tag_definition_id UUID`)
  await query(
    db,
    `DO $$ BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM information_schema.table_constraints
         WHERE constraint_name = 'tags_tag_definition_id_fkey' AND table_name = 'tags'
       ) THEN
         ALTER TABLE tags ADD CONSTRAINT tags_tag_definition_id_fkey
           FOREIGN KEY (tag_definition_id) REFERENCES tag_definitions(id);
       END IF;
     END $$`,
  )
}

/**
 * Migrate the legacy `user_settings.sensitivity_areas: string[]` and
 * `user_settings.food_sensitivity_map: { name: string[] }` into the new
 * `sensitivity_flags` + `food_item_sensitivities` tables.
 *
 * Idempotent: skips when sensitivity_flags already has rows.
 *
 * Best-effort: food name → food_item_id resolution is exact (case-insensitive)
 * against the per-user food_items table only. Central-library entries can't
 * be resolved here (different DB); the user re-applies those flags via the
 * new MCP tool. The legacy settings keys stay in the JSONB blob for now —
 * dropping them is a follow-up once we're confident migration ran cleanly.
 */
const readLegacySensitivitySettings = async (
  db: Queryable,
): Promise<{ areas: string[]; map: Record<string, string[]> } | null> => {
  const settingsResult = await query(
    db,
    `SELECT settings FROM user_settings ORDER BY updated_at DESC NULLS LAST LIMIT 1`,
  ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }))
  if (settingsResult.rows.length === 0) return null
  const settings = settingsResult.rows[0]?.settings as Record<string, unknown> | undefined
  if (!settings) return null
  const areas = Array.isArray(settings.sensitivity_areas) ? (settings.sensitivity_areas as string[]) : []
  const map =
    typeof settings.food_sensitivity_map === 'object' && settings.food_sensitivity_map !== null
      ? (settings.food_sensitivity_map as Record<string, string[]>)
      : {}
  return { areas, map }
}

const ensureFlagsInTable = async (db: Queryable, names: Iterable<string>): Promise<Map<string, string>> => {
  const flagIdByName = new Map<string, string>()
  let sortOrder = 0
  for (const name of names) {
    // INSERT … ON CONFLICT DO NOTHING returns no row when the conflict path
    // is taken, so look up the existing id with a fallback SELECT. A
    // "DO UPDATE SET name = EXCLUDED.name" trick avoids the SELECT but is a
    // no-op write that silently swallows `sort_order` on re-runs after a
    // partial failure.
    const inserted = await query(
      db,
      `INSERT INTO sensitivity_flags (name, sort_order) VALUES ($1, $2)
       ON CONFLICT (name) DO NOTHING
       RETURNING id`,
      [name, sortOrder++],
    )
    let id = inserted.rows[0]?.id as string | undefined
    if (!id) {
      const existing = await query(db, `SELECT id FROM sensitivity_flags WHERE name = $1`, [name])
      id = existing.rows[0]?.id as string | undefined
    }
    if (id) flagIdByName.set(name, id)
  }
  return flagIdByName
}

const backfillFoodItemSensitivities = async (
  db: Queryable,
  map: Record<string, string[]>,
  flagIdByName: Map<string, string>,
): Promise<void> => {
  for (const [foodName, flagNames] of Object.entries(map)) {
    if (!Array.isArray(flagNames) || flagNames.length === 0) continue
    const foodLookup = await query(db, `SELECT id FROM food_items WHERE name_lower = $1 LIMIT 1`, [
      foodName.toLowerCase(),
    ])
    if (foodLookup.rows.length === 0) continue // likely a central-library item — user re-flags via MCP
    const foodId = foodLookup.rows[0].id as string
    for (const flagName of flagNames) {
      const flagId = flagIdByName.get(flagName)
      if (!flagId) continue
      await query(
        db,
        `INSERT INTO food_item_sensitivities (food_item_id, sensitivity_flag_id)
         VALUES ($1, $2)
         ON CONFLICT (food_item_id, sensitivity_flag_id) DO NOTHING`,
        [foodId, flagId],
      )
    }
  }
}

/** @internal Exported for testing — see db/sensitivities-migration.test.ts. */
export const _backfillSensitivityFlags = async (db: Queryable) => backfillSensitivityFlags(db)

const backfillSensitivityFlags = async (db: Queryable) => {
  // Skip if there's already data — don't clobber the user's later edits.
  const existing = await query(db, 'SELECT COUNT(*)::int AS c FROM sensitivity_flags')
  if (existing.rows[0]?.c > 0) return

  const legacy = await readLegacySensitivitySettings(db)
  if (!legacy) return

  // Union of all flag names referenced anywhere in legacy data — even ones
  // only mentioned in the food map but never in the area list.
  const allNames = new Set<string>(legacy.areas)
  for (const flags of Object.values(legacy.map)) for (const flag of flags) allNames.add(flag)
  if (allNames.size === 0) return

  const flagIdByName = await ensureFlagsInTable(db, allNames)
  await backfillFoodItemSensitivities(db, legacy.map, flagIdByName)
}

/** "Coffee" → "coffee", "Hot Bath" → "hot_bath", "[Work] Meeting" → "work_meeting" */
const toSnakeCase = (s: string): string =>
  s
    .replaceAll(/[[\]()]/g, '')
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')
    .replaceAll(/_+/g, '_') || 'unknown'

/**
 * Close to `toSnakeCase`, not equal: brackets separate words rather than vanish, and a name with
 * nothing to keep becomes '' rather than 'unknown'.
 */
const sqlSnakeCase = (expr: string) =>
  `lower(regexp_replace(regexp_replace(trim(both '_' from regexp_replace(lower(${expr}), '[^a-z0-9]+', '_', 'g')), '_+', '_', 'g'), '^_|_$', '', 'g'))`

/** Every legacy tag with the activity type it migrates to: its definition's name, else its own text. */
const LEGACY_TAG_TYPES = `
  SELECT t.*,
         COALESCE(td.name, t.tag) AS type_display_name,
         COALESCE(${sqlSnakeCase('td.name')}, ${sqlSnakeCase('t.tag')}) AS activity_type
    FROM tags t
    LEFT JOIN tag_definitions td ON td.id = t.tag_definition_id`

/** Migrate tags into activities and tag_definitions into activity_type_definitions. */
const migrateTagsToActivities = async (db: Queryable, existingTableNames: Set<string>) => {
  if (!existingTableNames.has('tags')) return

  const tagCount = await query(db, `SELECT count(*) FROM tags WHERE deleted_at IS NULL`)
  if (parseInt(tagCount.rows[0].count, 10) === 0) return

  const migratedCheck = await query(db, `SELECT 1 FROM activities WHERE external_id IS NOT NULL LIMIT 1`)
  if (migratedCheck.rows.length > 0) return

  console.info('  🔄 Migrating tags into activities...')

  if (existingTableNames.has('tag_definitions') && existingTableNames.has('activity_type_definitions')) {
    const defs = await query(db, `SELECT id, name, icon, aliases, show_on_timeline FROM tag_definitions`)
    for (const def of defs.rows) {
      const name = toSnakeCase(def.name as string)
      const displayName = def.name as string
      const icon = def.icon as string | null
      const aliases = (def.aliases as string[]) ?? []
      const showOnTimeline = (def.show_on_timeline as boolean) ?? true

      await query(
        db,
        `INSERT INTO activity_type_definitions (name, display_name, display_category, icon, aliases, show_on_timeline)
         VALUES ($1, $2, 'other', $3, $4, $5)
         ON CONFLICT (name) DO UPDATE SET
           icon = COALESCE(EXCLUDED.icon, activity_type_definitions.icon),
           aliases = COALESCE((
             SELECT array_agg(DISTINCT elem)
             FROM unnest(activity_type_definitions.aliases || EXCLUDED.aliases) AS elem
           ), '{}'),
           show_on_timeline = EXCLUDED.show_on_timeline,
           updated_at = NOW()`,
        [name, displayName, icon, aliases, showOnTimeline],
      )
    }
  }

  await query(
    db,
    `UPDATE activities
     SET activity_type = data->>'exerciseTypeName'
     WHERE activity_type = 'exercise'
       AND EXISTS (SELECT 1 FROM activity_type_definitions WHERE name = data->>'exerciseTypeName')`,
  )

  // A type the tags carry but no definition names yet would fail the activities FK (#1489),
  // and a name that snake-cases to nothing has no type to land in.
  await query(
    db,
    `WITH typed AS (${LEGACY_TAG_TYPES})
     INSERT INTO activity_type_definitions (name, display_name, display_category)
     SELECT activity_type, min(type_display_name), 'other'
       FROM typed
      WHERE activity_type <> ''
      GROUP BY activity_type
     ON CONFLICT (name) DO NOTHING`,
  )

  await query(
    db,
    `WITH typed AS (${LEGACY_TAG_TYPES})
     INSERT INTO activities (id, source, external_id, activity_type, start_time, end_time, title, data, deleted_at)
     SELECT
       t.id,
       t.source,
       t.external_id,
       t.activity_type,
       t.start_time,
       t.end_time,
       CASE
         WHEN t.tag_definition_id IS NOT NULL THEN NULL
         WHEN t.tag ~ '\\[.*\\]' THEN regexp_replace(t.tag, '^\\[.*?\\]\\s*', '')
         ELSE NULL
       END,
       CASE
         WHEN t.tag_key IS NOT NULL THEN jsonb_build_object('tag_key', t.tag_key)
         ELSE NULL
       END,
       t.deleted_at
     FROM typed t
     WHERE t.activity_type <> ''
     ON CONFLICT DO NOTHING`,
  )

  if (existingTableNames.has('notes')) {
    await query(db, `UPDATE notes SET entity_type = 'activity' WHERE entity_type = 'tag'`)
  }

  console.info('  ✅ Tags migrated into activities')
}

/**
 * The ledger of applied migrations. Idempotent, and needed before anything
 * reads it — `schemaUpToDate` runs on databases that predate the table.
 */
export const ensureSchemaMigrationsTable = async (db: Queryable) => {
  await query(
    db,
    `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  )
}

export const schemaUpToDate = async (db: Queryable, fingerprint: string): Promise<boolean> => {
  await ensureSchemaMigrationsTable(db)
  const result = await query(db, `SELECT 1 FROM schema_migrations WHERE name = $1`, [`schema@${fingerprint}`])
  return result.rowCount !== 0
}

/** Append-only: the rows left behind read as the database's migration history. */
export const recordSchemaFingerprint = async (db: Queryable, fingerprint: string) => {
  await ensureSchemaMigrationsTable(db)
  await query(db, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [
    `schema@${fingerprint}`,
  ])
}

/**
 * Returns immediately when the database already records this build's schema
 * fingerprint, because the sweep below is ~130 statements including full-table
 * rewrites of `activities`, `tags`, `food_items` and `user_settings` — minutes
 * on a database with years of data (#1125). Pass `{ force: true }` to sweep
 * regardless: a caller that has already seen a schema error knows the
 * fingerprint is wrong.
 */
// eslint-disable-next-line complexity -- migration functions inherently have many conditional branches
export const migrateSchema = async (user: string, opts?: { force?: boolean }): Promise<boolean> => {
  const db = await getDbForUser(user)
  const database = userDbName(user)
  const fingerprint = schemaFingerprint()

  if (!opts?.force && (await schemaUpToDate(db, fingerprint))) {
    console.info(`Schema for ${user} already at ${fingerprint}, skipping migration`)
    return false
  }

  const existingTables = await query(
    db,
    `SELECT table_name FROM information_schema.tables WHERE table_catalog = $1 AND table_schema = 'public'`,
    [database],
  )
  const existingTableNames = new Set(existingTables.rows.map((r) => r.table_name))

  // Column migrations BEFORE index creation (indexes may reference new columns)

  // Migrate lastfm_tag_rules → deduction rules with scrobble conditions, then drop table
  if (existingTableNames.has('lastfm_tag_rules')) {
    // Ensure columns exist before reading
    await query(db, `ALTER TABLE lastfm_tag_rules ADD COLUMN IF NOT EXISTS merge_gap_seconds INTEGER`)
    await query(db, `ALTER TABLE lastfm_tag_rules ADD COLUMN IF NOT EXISTS artist_names JSONB`)

    // Clean up old lastfm-auto activities first (before table drop)
    await query(db, `DELETE FROM activities WHERE source = 'lastfm-auto'`)

    const rules = await query(db, `SELECT * FROM lastfm_tag_rules`)
    for (const rule of rules.rows) {
      const matchType = rule.match_type as string
      const artistNamesCol = rule.artist_names as string[] | null
      const hasArtistNames = artistNamesCol && artistNamesCol.length > 0

      // Only include fields that the original match_type actually used
      const artistNames =
        matchType === 'artist' || matchType === 'track_artist'
          ? hasArtistNames
            ? artistNamesCol
            : rule.artist_name
              ? [rule.artist_name]
              : undefined
          : undefined

      const trackName =
        matchType === 'track' || matchType === 'track_artist' ? (rule.track_name as string) : undefined

      // Normalize tag_name to snake_case activity type (same as resolveOrCreateActivityType)
      const tagName = rule.tag_name as string
      const activityType =
        tagName
          .replaceAll(/[[\]()]/g, '')
          .trim()
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, '_')
          .replaceAll(/^_|_$/g, '')
          .replaceAll(/_+/g, '_') || 'unknown'

      await query(
        db,
        `INSERT INTO activity_type_definitions (name, display_name, display_category)
         VALUES ($1, $2, 'other')
         ON CONFLICT (name) DO NOTHING`,
        [activityType, tagName],
      )

      const condition: Record<string, unknown> = {
        duration_seconds: 210,
        kind: 'scrobble',
        match_mode: rule.match_mode ?? 'exact',
      }
      if (artistNames) condition.artist = artistNames
      if (trackName) condition.track = trackName

      await query(
        db,
        `INSERT INTO deduction_rules (name, enabled, priority, mode, conditions, output_activity_type, merge_gap_seconds)
         VALUES ($1, true, 0, 'create', $2::jsonb, $3, $4)`,
        [rule.rule_name, JSON.stringify([condition]), activityType, rule.merge_gap_seconds ?? null],
      )
    }

    await query(db, `DROP TABLE lastfm_tag_rules`)
  }

  if (existingTableNames.has('tags')) {
    await query(db, `ALTER TABLE tags ADD COLUMN IF NOT EXISTS tag_key VARCHAR(255)`)
    await query(db, `ALTER TABLE tags ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
    await query(db, `ALTER TABLE tags ADD COLUMN IF NOT EXISTS tag_definition_id UUID`)
  }
  if (existingTableNames.has('feed_posts')) {
    // Capability token for followers-only image URLs (#893). Existing rows get a
    // token via the DEFAULT applied on ADD COLUMN.
    await query(
      db,
      `ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS image_token TEXT NOT NULL DEFAULT gen_random_uuid()::text`,
    )
  }
  if (existingTableNames.has('activities')) {
    await query(db, `ALTER TABLE activities ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
    await query(db, `ALTER TABLE activities ADD COLUMN IF NOT EXISTS external_id VARCHAR(255)`)
    await query(
      db,
      `ALTER TABLE activities ADD COLUMN IF NOT EXISTS superseded_by UUID REFERENCES activities(id) ON DELETE SET NULL`,
    )
    // Multi-target overrides (#735): the canonical schema for "this aurboda
    // row overrides these synced rows" is the `activity_override_targets`
    // join table below. The legacy single-FK `overrides_id` column from
    // #732 is detected, backfilled, and dropped further down — see the
    // `hasOverridesIdColumn` block. Fresh DBs never see the legacy column.
    await query(
      db,
      `CREATE TABLE IF NOT EXISTS activity_override_targets (
         override_id UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
         target_id   UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
         PRIMARY KEY (override_id, target_id)
       )`,
    )
    await query(
      db,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_aot_unique_target ON activity_override_targets (target_id)`,
    )
    await query(db, `CREATE INDEX IF NOT EXISTS idx_aot_override ON activity_override_targets (override_id)`)
    // Old cascade semantics: deleting a target row cascade-deleted the
    // override (because `overrides_id` was a FK ON DELETE CASCADE). With
    // the join table, deleting one target only removes the join row.
    // Restore the spirit of the old behaviour with a trigger: when an
    // override loses its LAST target, delete the override row too.
    // Multi-target overrides survive the loss of any single target.
    await query(
      db,
      `CREATE OR REPLACE FUNCTION delete_orphan_override() RETURNS TRIGGER AS $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM activity_override_targets WHERE override_id = OLD.override_id
         ) THEN
           DELETE FROM activities WHERE id = OLD.override_id;
         END IF;
         RETURN OLD;
       END;
       $$ LANGUAGE plpgsql`,
    )
    await query(
      db,
      `DO $$ BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM information_schema.triggers
            WHERE event_object_table = 'activity_override_targets'
              AND trigger_name = 'aot_delete_orphan_override'
         ) THEN
           CREATE TRIGGER aot_delete_orphan_override
             AFTER DELETE ON activity_override_targets
             FOR EACH ROW EXECUTE FUNCTION delete_orphan_override();
         END IF;
       END $$`,
    )
    // Detect the legacy `overrides_id` column (#732). Both the legacy
    // `_user_edited`-to-override backfill below and the join-table migration
    // further down need to know whether we're upgrading from a pre-#735 DB.
    // Fresh DBs and post-#735 DBs skip both blocks.
    const hasOverridesIdColumn = await query<{ exists: boolean }>(
      db,
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_name = 'activities' AND column_name = 'overrides_id'
       ) AS exists`,
    )
    // One-shot backfill: convert legacy `data._user_edited` flag (winning via
    // merge boost but unprotected from same-source re-sync) into a real
    // aurboda override row. Gated by a marker row in schema_migrations so we
    // don't scan activities twice on every connection. Also gated on the
    // legacy column's presence — the INSERT SQL references `overrides_id`
    // so it can't be parsed on post-#735 DBs.
    await ensureSchemaMigrationsTable(db)
    const migrationApplied = await query(
      db,
      `SELECT 1 FROM schema_migrations WHERE name = 'backfill_user_edited_to_overrides'`,
    )
    if (migrationApplied.rows.length === 0 && hasOverridesIdColumn.rows[0]?.exists) {
      await query(
        db,
        `INSERT INTO activities (source, activity_type, start_time, end_time, title, notes, data, overrides_id)
         SELECT 'aurboda', activity_type, start_time, end_time, title, notes,
                (data - '_user_edited'), id
           FROM activities src
          WHERE src.deleted_at IS NULL
            AND src.source <> 'aurboda'
            AND src.overrides_id IS NULL
            AND (src.data ->> '_user_edited') = 'true'
            AND NOT EXISTS (
              SELECT 1 FROM activities ov
               WHERE ov.overrides_id = src.id AND ov.deleted_at IS NULL
            )`,
      )
      await query(
        db,
        `UPDATE activities SET data = data - '_user_edited'
          WHERE data ? '_user_edited' AND source <> 'aurboda'`,
      )
      await query(
        db,
        `INSERT INTO schema_migrations (name) VALUES ('backfill_user_edited_to_overrides') ON CONFLICT DO NOTHING`,
      )
    }
    await query(db, `ALTER TABLE activities ALTER COLUMN activity_type TYPE VARCHAR(100)`)
    await query(db, `ALTER TABLE activities DROP CONSTRAINT IF EXISTS unique_activity`)
    // Drop old non-unique idx_activities_type_time so we can recreate as UNIQUE with WHERE clause
    await query(db, `DROP INDEX IF EXISTS idx_activities_type_time`)
    await query(
      db,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_ext_id ON activities (source, external_id) WHERE external_id IS NOT NULL`,
    )
    await query(
      db,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_type_time ON activities (source, activity_type, start_time) WHERE external_id IS NULL`,
    )
    await query(
      db,
      `CREATE INDEX IF NOT EXISTS idx_activities_not_superseded ON activities (activity_type, start_time DESC) WHERE deleted_at IS NULL AND superseded_by IS NULL`,
    )
    // Backfill activity_override_targets from the legacy `overrides_id`
    // column (if still present) and then drop the column. ON CONFLICT
    // DO NOTHING makes the backfill idempotent for a partially-migrated
    // state; the column-existence guard (hoisted above) makes the DROP
    // safe to re-run.
    if (hasOverridesIdColumn.rows[0]?.exists) {
      await query(
        db,
        `INSERT INTO activity_override_targets (override_id, target_id)
         SELECT id, overrides_id FROM activities
          WHERE overrides_id IS NOT NULL
            AND deleted_at IS NULL
         ON CONFLICT DO NOTHING`,
      )
      await query(db, `DROP INDEX IF EXISTS idx_activities_one_override_per_target`)
      await query(db, `ALTER TABLE activities DROP CONSTRAINT IF EXISTS overrides_id_aurboda_only`)
      await query(db, `ALTER TABLE activities DROP COLUMN IF EXISTS overrides_id`)
    }
    // The aurboda-only invariant for overrides (previously enforced via the
    // dropped `overrides_id_aurboda_only` CHECK on activities.overrides_id)
    // is now enforced in the application layer at insertOverride. Postgres
    // can't express "EXISTS subquery" in a CHECK, and the equivalent BEFORE
    // INSERT trigger is heavier than the current call site needs.
  }
  if (existingTableNames.has('activity_type_definitions')) {
    await query(
      db,
      `ALTER TABLE activity_type_definitions ADD COLUMN IF NOT EXISTS aliases TEXT[] NOT NULL DEFAULT '{}'`,
    )
    await query(
      db,
      `ALTER TABLE activity_type_definitions ADD COLUMN IF NOT EXISTS health_connect_record_type VARCHAR(100)`,
    )
    await query(
      db,
      `ALTER TABLE activity_type_definitions ADD COLUMN IF NOT EXISTS health_connect_exercise_type INTEGER`,
    )
    // Widen icon from VARCHAR(50) to TEXT to support URLs
    await query(db, `ALTER TABLE activity_type_definitions ALTER COLUMN icon TYPE TEXT`)
    await query(db, `ALTER TABLE activity_type_definitions ADD COLUMN IF NOT EXISTS data_schema JSONB`)
    // The built-in hierarchy is seeded with the column only, so that a parent the user cleared stays cleared.
    await query(
      db,
      `DO $$ BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM information_schema.columns
            WHERE table_name = 'activity_type_definitions' AND column_name = 'parent_type'
         ) THEN
           ALTER TABLE activity_type_definitions
             ADD COLUMN parent_type VARCHAR(100) REFERENCES activity_type_definitions(name) ON UPDATE CASCADE;
           UPDATE activity_type_definitions
              SET parent_type = 'exercise'
            WHERE is_builtin = true AND display_category = 'exercise' AND name != 'exercise';
           UPDATE activity_type_definitions
              SET parent_type = 'sleep'
            WHERE is_builtin = true AND name IN ('nap', 'rest');
         END IF;
       END $$`,
    )
    await query(db, `CREATE INDEX IF NOT EXISTS idx_atd_parent ON activity_type_definitions (parent_type)`)
    // Seed music_scrobble activity type (for Last.fm scrobbles as activities).
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema)
       VALUES ('music_scrobble', 'Music Scrobble', 'other', '#ec4899', '🎵', true, false, $1::jsonb)
       ON CONFLICT (name) DO NOTHING`,
      [
        // Field order mirrors the seed in schema.ts for easier eyeball-diffing.
        JSON.stringify({
          fields: [
            { name: 'artist', type: 'string', required: true, show_in_summary: true, is_categorical: true },
            { name: 'track', type: 'string', required: true, show_in_summary: true },
            { name: 'album', type: 'string', required: false },
          ],
        }),
      ],
    )
    // Seed screentime activity type (for merged categorized screen time as activities).
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema)
       VALUES ('screentime', 'Screen Time', 'productivity', '#64748b', '💻', true, false, $1::jsonb)
       ON CONFLICT (name) DO NOTHING`,
      [
        JSON.stringify({
          fields: [
            {
              name: 'category_path',
              type: 'string',
              required: true,
              show_in_summary: true,
              is_categorical: true,
            },
            { name: 'score', type: 'number', required: false, show_in_summary: true, unit: '' },
          ],
        }),
      ],
    )
    // Seed location_visit activity type (visits to opted-in named locations).
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema)
       VALUES ('location_visit', 'Location Visit', 'travel', '#0ea5e9', '📍', true, false, $1::jsonb)
       ON CONFLICT (name) DO NOTHING`,
      [
        JSON.stringify({
          fields: [
            {
              name: 'location_name',
              type: 'string',
              required: true,
              show_in_summary: true,
              is_categorical: true,
            },
            { name: 'lat', type: 'number', required: false },
            { name: 'lon', type: 'number', required: false },
          ],
        }),
      ],
    )
  }
  // Backfill music_scrobble activities from existing Last.fm raw records.
  // The NOT EXISTS gate makes this a pure no-op once every raw record has a
  // matching activity — avoiding a full scan of raw_records on every server
  // start. The ON CONFLICT clause is a belt-and-suspenders guard against
  // concurrent inserts.
  if (existingTableNames.has('raw_records') && existingTableNames.has('activities')) {
    await query(
      db,
      `INSERT INTO activities (source, external_id, activity_type, start_time, data)
       SELECT 'lastfm',
              rr.external_id,
              'music_scrobble',
              rr.recorded_at,
              jsonb_strip_nulls(
                jsonb_build_object(
                  'artist', rr.data->>'artist',
                  'track',  rr.data->>'track',
                  'album',  rr.data->>'album'
                )
              )
         FROM raw_records rr
        WHERE rr.source = 'lastfm'
          AND rr.record_type = 'scrobble'
          AND rr.external_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM activities a
             WHERE a.source = 'lastfm' AND a.external_id = rr.external_id
          )
       ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
    )
    // One-shot: Garmin sleep rows whose Health Connect payload was filed a
    // night early (UTC-derived calendar date), and rows lacking a stage timeline.
    await ensureSchemaMigrationsTable(db)
    const sleepRepairApplied = await query(
      db,
      `SELECT 1 FROM schema_migrations WHERE name = 'repair_garmin_sleep_stages_v1'`,
    )
    if (sleepRepairApplied.rows.length === 0) {
      await withTransaction(db, async (tx) => {
        await repairGarminSleepStages(tx)
        await query(
          tx,
          `INSERT INTO schema_migrations (name) VALUES ('repair_garmin_sleep_stages_v1') ON CONFLICT DO NOTHING`,
        )
      })
    }
    if (existingTableNames.has('notes')) {
      const sleepTimesRepairApplied = await query(
        db,
        `SELECT 1 FROM schema_migrations WHERE name = 'repair_garmin_sleep_times_v1'`,
      )
      if (sleepTimesRepairApplied.rows.length === 0) {
        const changed = await withTransaction(db, async (tx) => {
          const result = await repairGarminSleepTimes(tx)
          await query(
            tx,
            `INSERT INTO schema_migrations (name) VALUES ('repair_garmin_sleep_times_v1') ON CONFLICT DO NOTHING`,
          )
          return result
        })
        console.info(
          `  🛏️ Garmin sleep time repair for ${user}: ${changed.rows} rows, ${changed.notes} notes changed`,
        )
      }
    }
  }
  if (existingTableNames.has('notes')) {
    // Waking Up wrote the text "null" as session notes; ingest now drops it (#1349).
    await query(
      db,
      `DELETE FROM notes n
        WHERE n.source = 'health_connect'
          AND btrim(n.content) IN ('', 'null')
          AND NOT EXISTS (SELECT 1 FROM notes r WHERE r.entity_type = 'note' AND r.entity_id = n.id::text)`,
    )
  }
  if (existingTableNames.has('locations')) {
    await query(db, `ALTER TABLE locations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
  }
  if (existingTableNames.has('named_locations')) {
    await query(
      db,
      `ALTER TABLE named_locations ADD COLUMN IF NOT EXISTS auto_create_activity BOOLEAN NOT NULL DEFAULT false`,
    )
  }
  if (existingTableNames.has('time_series')) {
    await query(db, `ALTER TABLE time_series ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
  }
  if (existingTableNames.has('custom_metrics')) {
    await query(
      db,
      `ALTER TABLE custom_metrics ADD COLUMN IF NOT EXISTS include_in_daily_summary BOOLEAN NOT NULL DEFAULT FALSE`,
    )
    await query(
      db,
      `ALTER TABLE custom_metrics ADD COLUMN IF NOT EXISTS aggregation VARCHAR(10) NOT NULL DEFAULT 'avg'`,
    )
    await query(
      db,
      `ALTER TABLE custom_metrics ADD COLUMN IF NOT EXISTS better VARCHAR(10) NOT NULL DEFAULT 'neutral'`,
    )
  }
  if (existingTableNames.has('productivity')) {
    await query(db, `ALTER TABLE productivity ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`)
    await query(
      db,
      `ALTER TABLE productivity ADD COLUMN IF NOT EXISTS device_name VARCHAR(100) NOT NULL DEFAULT ''`,
    )
    await query(db, `ALTER TABLE productivity ADD COLUMN IF NOT EXISTS title TEXT`)
    await query(db, `ALTER TABLE productivity ADD COLUMN IF NOT EXISTS browser_segments JSONB`)
    await query(db, `ALTER TABLE productivity ADD COLUMN IF NOT EXISTS resolved_category TEXT[]`)
    // Update unique constraint to include device_name for multi-device support
    await query(db, `ALTER TABLE productivity DROP CONSTRAINT IF EXISTS unique_productivity`)
    await query(
      db,
      `ALTER TABLE productivity ADD CONSTRAINT unique_productivity UNIQUE (source, start_time, activity, device_name)`,
    )
  }

  if (existingTableNames.has('meals')) {
    await query(db, `ALTER TABLE meals ADD COLUMN IF NOT EXISTS sensitivities TEXT[]`)
  }

  if (existingTableNames.has('food_items')) {
    await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS icon TEXT`)
    await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS default_portion_id UUID`)
  }

  if (existingTableNames.has('screentime_categories')) {
    await query(
      db,
      `ALTER TABLE screentime_categories ADD COLUMN IF NOT EXISTS exclude_from_screentime BOOLEAN DEFAULT FALSE`,
    )
    await query(
      db,
      `ALTER TABLE screentime_categories ADD COLUMN IF NOT EXISTS activity_type_name VARCHAR(100)`,
    )
    await query(
      db,
      `ALTER TABLE screentime_categories ADD COLUMN IF NOT EXISTS category_owns_type BOOLEAN NOT NULL DEFAULT FALSE`,
    )
    // Plain (non-unique) index — multiple categories may legitimately share
    // a slug via convergence. Drop any older unique form left from earlier
    // dev installs so the index can be recreated as non-unique.
    await query(db, `DROP INDEX IF EXISTS idx_screentime_categories_activity_type_name`)
    await query(
      db,
      `CREATE INDEX IF NOT EXISTS idx_screentime_categories_activity_type_name
         ON screentime_categories (activity_type_name) WHERE activity_type_name IS NOT NULL`,
    )
  }

  if (existingTableNames.has('outbound_sync_queue')) {
    await query(
      db,
      `ALTER TABLE outbound_sync_queue ADD COLUMN IF NOT EXISTS fail_count INT NOT NULL DEFAULT 0`,
    )
    await query(db, `ALTER TABLE outbound_sync_queue ADD COLUMN IF NOT EXISTS fail_reason TEXT`)
  }

  // challenge_members: data_last_updated is the member-reported timestamp of
  // their latest data point, surfaced as standings' "last updated" (distinct
  // from last_fetched_at, which is when the host fetched). See #843.
  if (existingTableNames.has('challenge_members')) {
    await query(db, `ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS data_last_updated TIMESTAMPTZ`)
  }

  // A challenge (and the joiner's copy of its spec) can score a measure of an activity's
  // list items, optionally over one item value (#1321).
  for (const table of ['challenges', 'challenge_participations']) {
    if (existingTableNames.has(table)) {
      await query(db, `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS measure VARCHAR(20)`)
      await query(db, `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS filter_field VARCHAR(100)`)
      await query(db, `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS filter_value TEXT`)
    }
  }

  if (existingTableNames.has('deduction_rules')) {
    await query(
      db,
      `ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS mode VARCHAR(10) NOT NULL DEFAULT 'create'`,
    )
    await query(db, `ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS output_data JSONB`)
    await query(db, `ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS output_media_field JSONB`)
    await query(db, `ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS output_title_field TEXT`)

    // Migrate kind='tag' conditions to kind='activity' (tags absorbed into activities)
    await query(
      db,
      `UPDATE deduction_rules
       SET conditions = (
         SELECT jsonb_agg(
           CASE WHEN c->>'kind' = 'tag'
           THEN jsonb_build_object('kind', 'activity', 'activity_type', c->>'tag_name')
           ELSE c END
         )
         FROM jsonb_array_elements(conditions) c
       )
       WHERE conditions::text LIKE '%"kind":"tag"%'
          OR conditions::text LIKE '%"kind": "tag"%'`,
    )
  }

  // Migrate notes entity_id from UUID to TEXT (supports composite keys for metrics)
  if (existingTableNames.has('notes')) {
    await query(db, `ALTER TABLE notes ALTER COLUMN entity_id TYPE TEXT`)
    // Add time columns so notes can be queried by time range (inherited from parent entity)
    await query(db, `ALTER TABLE notes ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ`)
    await query(db, `ALTER TABLE notes ADD COLUMN IF NOT EXISTS end_time TIMESTAMPTZ`)
    // Add source column to distinguish synced notes from user-created ones
    await query(db, `ALTER TABLE notes ADD COLUMN IF NOT EXISTS source VARCHAR(50)`)
  }

  // Drop NOT NULL on report_entries value/unit — values now live in time_series
  if (existingTableNames.has('report_entries')) {
    await query(db, `ALTER TABLE report_entries ALTER COLUMN value DROP NOT NULL`)
    await query(db, `ALTER TABLE report_entries ALTER COLUMN unit DROP NOT NULL`)
  }

  // food_items: add source_id so re-imports key off the upstream identifier
  // (e.g. Livsmedelsverket nummer) instead of the mutable name. Also
  // is_composite for recipe-style food items whose nutrient values are
  // derived from food_item_ingredients at read time.
  if (existingTableNames.has('food_items')) {
    await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS source_id VARCHAR(100)`)
    await query(
      db,
      `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS is_composite BOOLEAN NOT NULL DEFAULT FALSE`,
    )
    // Reference enrichment: a per-user item can point at a richer canonical
    // food (typically a central LSV row) to inherit micronutrients while
    // keeping its own label-derived macros. Soft pointer (no FK — target
    // may live in central DB).
    await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS reference_food_item_id UUID`)
    // Idempotently add every nutrient column NUTRIENT_FIELD_NAMES knows about.
    // Existing columns are no-ops; new ones (added when api-spec grows) get
    // applied here without bespoke migrations.
    for (const field of NUTRIENT_FIELD_NAMES) {
      await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS ${field} DOUBLE PRECISION`)
    }
    // default_log_quantity: the default *amount* to prefill when logging, in
    // the unit named by default_portion_id (or the base unit). Pairs with
    // default_portion_id (portion unit-model).
    await query(db, `ALTER TABLE food_items ADD COLUMN IF NOT EXISTS default_log_quantity DOUBLE PRECISION`)

    // Portion unit-model reframe: a portion is now just a named unit + its
    // per-unit conversion to the base unit (no more label_quantity). The old
    // model stored `label_quantity label_unit = base_equivalent base_units`;
    // the new one stores `1 label_unit = base_equivalent base_units`. So when
    // dropping label_quantity we normalise base_equivalent to a per-unit value
    // (base_equivalent / label_quantity). Guarded by a column-existence check
    // so it's a no-op on databases created fresh from the new schema.
    await query(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'food_item_portions' AND column_name = 'label_quantity'
         ) THEN
           UPDATE food_item_portions
             SET base_equivalent = base_equivalent / label_quantity
             WHERE label_quantity IS NOT NULL AND label_quantity <> 0 AND label_quantity <> 1;
           ALTER TABLE food_item_portions DROP COLUMN label_quantity;
         END IF;
       END $$`,
    )

    // Backfill a base unit for every per-user food that lacks one, so all
    // foods have at least one (base) unit to log in. Independent per field:
    // a missing quantity has no signal → 1; a missing unit has no signal →
    // 'portion'. (Central shared_food_items get 100 g — see schema/system.ts.)
    await query(db, `UPDATE food_items SET default_quantity = 1 WHERE default_quantity IS NULL`)
    await query(
      db,
      `UPDATE food_items SET default_unit = 'portion' WHERE default_unit IS NULL OR default_unit = ''`,
    )
  }

  // food_item_ingredients: per-ingredient portion selection, mirroring
  // meal_food_items. Both nullable so legacy ingredients (logged with free-form
  // quantity + unit before portions existed) keep working — the scaling falls
  // back to (quantity, unit) when food_item_portion_id is NULL.
  if (existingTableNames.has('food_item_ingredients')) {
    await query(db, `ALTER TABLE food_item_ingredients ADD COLUMN IF NOT EXISTS food_item_portion_id UUID`)
    await query(
      db,
      `ALTER TABLE food_item_ingredients ADD COLUMN IF NOT EXISTS portion_count DOUBLE PRECISION`,
    )
  }

  // meal_food_items: drop the FK on food_item_id since the canonical row
  // may now live in the central shared_food_items table (different
  // database). The food_item_name + food_item_icon columns existed in
  // earlier deploys for snapshotting display data but are no longer read or
  // written — the service layer resolves current name/icon live against the
  // canonical row instead. The columns stay in place to avoid a destructive
  // migration on a hot table; they can be dropped in a follow-up.
  if (existingTableNames.has('meal_food_items')) {
    await query(db, `ALTER TABLE meal_food_items ADD COLUMN IF NOT EXISTS food_item_name VARCHAR(255)`)
    await query(db, `ALTER TABLE meal_food_items ADD COLUMN IF NOT EXISTS food_item_icon TEXT`)
    await query(db, `ALTER TABLE meal_food_items DROP CONSTRAINT IF EXISTS meal_food_items_food_item_id_fkey`)
    for (const field of NUTRIENT_FIELD_NAMES) {
      await query(db, `ALTER TABLE meal_food_items ADD COLUMN IF NOT EXISTS ${field} DOUBLE PRECISION`)
    }
    // Sensitivity flags used to be snapshotted here at meal-add time, but
    // that froze stale flag state across food-item edits. They're now
    // resolved live from food_item_sensitivities at meal read time.
    // Destructive drop is safe under the current single-instance deploy
    // model (one backend process per server, restarted in-place); a
    // rolling/overlapping deploy would 500 on the old instance's SELECTs
    // while the new instance is migrating, since the column would briefly
    // be in JUNCTION_COLUMNS but absent from the table.
    await query(db, `ALTER TABLE meal_food_items DROP COLUMN IF EXISTS sensitivities`)
    // Per-row pointer at the portion the user selected, plus the count they
    // logged. Both are nullable so legacy rows (logged before portions
    // existed) keep working — meals.ts falls back to (quantity, unit) when
    // food_item_portion_id is NULL.
    await query(db, `ALTER TABLE meal_food_items ADD COLUMN IF NOT EXISTS food_item_portion_id UUID`)
    await query(db, `ALTER TABLE meal_food_items ADD COLUMN IF NOT EXISTS portion_count DOUBLE PRECISION`)
  }

  // shared_food_item_overrides: per-user preselected portion for a central
  // shared food item. NULL means "use the central row's default_portion_id"
  // (which is itself usually NULL → use the base portion).
  if (existingTableNames.has('shared_food_item_overrides')) {
    await query(db, `ALTER TABLE shared_food_item_overrides ADD COLUMN IF NOT EXISTS default_portion_id UUID`)
    // icon_overridden distinguishes "user explicitly chose icon" from "user
    // never touched it" — required now that other override fields exist
    // (a default_portion_id-only update would otherwise leave icon at the
    // column default NULL and the read path would treat that as
    // "user-hid-central-icon"). Backfill: every pre-existing row was
    // created via the icon-only API and therefore did explicitly choose
    // its icon value, so mark them all overridden.
    await query(
      db,
      `ALTER TABLE shared_food_item_overrides ADD COLUMN IF NOT EXISTS icon_overridden BOOLEAN NOT NULL DEFAULT FALSE`,
    )
    await query(
      db,
      `UPDATE shared_food_item_overrides SET icon_overridden = TRUE WHERE icon_overridden = FALSE`,
    )
    // Per-user override of the central food's default logging quantity, paired
    // with default_portion_id (portion unit-model).
    await query(
      db,
      `ALTER TABLE shared_food_item_overrides ADD COLUMN IF NOT EXISTS default_log_quantity DOUBLE PRECISION`,
    )
  }

  // import_jobs and shared_food_items moved to the central database. If a
  // previous deploy created the per-user import_jobs table, drop it.
  if (existingTableNames.has('import_jobs')) {
    await query(db, `DROP TABLE IF EXISTS import_jobs`)
  }

  // Create missing tables and indexes (columns now exist for index creation)
  for (const key of tableCreationOrder) {
    const tableName = key.replace('_indexes', '')
    if (!existingTableNames.has(tableName) || key.endsWith('_indexes')) {
      await query(db, createTableStatements[key])
    }
  }

  // Add FK constraint for tag_definition_id (after tag_definitions table is created)
  await migrateTagDefinitionFk(db)

  // Backfill sensitivity_flags from the legacy `user_settings.sensitivity_areas`
  // string array, plus food_item_sensitivities from `food_sensitivity_map`
  // (best-effort name → food_item_id resolution; central-library matches need
  // to be redone manually via the MCP tool because central isn't queried here).
  await backfillSensitivityFlags(db)

  if (existingTableNames.has('tags')) {
    // Tags that still have programmatic names (UUID/tag_*) get tag_key = tag
    await query(
      db,
      `UPDATE tags SET tag_key = tag
       WHERE tag_key IS NULL
         AND (tag ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              OR tag LIKE 'tag\\_%')`,
    )

    // Tags that were already mapped (tag = display name) — reverse-lookup from tag_mappings
    await backfillTagKeysFromMappings(db, existingTableNames)
  }

  await backfillTagDefinitions(db, existingTableNames)

  // A legacy one-off: its failure must not keep the rest of the sweep from landing, but it withholds
  // the fingerprint (see the end) so the next boot retries the tags.
  let legacyTagsFailed = false
  try {
    await migrateTagsToActivities(db, existingTableNames)
  } catch (error) {
    legacyTagsFailed = true
    console.warn(`⚠️ Migrating legacy tags into activities failed for ${user}, continuing:`, error)
  }

  // Migrate generic 'exercise' activities to their specific type.
  // Must run BEFORE the definition backfill so new exercise types get definitions created.
  if (existingTableNames.has('activities')) {
    // Step 1: Migrate activities that have activity_type_key in data (legacy path)
    await query(
      db,
      `UPDATE activities
       SET activity_type = data->>'activity_type_key',
           data = data - 'activity_type_key'
       WHERE activity_type = 'exercise'
         AND data->>'activity_type_key' IS NOT NULL
         AND data->>'activity_type_key' != 'unknown'
         AND deleted_at IS NULL`,
    )

    // Step 2: Migrate activities that have exerciseTypeName in data (Health Connect path)
    // Skips generic types (other_workout, unknown) and avoids unique constraint conflicts.
    await query(
      db,
      `UPDATE activities
       SET activity_type = data->>'exerciseTypeName'
       WHERE activity_type = 'exercise'
         AND data->>'exerciseTypeName' IS NOT NULL
         AND data->>'exerciseTypeName' NOT IN ('other_workout', 'unknown')
         AND deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM activities a2
           WHERE a2.source = activities.source
             AND a2.activity_type = activities.data->>'exerciseTypeName'
             AND a2.start_time = activities.start_time
             AND a2.external_id IS NULL
             AND a2.id != activities.id
         )`,
    )
  }

  // Strip redundant exerciseType / exerciseTypeName keys from activities.data.
  // The specific activity_type (yoga, running, ...) is the authoritative carrier;
  // keeping both in data duplicates state and leaks into the daily-summary `data`
  // passthrough. Raw HC payloads still hold the originals in raw_records.
  if (existingTableNames.has('activities')) {
    await query(
      db,
      `UPDATE activities
       SET data = data - 'exerciseType' - 'exerciseTypeName'
       WHERE data ?| ARRAY['exerciseType', 'exerciseTypeName']`,
    )
  }

  // Migrate activity notes from the activities.notes column into the notes
  // table (one row per non-empty value). HC/sync-sourced notes get the
  // owning activity's source; aurboda/manual-sourced ones land as
  // user-authored (source = NULL) which is what `replaceUserNotes` /
  // `getUserNotesJoined` look for. Idempotent via NOT EXISTS guard; the
  // column is then dropped so the notes table is the single source of truth.
  if (existingTableNames.has('activities')) {
    const colCheck = await query<{ exists: boolean }>(
      db,
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_name = 'activities' AND column_name = 'notes'
       ) AS exists`,
    )
    if (colCheck.rows[0]?.exists) {
      await query(
        db,
        `INSERT INTO notes (entity_type, entity_id, content, source, start_time, end_time)
         SELECT 'activity', a.id::text, a.notes,
                CASE WHEN a.source IN ('aurboda', 'manual') THEN NULL ELSE a.source END,
                a.start_time, a.end_time
           FROM activities a
          WHERE a.notes IS NOT NULL AND a.notes != ''
            AND NOT EXISTS (
              SELECT 1 FROM notes n
               WHERE n.entity_type = 'activity'
                 AND n.entity_id = a.id::text
                 AND n.content = a.notes
            )`,
      )
      await query(db, `ALTER TABLE activities DROP COLUMN IF EXISTS notes`)
    }
  }

  // Align Garmin typeKey names with HC exercise type names.
  // Garmin uses modifier_noun (e.g., treadmill_running), HC uses noun_modifier (running_treadmill).
  if (existingTableNames.has('activities')) {
    const garminNameAliases: [string, string][] = [
      ['indoor_rowing', 'rowing_machine'],
      ['open_water_swimming', 'swimming_open_water'],
      ['pool_swimming', 'swimming_pool'],
      ['stair_stepper', 'stair_climbing_machine'],
      ['stationary_biking', 'biking_stationary'],
      ['treadmill_running', 'running_treadmill'],
    ]
    for (const [oldName, newName] of garminNameAliases) {
      await query(
        db,
        `UPDATE activities SET activity_type = $1 WHERE activity_type = $2 AND deleted_at IS NULL`,
        [newName, oldName],
      )
    }
  }

  // Fix display_category for activity types that were auto-created as 'other' but should be wellness
  if (existingTableNames.has('activity_type_definitions')) {
    const wellnessTypes = ['breathwork', 'cold_exposure', 'hot_bath', 'sauna']
    for (const name of wellnessTypes) {
      await query(
        db,
        `UPDATE activity_type_definitions SET display_category = 'wellness'
         WHERE name = $1 AND display_category = 'other'`,
        [name],
      )
    }
  }

  // Ensure every activity_type in use has a corresponding definition (idempotent)
  if (existingTableNames.has('activity_type_definitions') && existingTableNames.has('activities')) {
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category)
       SELECT DISTINCT a.activity_type,
         initcap(replace(a.activity_type, '_', ' ')),
         'other'
       FROM activities a
       WHERE NOT EXISTS (
         SELECT 1 FROM activity_type_definitions atd WHERE atd.name = a.activity_type
       )
         AND a.activity_type ~ '^[a-z][a-z0-9_]*$'
         AND a.deleted_at IS NULL
       ON CONFLICT (name) DO NOTHING`,
    )
  }

  // Copy icons from old tag_definitions to activity_type_definitions (idempotent)
  if (existingTableNames.has('tag_definitions') && existingTableNames.has('activity_type_definitions')) {
    await query(
      db,
      `UPDATE activity_type_definitions atd
       SET icon = td.icon, updated_at = NOW()
       FROM tag_definitions td
       WHERE lower(regexp_replace(regexp_replace(trim(both '_' from regexp_replace(lower(td.name), '[^a-z0-9]+', '_', 'g')), '_+', '_', 'g'), '^_|_$', '', 'g')) = atd.name
         AND td.icon IS NOT NULL
         AND atd.icon IS NULL`,
    )
  }

  await migrateGoalsAndCustomMetrics(db, existingTableNames)

  // Add trend goal columns to goals table
  if (existingTableNames.has('goals')) {
    await query(
      db,
      `ALTER TABLE goals ADD COLUMN IF NOT EXISTS goal_type VARCHAR(10) NOT NULL DEFAULT 'metric'`,
    )
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS source_type VARCHAR(30)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS pattern TEXT`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS half_life_days INTEGER`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS display_period VARCHAR(10)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS aggregation VARCHAR(10)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS activity_type VARCHAR(100)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS measure VARCHAR(20)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS filter_field VARCHAR(100)`)
    await query(db, `ALTER TABLE goals ADD COLUMN IF NOT EXISTS filter_value TEXT`)
    // Make metric and time_window nullable (trend goals don't use them)
    await query(db, `ALTER TABLE goals ALTER COLUMN metric DROP NOT NULL`)
    await query(db, `ALTER TABLE goals ALTER COLUMN time_window DROP NOT NULL`)
  }

  // Fix activities with invalid activity_type names (e.g. UUID-like values starting with a digit).
  // Prefix with 't_' to make them valid, then create definitions for them.
  if (existingTableNames.has('activities') && existingTableNames.has('activity_type_definitions')) {
    await query(
      db,
      `UPDATE activities SET activity_type = 't_' || activity_type
       WHERE activity_type !~ '^[a-z][a-z0-9_]*$'
         AND ('t_' || activity_type) ~ '^[a-z][a-z0-9_]*$'`,
    )
    // Create definitions for the newly prefixed types
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category)
       SELECT DISTINCT a.activity_type,
         initcap(replace(a.activity_type, '_', ' ')),
         'other'
       FROM activities a
       WHERE NOT EXISTS (
         SELECT 1 FROM activity_type_definitions atd WHERE atd.name = a.activity_type
       )
         AND a.activity_type ~ '^[a-z][a-z0-9_]*$'
       ON CONFLICT (name) DO NOTHING`,
    )
  }

  if (existingTableNames.has('activities') && existingTableNames.has('activity_type_definitions')) {
    await query(
      db,
      `DO $$ BEGIN
         ALTER TABLE activities ADD CONSTRAINT fk_activities_type
           FOREIGN KEY (activity_type) REFERENCES activity_type_definitions(name) ON UPDATE CASCADE;
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    )
  }
  if (existingTableNames.has('deduction_rules') && existingTableNames.has('activity_type_definitions')) {
    await query(
      db,
      `DO $$ BEGIN
         ALTER TABLE deduction_rules ADD CONSTRAINT fk_deduction_rules_type
           FOREIGN KEY (output_activity_type) REFERENCES activity_type_definitions(name) ON UPDATE CASCADE;
       EXCEPTION WHEN duplicate_object THEN NULL;
       END $$`,
    )
  }

  await ensureSchemaMigrationsTable(db)
  const quantpubApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'quantpub_0_2_structured_camelcase'`,
  )
  if (quantpubApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      await rewriteLegacyQuantpubStructured(tx)
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('quantpub_0_2_structured_camelcase') ON CONFLICT DO NOTHING`,
      )
    })
  }

  const metricTrendCountApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'metric_trend_count_to_mean'`,
  )
  if (metricTrendCountApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      await rewriteMetricTrendCountToMean(tx)
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('metric_trend_count_to_mean') ON CONFLICT DO NOTHING`,
      )
    })
  }

  const gravlNotesApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'gravl_sets_note_v1'`,
  )
  if (gravlNotesApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      await stripGravlSetsNotes(tx)
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('gravl_sets_note_v1') ON CONFLICT DO NOTHING`,
      )
    })
  }

  const veryfitSleepApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'veryfit_sleep_notes_v1'`,
  )
  if (veryfitSleepApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      await backfillVeryFitSleepNotes(tx)
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('veryfit_sleep_notes_v1') ON CONFLICT DO NOTHING`,
      )
    })
  }

  const stravaIdsApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'strava_activity_id_to_string_v1'`,
  )
  if (stravaIdsApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      await query(
        tx,
        `UPDATE activities
            SET data = jsonb_set(data, '{strava_activity_id}', to_jsonb(data->>'strava_activity_id'))
          WHERE jsonb_typeof(data->'strava_activity_id') = 'number'`,
      )
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('strava_activity_id_to_string_v1') ON CONFLICT DO NOTHING`,
      )
    })
  }

  const itemIconsApplied = await query(
    db,
    `SELECT 1 FROM schema_migrations WHERE name = 'item_icons_by_id_v1'`,
  )
  if (itemIconsApplied.rows.length === 0) {
    await withTransaction(db, async (tx) => {
      const counts = await rekeyStoredItemIcons(tx)
      console.info(
        `item_icons for ${user}: ${counts.rekeyed} re-keyed by id, ${counts.discarded} discarded (id key already set), ${counts.dropped} dropped (no matching item)`,
      )
      await query(
        tx,
        `INSERT INTO schema_migrations (name) VALUES ('item_icons_by_id_v1') ON CONFLICT DO NOTHING`,
      )
    })
  }

  // Last, and only on success: a sweep that threw must run again next time. A failed legacy tags step
  // withholds the fingerprint without failing the sweep, so the next boot retries the tags.
  if (legacyTagsFailed) {
    console.warn(`⚠️ Schema fingerprint withheld for ${user}: the next boot retries the legacy tags`)
    return true
  }
  await recordSchemaFingerprint(db, fingerprint)
  return true
}

const GRAVL_NOTE_WORKOUT_NOTES = `
  SELECT n.id, btrim(rr.data->>'notes') AS workout_notes
    FROM notes n
    JOIN activities a ON a.id::text = n.entity_id AND a.source = 'gravl'
    JOIN raw_records rr
      ON rr.source = 'gravl' AND rr.record_type = 'gravl_workout' AND rr.external_id = a.external_id
   WHERE n.source = 'gravl' AND n.entity_type = 'activity'`

/**
 * Gravl's synced note used to carry a text rendering of the sets, which now render from `data.sets`.
 * Cuts each note down to the workout's own notes from its raw record, or deletes it when there are
 * none. A note whose raw record is missing is left as it is. Idempotent. Returns the rows touched.
 * @internal Exported for testing.
 */
export const stripGravlSetsNotes = async (db: Queryable): Promise<number> => {
  const deleted = await query(
    db,
    `DELETE FROM notes WHERE id IN (
       SELECT id FROM (${GRAVL_NOTE_WORKOUT_NOTES}) m WHERE coalesce(m.workout_notes, '') = ''
     )`,
  )
  const updated = await query(
    db,
    `UPDATE notes SET content = m.workout_notes, updated_at = NOW()
       FROM (${GRAVL_NOTE_WORKOUT_NOTES}) m
      WHERE notes.id = m.id AND m.workout_notes <> '' AND notes.content <> m.workout_notes`,
  )
  return (deleted.rowCount ?? 0) + (updated.rowCount ?? 0)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isMetricTrendCountWidget = (
  widget: unknown,
): widget is Record<string, unknown> & {
  config: Record<string, unknown>
} =>
  isRecord(widget) &&
  widget.type === 'trend_chart' &&
  isRecord(widget.config) &&
  widget.config.source_type === 'metric' &&
  widget.config.aggregation === 'count'

/**
 * `count` on a metric trend used to render as `mean`; this turns stored trend_chart widgets into what
 * they displayed. Returns the config unchanged (same reference) when no widget needs it.
 * @internal Exported for testing.
 */
export const _rewriteMetricTrendCountInDashboard = (config: unknown): unknown => {
  if (!isRecord(config) || !Array.isArray(config.sections)) return config
  const hasMatch = config.sections.some(
    (section) =>
      isRecord(section) && Array.isArray(section.widgets) && section.widgets.some(isMetricTrendCountWidget),
  )
  if (!hasMatch) return config
  return {
    ...config,
    sections: config.sections.map((section) =>
      isRecord(section) && Array.isArray(section.widgets)
        ? {
            ...section,
            widgets: section.widgets.map((widget) =>
              isMetricTrendCountWidget(widget)
                ? { ...widget, config: { ...widget.config, aggregation: 'mean' } }
                : widget,
            ),
          }
        : section,
    ),
  }
}

/**
 * Until #1252, `count` on a metric trend silently meant `mean`, and the Chart page saved `count` by
 * default. Rewrites stored metric trend goals and trend_chart widgets (home dashboard and shared
 * dashboards) from `count` to `mean`. Bar charts are left alone: `count` is a real bucket stat there.
 * Idempotent. Returns the number of rows rewritten.
 * @internal Exported for testing.
 */
export const rewriteMetricTrendCountToMean = async (db: Queryable): Promise<number> => {
  const goals = await query(
    db,
    `UPDATE goals SET aggregation = 'mean', updated_at = NOW()
      WHERE goal_type = 'trend' AND source_type = 'metric' AND aggregation = 'count'`,
  )
  let rewritten = goals.rowCount ?? 0

  const settings = await query<{ dashboard: unknown; id: string }>(
    db,
    `SELECT id, settings->'dashboard' AS dashboard FROM user_settings WHERE settings ? 'dashboard'`,
  )
  for (const row of settings.rows) {
    const dashboard = _rewriteMetricTrendCountInDashboard(row.dashboard)
    if (dashboard === row.dashboard) continue
    await query(
      db,
      `UPDATE user_settings SET settings = jsonb_set(settings, '{dashboard}', $1::jsonb), updated_at = NOW()
        WHERE id = $2`,
      [JSON.stringify(dashboard), row.id],
    )
    rewritten++
  }

  const shared = await query<{ config: unknown; id: string }>(db, `SELECT id, config FROM shared_dashboards`)
  for (const row of shared.rows) {
    const config = _rewriteMetricTrendCountInDashboard(row.config)
    if (config === row.config) continue
    await query(db, `UPDATE shared_dashboards SET config = $1::jsonb, updated_at = NOW() WHERE id = $2`, [
      JSON.stringify(config),
      row.id,
    ])
    rewritten++
  }

  return rewritten
}

/**
 * Rewrite stored QuantPub `0.1` activity payloads on timeline entries to `0.2`
 * (camelCase fields and metric keys). Article payloads are left alone.
 * @internal Exported for testing.
 */
export const rewriteLegacyQuantpubStructured = async (db: Queryable): Promise<number> => {
  const { rows } = await query<{ id: string; structured: unknown }>(
    db,
    `SELECT id, structured FROM timeline_entry
      WHERE structured IS NOT NULL AND structured->>'kind' IS DISTINCT FROM 'article'`,
  )
  let rewritten = 0
  for (const row of rows) {
    const normalized = normalizeStructuredActivity(row.structured)
    if (normalized === row.structured) continue
    await query(db, `UPDATE timeline_entry SET structured = $1::jsonb WHERE id = $2`, [
      JSON.stringify(normalized),
      row.id,
    ])
    rewritten++
  }
  return rewritten
}

const migrateGoalsFromSettings = async (
  db: Queryable,
  settings: Record<string, unknown>,
  existingTableNames: Set<string>,
) => {
  if (!existingTableNames.has('goals') || !Array.isArray(settings.goals) || settings.goals.length === 0) {
    return
  }

  const goalsCount = await query(db, `SELECT COUNT(*) as count FROM goals`)
  if (parseInt(goalsCount.rows[0].count, 10) !== 0) return

  for (const goal of settings.goals as Array<Record<string, unknown>>) {
    await query(
      db,
      `INSERT INTO goals (id, metric, min_value, max_value, time_window)
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [goal.id ?? null, goal.metric, goal.min ?? null, goal.max ?? null, goal.window ?? '7d'],
    )
  }
  await query(db, `UPDATE user_settings SET settings = settings - 'goals', updated_at = NOW()`)
}

const migrateCustomMetricsFromSettings = async (
  db: Queryable,
  settings: Record<string, unknown>,
  existingTableNames: Set<string>,
) => {
  if (
    !existingTableNames.has('custom_metrics') ||
    !Array.isArray(settings.custom_metrics) ||
    settings.custom_metrics.length === 0
  ) {
    return
  }

  const metricsCount = await query(db, `SELECT COUNT(*) as count FROM custom_metrics`)
  if (parseInt(metricsCount.rows[0].count, 10) !== 0) return

  for (const def of settings.custom_metrics as Array<Record<string, unknown>>) {
    await query(
      db,
      `INSERT INTO custom_metrics (name, unit, description, min_value, max_value)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (name) DO NOTHING`,
      [def.name, def.unit, def.description ?? null, def.min_value ?? null, def.max_value ?? null],
    )
  }
  await query(db, `UPDATE user_settings SET settings = settings - 'custom_metrics', updated_at = NOW()`)
}

const migrateGoalsAndCustomMetrics = async (db: Queryable, existingTableNames: Set<string>) => {
  if (!existingTableNames.has('user_settings')) return

  const settingsResult = await query(db, `SELECT settings FROM user_settings LIMIT 1`)
  if (settingsResult.rows.length === 0) return

  const settings = settingsResult.rows[0].settings as Record<string, unknown>
  await migrateGoalsFromSettings(db, settings, existingTableNames)
  await migrateCustomMetricsFromSettings(db, settings, existingTableNames)
}

export const schemaInitialized = async (user: string) => {
  const database = userDbName(user)
  const db = await getDbForUser(user)
  const result = await query(
    db,
    `SELECT 1 FROM information_schema.tables WHERE table_catalog = $1 AND table_name = $2`,
    [database, 'raw_records'],
  )
  return result.rowCount !== 0
}
