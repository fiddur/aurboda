export const systemTables: Record<string, string> = {
  // Nothing reads or writes this since MCP became stateless; no released version needs it, so it can be dropped.
  mcp_sessions: `
    CREATE TABLE IF NOT EXISTS mcp_sessions (
      session_id      UUID PRIMARY KEY,
      username        VARCHAR(255) NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_activity   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  mcp_sessions_indexes: `
    CREATE INDEX IF NOT EXISTS idx_mcp_sessions_username ON mcp_sessions (username);
    CREATE INDEX IF NOT EXISTS idx_mcp_sessions_last_activity ON mcp_sessions (last_activity)
  `,

  // Single-use upload URLs (POST /uploads, create_upload_url). Only the token's SHA-256 is kept.
  upload_urls: `
    CREATE TABLE IF NOT EXISTS upload_urls (
      token_hash  TEXT PRIMARY KEY,
      target      VARCHAR(50) NOT NULL,
      target_id   UUID,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at  TIMESTAMPTZ NOT NULL,
      used_at     TIMESTAMPTZ
    )
  `,

  upload_urls_indexes: `
    CREATE INDEX IF NOT EXISTS idx_upload_urls_expires_at ON upload_urls (expires_at)
  `,

  // Notes/comments on any entity (polymorphic reference).
  // entity_id is nullable: an `entity_type = 'time'` note is anchored to a
  // moment rather than an entity, and carries its own start_time/end_time.
  // A reply is `entity_type = 'note'` with entity_id = the root comment's id.
  notes: `
    CREATE TABLE IF NOT EXISTS notes (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      entity_type     VARCHAR(50) NOT NULL,
      entity_id       TEXT,
      content         TEXT NOT NULL,
      source          VARCHAR(50),
      start_time      TIMESTAMPTZ,
      end_time        TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Migration for databases created before `time` notes existed.
  notes_entity_nullable: `ALTER TABLE notes ALTER COLUMN entity_id DROP NOT NULL`,

  notes_shape_check: `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notes_shape_check') THEN
        ALTER TABLE notes ADD CONSTRAINT notes_shape_check CHECK (
          (entity_type = 'time' AND entity_id IS NULL AND start_time IS NOT NULL)
          OR (entity_type <> 'time' AND entity_id IS NOT NULL)
        );
      END IF;
    END $$;
  `,

  notes_indexes: `
    CREATE INDEX IF NOT EXISTS idx_notes_entity ON notes (entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_notes_created ON notes (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_time ON notes (start_time, end_time);
    CREATE INDEX IF NOT EXISTS idx_notes_roots_time ON notes (start_time, end_time)
      WHERE entity_type <> 'note'
  `,

  // Journal entries: titles, tags (explicit and #hashtags from the content), `day` notes pinned
  // to a date, recoverable deletion and full-text search. 'simple': entries are in any language.
  // Only the first 100 000 characters are indexed: a tsvector holds at most 1 MB, and a longer
  // text would otherwise fail the write that saves it.
  notes_journal_columns: `
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS title TEXT;
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS hashtags TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS date DATE;
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS search TSVECTOR
      GENERATED ALWAYS AS (to_tsvector('simple', left(coalesce(title, '') || ' ' || content, 100000))) STORED
  `,

  // The same constraint name as before, so an older build starting against this database finds
  // it and leaves it alone. Replaced only while its definition does not know the `day` shape.
  // A reply carries its root's `date` as it carries its root's times.
  notes_shape_check_day: `
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'notes_shape_check' AND pg_get_constraintdef(oid) LIKE '%''day''%'
      ) THEN
        ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_shape_check;
        ALTER TABLE notes ADD CONSTRAINT notes_shape_check CHECK (
          (entity_type = 'time' AND entity_id IS NULL AND start_time IS NOT NULL AND date IS NULL)
          OR (entity_type = 'day' AND entity_id IS NULL AND start_time IS NULL AND end_time IS NULL
              AND date IS NOT NULL)
          OR (entity_type NOT IN ('time', 'day') AND entity_id IS NOT NULL
              AND (date IS NULL OR entity_type = 'note'))
        );
      END IF;
    END $$;
  `,

  notes_journal_indexes: `
    CREATE INDEX IF NOT EXISTS idx_notes_date ON notes (date) WHERE date IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_notes_search ON notes USING GIN (search);
    CREATE INDEX IF NOT EXISTS idx_notes_all_tags ON notes USING GIN ((tags || hashtags));
    CREATE INDEX IF NOT EXISTS idx_notes_deleted ON notes (deleted_at) WHERE deleted_at IS NOT NULL
  `,

  note_revisions: `
    CREATE TABLE IF NOT EXISTS note_revisions (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      note_id         UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      content         TEXT NOT NULL,
      title           TEXT,
      saved_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  note_revisions_indexes: `
    CREATE INDEX IF NOT EXISTS idx_note_revisions_note ON note_revisions (note_id, saved_at DESC)
  `,

  // Pictures and recordings on journal entries. The bytes live here so the account export
  // (a pg_dump) and its restore carry them; every read but the one serving a file names its
  // columns and leaves `bytes` out.
  note_attachments: `
    CREATE TABLE IF NOT EXISTS note_attachments (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      note_id         UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      kind            TEXT NOT NULL,
      mime            TEXT NOT NULL,
      bytes           BYTEA NOT NULL,
      size            INTEGER NOT NULL,
      width           INTEGER,
      height          INTEGER,
      position        INTEGER NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at      TIMESTAMPTZ
    )
  `,

  note_attachments_indexes: `
    CREATE INDEX IF NOT EXISTS idx_note_attachments_note ON note_attachments (note_id, position)
  `,

  note_links: `
    CREATE TABLE IF NOT EXISTS note_links (
      note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'activity')),
      entity_id   UUID NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (note_id, entity_type, entity_id)
    )
  `,

  note_links_indexes: `
    CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links (entity_type, entity_id)
  `,

  // The column check Postgres named note_links_entity_type_check, widened under the same name so
  // an older build starting against this database finds it and leaves it alone. Replaced only
  // while its definition does not know the check-in.
  note_links_more_targets: `
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'note_links_entity_type_check' AND pg_get_constraintdef(oid) LIKE '%''check_in''%'
      ) THEN
        ALTER TABLE note_links DROP CONSTRAINT IF EXISTS note_links_entity_type_check;
        ALTER TABLE note_links ADD CONSTRAINT note_links_entity_type_check
          CHECK (entity_type IN ('person', 'activity', 'meal', 'report', 'check_in'));
      END IF;
    END $$
  `,

  // entity_id has no foreign key (it targets several tables), so an activity removed for good takes
  // its links with it here, whichever path deletes it. Statement-level, so a source-wide delete
  // costs one statement rather than one per row.
  note_links_activity_delete_trigger: `
    CREATE OR REPLACE FUNCTION delete_note_links_of_deleted_activities() RETURNS TRIGGER AS $$
    BEGIN
      DELETE FROM note_links l
       USING deleted_activities d
       WHERE l.entity_type = 'activity' AND l.entity_id = d.id;
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql;

    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.triggers
         WHERE event_object_table = 'activities'
           AND trigger_name = 'activities_delete_note_links'
      ) THEN
        CREATE TRIGGER activities_delete_note_links
          AFTER DELETE ON activities
          REFERENCING OLD TABLE AS deleted_activities
          FOR EACH STATEMENT EXECUTE FUNCTION delete_note_links_of_deleted_activities();
      END IF;
    END $$
  `,

  // A link suggestion the user turned down for one journal entry, so it is not offered again.
  note_link_dismissals: `
    CREATE TABLE IF NOT EXISTS note_link_dismissals (
      note_id     UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      entity_id   UUID NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (note_id, entity_type, entity_id)
    )
  `,

  // The meals, reports and check-ins removed for good take their links with them, as activities
  // do above. A check-in goes for good when purged, when an answer replaces a skip, and when its
  // form is purged (the cascade fires this trigger too).
  note_links_target_delete_triggers: `
    CREATE OR REPLACE FUNCTION delete_note_links_of_deleted_targets() RETURNS TRIGGER AS $$
    BEGIN
      DELETE FROM note_links l
       USING deleted_targets d
       WHERE l.entity_type = TG_ARGV[0] AND l.entity_id = d.id;
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql;

    DO $$
    DECLARE
      target RECORD;
    BEGIN
      FOR target IN
        SELECT * FROM (VALUES ('meals', 'meal'), ('reports', 'report'), ('check_ins', 'check_in'))
          AS t(table_name, entity_type)
      LOOP
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.triggers
           WHERE event_object_table = target.table_name
             AND trigger_name = target.table_name || '_delete_note_links'
        ) THEN
          EXECUTE format(
            'CREATE TRIGGER %I AFTER DELETE ON %I REFERENCING OLD TABLE AS deleted_targets
               FOR EACH STATEMENT EXECUTE FUNCTION delete_note_links_of_deleted_targets(%L)',
            target.table_name || '_delete_note_links', target.table_name, target.entity_type);
        END IF;
      END LOOP;
    END $$
  `,

  note_templates: `
    CREATE TABLE IF NOT EXISTS note_templates (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name            TEXT NOT NULL,
      content         TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at      TIMESTAMPTZ
    )
  `,

  // OAuth tokens for third-party APIs
  oauth_tokens: `
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      provider        VARCHAR(50) NOT NULL,
      access_token    TEXT NOT NULL,
      refresh_token   TEXT,
      expires_at      TIMESTAMPTZ,
      scopes          VARCHAR[],
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT unique_provider UNIQUE (provider)
    )
  `,

  // The first refusal of the stored credential; updated_at moves with each daily retry.
  oauth_tokens_refused_at: `
    ALTER TABLE oauth_tokens ADD COLUMN IF NOT EXISTS refused_at TIMESTAMPTZ
  `,

  // Outbound sync queue - tracks changes to push to Health Connect
  outbound_sync_queue: `
    CREATE TABLE IF NOT EXISTS outbound_sync_queue (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      entity_type     VARCHAR(50) NOT NULL,
      entity_id       VARCHAR(255) NOT NULL,
      operation       VARCHAR(20) NOT NULL,
      hc_record_type  VARCHAR(100) NOT NULL,
      payload         JSONB NOT NULL,
      hc_record_id    VARCHAR(255),
      status          VARCHAR(20) NOT NULL DEFAULT 'pending',
      fail_count      INT NOT NULL DEFAULT 0,
      fail_reason     TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      synced_at       TIMESTAMPTZ
    )
  `,
  outbound_sync_queue_indexes: `
    CREATE INDEX IF NOT EXISTS idx_outbound_sync_queue_status ON outbound_sync_queue (status) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_outbound_sync_queue_entity ON outbound_sync_queue (entity_type, entity_id)
  `,

  // User-defined goals for tracking metrics (extracted from user_settings JSONB)
  goals: `
    CREATE TABLE IF NOT EXISTS goals (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      goal_type       VARCHAR(10) NOT NULL DEFAULT 'metric',
      metric          VARCHAR(50),
      min_value       DOUBLE PRECISION,
      max_value       DOUBLE PRECISION,
      time_window     VARCHAR(10) DEFAULT '7d',
      source_type     VARCHAR(30),
      pattern         TEXT,
      half_life_days  INTEGER,
      display_period  VARCHAR(10),
      aggregation     VARCHAR(10),
      activity_type   VARCHAR(100),
      measure         VARCHAR(20),
      filter_field    VARCHAR(100),
      filter_value    TEXT,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  goals_indexes: `
    CREATE INDEX IF NOT EXISTS idx_goals_metric ON goals (metric)
  `,

  // Whether each goal with a maximum was last seen over it, for `goal_out_of_range`
  goal_range_state: `
    CREATE TABLE IF NOT EXISTS goal_range_state (
      goal_id     UUID PRIMARY KEY,
      max_value   DOUBLE PRECISION NOT NULL,
      over_max    BOOLEAN NOT NULL,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Sync state tracking for incremental data pulls
  sync_state: `
    CREATE TABLE IF NOT EXISTS sync_state (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      provider        VARCHAR(50) NOT NULL,
      data_type       TEXT NOT NULL,
      last_sync_time  TIMESTAMPTZ,
      sync_start_date DATE,
      status          VARCHAR(20) DEFAULT 'idle',
      error_message   TEXT,
      retry_after     TIMESTAMPTZ,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT unique_sync_state UNIQUE (provider, data_type)
    )
  `,

  // How far a provider's one-off history import has come: the rules version it finished at, and where a resumable one
  // stopped (Oura's heart rate walks back from now).
  sync_state_history: `
    ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS history_version INTEGER;
    ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS history_cursor TIMESTAMPTZ
  `,

  sync_state_auth_failed_at: `ALTER TABLE sync_state ADD COLUMN IF NOT EXISTS auth_failed_at TIMESTAMPTZ`,

  // The Dropbox folder activity files are imported from, and the list_folder cursor of the last pass.
  dropbox_folder: `
    CREATE TABLE IF NOT EXISTS dropbox_folder (
      singleton    BOOLEAN PRIMARY KEY DEFAULT true,
      folder_path  TEXT NOT NULL DEFAULT '/Apps/WahooFitness',
      cursor       TEXT,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  dropbox_folder_account_email: `ALTER TABLE dropbox_folder ADD COLUMN IF NOT EXISTS account_email TEXT`,

  nextcloud_connection: `
    CREATE TABLE IF NOT EXISTS nextcloud_connection (
      singleton     BOOLEAN PRIMARY KEY DEFAULT true,
      server_url    TEXT NOT NULL,
      login_name    TEXT NOT NULL,
      user_id       TEXT NOT NULL,
      app_password  TEXT NOT NULL,
      connected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  nextcloud_login: `
    CREATE TABLE IF NOT EXISTS nextcloud_login (
      singleton      BOOLEAN PRIMARY KEY DEFAULT true,
      server_url     TEXT NOT NULL,
      poll_endpoint  TEXT NOT NULL,
      poll_token     TEXT NOT NULL,
      login_url      TEXT NOT NULL,
      started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  nextcloud_calendars: `
    CREATE TABLE IF NOT EXISTS nextcloud_calendars (
      href            TEXT PRIMARY KEY,
      name            TEXT NOT NULL UNIQUE,
      display_name    TEXT,
      color           TEXT,
      ctag            TEXT,
      last_synced_at  TIMESTAMPTZ,
      error           TEXT
    )
  `,

  nextcloud_files_folder: `
    CREATE TABLE IF NOT EXISTS nextcloud_files_folder (
      singleton    BOOLEAN PRIMARY KEY DEFAULT true,
      folder_path  TEXT NOT NULL,
      CHECK (singleton)
    )
  `,

  // Files and folders of that folder a sync pass handled, by path below the user's files; a folder's ends with /
  // and its seen_at is when everything in it was last listed.
  nextcloud_files_seen: `
    CREATE TABLE IF NOT EXISTS nextcloud_files_seen (
      path     TEXT PRIMARY KEY,
      etag     TEXT NOT NULL,
      seen_at  TIMESTAMPTZ NOT NULL
    )
  `,

  // Wahoo workouts a sync pass settled: imported, without a file (yet), or failed with its attempt count.
  wahoo_workouts: `
    CREATE TABLE IF NOT EXISTS wahoo_workouts (
      workout_id  BIGINT PRIMARY KEY,
      outcome     TEXT NOT NULL CHECK (outcome IN ('imported', 'no_file', 'failed')),
      attempts    INT NOT NULL DEFAULT 0,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // How far the Wahoo history listing got: the page the next pass goes on from, until the whole list was walked once.
  wahoo_history: `
    CREATE TABLE IF NOT EXISTS wahoo_history (
      singleton   BOOLEAN PRIMARY KEY DEFAULT true,
      next_page   INT NOT NULL DEFAULT 1,
      complete    BOOLEAN NOT NULL DEFAULT false,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  // The "productivity:" prefix can make a valid device name exceed the old VARCHAR(100).
  sync_state_device_names: `
    DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'sync_state'
           AND column_name = 'data_type' AND data_type = 'character varying'
      ) THEN
        ALTER TABLE sync_state ALTER COLUMN data_type TYPE TEXT;
      END IF;
    END $$
  `,

  // Uploaded icon images (stored as binary blobs)
  uploaded_icons: `
    CREATE TABLE IF NOT EXISTS uploaded_icons (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      content_type    VARCHAR(50) NOT NULL,
      data            BYTEA NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // User settings (HR zones, birth date, etc.)
  user_settings: `
    CREATE TABLE IF NOT EXISTS user_settings (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      settings        JSONB NOT NULL DEFAULT '{}',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Audit log for user-specific events (sync, auth, settings changes, etc.)
  audit_log: `
    CREATE TABLE IF NOT EXISTS audit_log (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      level           VARCHAR(10) NOT NULL DEFAULT 'info',
      category        VARCHAR(20) NOT NULL,
      message         TEXT NOT NULL,
      details         JSONB
    )
  `,

  audit_log_indexes: `
    CREATE INDEX IF NOT EXISTS idx_audit_log_timestamp ON audit_log (timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_log_category ON audit_log (category);
    CREATE INDEX IF NOT EXISTS idx_audit_log_level ON audit_log (level)
  `,

  // WebAuthn / passkey credentials registered by this user
  webauthn_credentials: `
    CREATE TABLE IF NOT EXISTS webauthn_credentials (
      credential_id   TEXT PRIMARY KEY,
      public_key      BYTEA NOT NULL,
      counter         BIGINT NOT NULL DEFAULT 0,
      transports      TEXT[] NOT NULL DEFAULT '{}',
      device_type     VARCHAR(20),
      backed_up       BOOLEAN NOT NULL DEFAULT false,
      nickname        VARCHAR(64),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at    TIMESTAMPTZ
    )
  `,

  webauthn_credentials_indexes: `
    CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_created ON webauthn_credentials (created_at DESC)
  `,
  // import_jobs and shared_food_items live in the central database, not
  // per-user — see services/central-{food-items,import-jobs}.ts.
}
