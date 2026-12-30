import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { inject } from 'vitest'

import { _setDbForUser } from '../db/index.ts'
import { createRolePool, type UserDb } from '../db/pool.ts'

export interface TestDatabase {
  uri: string
  drop: () => Promise<void>
}

let database: TestDatabase | null = null
let client: Client | null = null
let pool: UserDb | null = null

const TEST_USER = 'testuser'

const adminQuery = async (adminUri: string, sql: string): Promise<void> => {
  const admin = new Client({ connectionString: adminUri })
  await admin.connect()
  try {
    await admin.query(sql)
  } finally {
    await admin.end()
  }
}

/**
 * A fresh database on the run's shared server, copied from the schema template that
 * `global-setup.ts` prepared.
 */
export const createTestDatabase = async (): Promise<TestDatabase> => {
  const adminUri = inject('pgAdminUri')
  const template = inject('pgTemplateDb')
  if (!adminUri || !template) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }

  const name = `t_${randomBytes(6).toString('hex')}`
  await adminQuery(adminUri, `CREATE DATABASE "${name}" TEMPLATE "${template}"`)
  const uri = new URL(adminUri)
  uri.pathname = `/${name}`

  return {
    // A lingering connection makes the drop fail; the container goes at the end of the run anyway.
    drop: () => adminQuery(adminUri, `DROP DATABASE IF EXISTS "${name}"`).catch(() => {}),
    uri: uri.toString(),
  }
}

/**
 * Call this in beforeAll().
 */
export const startTestDb = async (): Promise<void> => {
  database = await createTestDatabase()

  client = new Client({ connectionString: database.uri })
  await client.connect()

  // The user's queries go through a real pool, as in production, so parallel
  // statements and transactions run on separate connections.
  pool = createRolePool({ connectionString: database.uri, max: 5 })
  _setDbForUser(TEST_USER, pool)
}

/** Connection URI of this file's test database, for tests that open their own connections. */
export const getTestConnectionUri = (): string => {
  if (!database) throw new Error('Test DB not started — call startTestDb() first.')
  return database.uri
}

/**
 * Get the underlying pg client for tests that need to bypass the per-user
 * routing — used by central-DB tests, which talk to a singleton client.
 */
export const getTestDbClient = (): Client => {
  if (!client) throw new Error('Test DB not started — call startTestDb() first.')
  return client
}

/**
 * Call this in afterAll().
 */
export const stopTestDb = async (): Promise<void> => {
  if (pool) {
    await pool.end()
    pool = null
  }
  if (client) {
    await client.end()
    client = null
  }
  if (database) {
    await database.drop()
    database = null
  }
}

export const getTestUser = (): string => TEST_USER

/**
 * Call this in beforeEach() for test isolation.
 */
export const cleanTestDb = async (): Promise<void> => {
  if (!client) return

  // Truncate tables in reverse order to handle foreign keys
  const tables = [
    'webauthn_credentials',
    'dropbox_folder',
    'wahoo_workouts',
    'wahoo_history',
    'nextcloud_connection',
    'nextcloud_login',
    'nextcloud_calendars',
    'nextcloud_files_folder',
    'nextcloud_files_seen',
    'archive_import_items',
    'archive_import_runs',
    'food_item_sensitivities',
    'sensitivity_flags',
    'shared_food_item_overrides',
    'user_nutrient_recommendations',
    'meal_food_items',
    'food_item_portions',
    'food_item_recipe_sources',
    'ingredient_food_matches',
    'recipe_site_connections',
    'recipe_sites',
    'food_items',
    'report_entries',
    'reports',
    'meals',
    'note_links',
    'note_link_dismissals',
    'note_attachments',
    'note_templates',
    'note_revisions',
    'notes',
    'notifications',
    'notification_preferences',
    'push_subscriptions',
    'reminders',
    'check_ins',
    'check_in_form_versions',
    'check_in_forms',
    'test_runs',
    'rule_activity_people',
    'activity_people',
    'person_contact_dates',
    'person_contact_links',
    'contact_addressbooks',
    'person_dates',
    'people',
    'challenge_banner',
    'feed_image',
    'challenge_members',
    'challenge_thread_copies',
    'challenge_post_follows',
    'challenge_updates',
    'challenge_participations',
    'challenge_left',
    'challenge_thread_entries',
    'challenges',
    'shared_dashboards',
    'shared_exercises',
    'autoshare_rules',
    'autoshare_suppressions',
    'feed_posts',
    'article_drafts',
    'feed_actor',
    'feed_follower',
    'feed_following',
    'feed_reaction',
    'feed_post_reaction',
    'feed_quote_authorization',
    'timeline_entry',
    'profile_avatar',
    'tags',
    'tag_definitions',
    'time_series',
    'daily_total_days',
    'derived_metric_state',
    'segment_efforts',
    'suggested_segments',
    'segments',
    'activity_routes',
    'routes',
    'activity_tracks',
    'activities',
    'productivity_segments',
    'productivity',
    'places',
    'locations',
    'named_locations',
    'detected_locations',
    'raw_records',
    'media_artist_kinds',
    'health_bridge_stream_samples',
    'lab_results',
    'oauth_tokens',
    'sync_state',
    'user_settings',
    'mcp_sessions',
    'upload_urls',
    'lastfm_tag_rules',
    'deduction_rules',
    'outbound_sync_queue',
    'screentime_categories',
    'import_jobs',
    'custom_metrics',
    'goals',
    'goal_range_state',
    'item_value_aliases',
    'item_value_identities',
    'exercise_timers',
    'strength_plans',
    'training_instructions',
    'scorecards',
  ]

  for (const table of tables) {
    try {
      await client.query(`TRUNCATE TABLE ${table} CASCADE`)
    } catch {
      // Table might not exist, ignore
    }
  }
}
