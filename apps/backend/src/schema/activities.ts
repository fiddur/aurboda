import {
  catalogSchemaFor,
  previousStrengthTrainingDataSchemas,
  strengthTrainingDataSchema,
} from './builtin-data-schemas.ts'

export const activitiesTables: Record<string, string> = {
  // Unified activities table (covers all time-ranged events: sleep, exercise, tags, calendar, etc.)
  activities: `
    CREATE TABLE IF NOT EXISTS activities (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source          VARCHAR(50) NOT NULL,
      external_id     VARCHAR(255),
      activity_type   VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
      start_time      TIMESTAMPTZ NOT NULL,
      end_time        TIMESTAMPTZ,
      title           VARCHAR(255),
      data            JSONB,
      deleted_at      TIMESTAMPTZ,
      superseded_by   UUID REFERENCES activities(id) ON DELETE SET NULL,
      -- When the row was INGESTED (not when the activity happened) — gates the
      -- auto-share rules' "new arrivals only" guarantee (#903). Pre-existing
      -- rows default to the migration moment, which necessarily predates any
      -- rule enable (the feature ships with this column).
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Additive ingest timestamp for activities tables created before #903 (idempotent).
  activities_created_at: `
    ALTER TABLE activities ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  `,

  // When the row last CHANGED; NULL for a row untouched since ingest, so a
  // row's change time is COALESCE(updated_at, created_at). The WHEN guard keeps
  // an identical re-upsert from counting as a change. Drives re-federating a
  // shared activity's posts after it changes. clock_timestamp(), not NOW(): a
  // row touched late in a long sync transaction must compare as newer than a
  // post created earlier in that same transaction.
  activities_updated_at: `
    ALTER TABLE activities ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

    CREATE OR REPLACE FUNCTION touch_activity_updated_at() RETURNS TRIGGER AS $$
    BEGIN
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.triggers
         WHERE event_object_table = 'activities'
           AND trigger_name = 'activities_touch_updated_at'
      ) THEN
        CREATE TRIGGER activities_touch_updated_at
          BEFORE UPDATE ON activities
          FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW)
          EXECUTE FUNCTION touch_activity_updated_at();
      END IF;
    END $$
  `,

  activities_indexes: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_ext_id ON activities (source, external_id) WHERE external_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_type_time ON activities (source, activity_type, start_time) WHERE external_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_activities_time_range ON activities (start_time, end_time);
    CREATE INDEX IF NOT EXISTS idx_activities_not_deleted ON activities (activity_type, start_time DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_activities_not_superseded ON activities (activity_type, start_time DESC) WHERE deleted_at IS NULL AND superseded_by IS NULL;
    CREATE INDEX IF NOT EXISTS idx_activities_superseded_by ON activities (superseded_by) WHERE superseded_by IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_activities_category_path_start ON activities ((data->>'category_path') text_pattern_ops, start_time)
      WHERE deleted_at IS NULL AND superseded_by IS NULL AND end_time IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_activities_aw_without_device ON activities (id)
      WHERE source = 'activitywatch' AND external_id IS NOT NULL
        AND data ? 'category_path' AND NOT (data ? 'device_name')
  `,

  // Many-to-many: an aurboda override can target multiple synced rows (the
  // common case post-cross-source merge — Garmin + Strava + Health Connect
  // all reporting the same physical session). Each target may be overridden
  // by at most one override (UNIQUE on target_id), preventing the
  // ambiguous "which override wins for this source" case at merge time.
  // Both sides cascade-delete: removing a target unlinks it from its
  // override; removing an override removes all its target links.
  activity_override_targets: `
    CREATE TABLE IF NOT EXISTS activity_override_targets (
      override_id UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      target_id   UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      PRIMARY KEY (override_id, target_id)
    )
  `,
  activity_override_targets_indexes: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_aot_unique_target ON activity_override_targets (target_id);
    CREATE INDEX IF NOT EXISTS idx_aot_override ON activity_override_targets (override_id)
  `,

  // Restore the old "delete override when its target is deleted" cascade
  // semantics under the join-table model: when an override's LAST target
  // row is removed, also remove the override activity itself. Multi-target
  // overrides survive the loss of any single target — the override row
  // stays until every target is gone.
  activity_override_targets_trigger: `
    CREATE OR REPLACE FUNCTION delete_orphan_override() RETURNS TRIGGER AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM activity_override_targets WHERE override_id = OLD.override_id
      ) THEN
        DELETE FROM activities WHERE id = OLD.override_id;
      END IF;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;

    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.triggers
         WHERE event_object_table = 'activity_override_targets'
           AND trigger_name = 'aot_delete_orphan_override'
      ) THEN
        CREATE TRIGGER aot_delete_orphan_override
          AFTER DELETE ON activity_override_targets
          FOR EACH ROW EXECUTE FUNCTION delete_orphan_override();
      END IF;
    END $$
  `,

  activity_type_definitions: `
    CREATE TABLE IF NOT EXISTS activity_type_definitions (
      name              VARCHAR(100) PRIMARY KEY,
      display_name      VARCHAR(255) NOT NULL,
      display_category  VARCHAR(50) NOT NULL DEFAULT 'other',
      color             VARCHAR(7) NOT NULL DEFAULT '#6b7280',
      icon              TEXT,
      aliases           TEXT[] NOT NULL DEFAULT '{}',
      health_connect_record_type VARCHAR(100),
      health_connect_exercise_type INTEGER,
      is_builtin        BOOLEAN NOT NULL DEFAULT false,
      show_on_timeline  BOOLEAN NOT NULL DEFAULT true,
      data_schema       JSONB,
      parent_type       VARCHAR(100) REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  activity_type_definitions_timers: `
    ALTER TABLE activity_type_definitions ADD COLUMN IF NOT EXISTS timers JSONB NOT NULL DEFAULT '[]'
  `,
  activity_type_definitions_indexes: `
    CREATE INDEX IF NOT EXISTS idx_atd_aliases ON activity_type_definitions USING GIN (aliases);
    CREATE INDEX IF NOT EXISTS idx_atd_parent ON activity_type_definitions (parent_type)
  `,
  activity_type_definitions_seed: `
    INSERT INTO activity_type_definitions (name, display_name, display_category, color, is_builtin, health_connect_record_type, health_connect_exercise_type) VALUES
      ('sleep', 'Sleep', 'sleep_rest', '#3b82f6', true, 'SleepSessionRecord', NULL),
      ('exercise', 'Exercise', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', NULL),
      ('meditation', 'Meditation', 'meditation', '#a855f7', true, NULL, NULL),
      ('nap', 'Nap', 'sleep_rest', '#60a5fa', true, 'SleepSessionRecord', NULL),
      ('rest', 'Rest', 'sleep_rest', '#86efac', true, NULL, NULL),
      ('calendar_event', 'Calendar Event', 'other', '#f59e0b', true, NULL, NULL),
      ('badminton', 'Badminton', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 2),
      ('baseball', 'Baseball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 4),
      ('basketball', 'Basketball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 5),
      ('biking', 'Biking', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 8),
      ('biking_stationary', 'Biking Stationary', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 9),
      ('boot_camp', 'Boot Camp', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 10),
      ('boxing', 'Boxing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 11),
      ('calisthenics', 'Calisthenics', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 13),
      ('cricket', 'Cricket', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 14),
      ('dancing', 'Dancing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 16),
      ('elliptical', 'Elliptical', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 25),
      ('exercise_class', 'Exercise Class', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 26),
      ('fencing', 'Fencing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 27),
      ('football_american', 'Football American', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 28),
      ('football_australian', 'Football Australian', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 29),
      ('frisbee_disc', 'Frisbee Disc', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 31),
      ('golf', 'Golf', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 32),
      ('guided_breathing', 'Breathwork', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 33),
      ('gymnastics', 'Gymnastics', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 34),
      ('handball', 'Handball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 35),
      ('high_intensity_interval_training', 'High Intensity Interval Training', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 36),
      ('hiking', 'Hiking', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 37),
      ('ice_hockey', 'Ice Hockey', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 38),
      ('ice_skating', 'Ice Skating', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 39),
      ('jump_rope', 'Jump Rope', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 41),
      ('martial_arts', 'Martial Arts', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 44),
      ('other_workout', 'Other Workout', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 0),
      ('paddling', 'Paddling', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 46),
      ('paragliding', 'Paragliding', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 47),
      ('pilates', 'Pilates', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 48),
      ('racquetball', 'Racquetball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 50),
      ('rock_climbing', 'Rock Climbing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 51),
      ('roller_hockey', 'Roller Hockey', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 52),
      ('rowing', 'Rowing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 53),
      ('rowing_machine', 'Rowing Machine', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 54),
      ('rugby', 'Rugby', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 55),
      ('running', 'Running', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 56),
      ('running_treadmill', 'Running Treadmill', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 57),
      ('sailing', 'Sailing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 58),
      ('scuba_diving', 'Scuba Diving', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 59),
      ('skating', 'Skating', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 60),
      ('skiing', 'Skiing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 61),
      ('snowboarding', 'Snowboarding', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 62),
      ('snowshoeing', 'Snowshoeing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 63),
      ('soccer', 'Soccer', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 64),
      ('softball', 'Softball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 65),
      ('squash', 'Squash', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 66),
      ('stair_climbing', 'Stair Climbing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 68),
      ('stair_climbing_machine', 'Stair Climbing Machine', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 69),
      ('strength_training', 'Strength Training', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 70),
      ('stretching', 'Stretching', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 71),
      ('surfing', 'Surfing', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 72),
      ('swimming_open_water', 'Swimming Open Water', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 73),
      ('swimming_pool', 'Swimming Pool', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 74),
      ('table_tennis', 'Table Tennis', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 75),
      ('tennis', 'Tennis', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 76),
      ('volleyball', 'Volleyball', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 78),
      ('walking', 'Walking', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 79),
      ('water_polo', 'Water Polo', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 80),
      ('weightlifting', 'Weightlifting', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 81),
      ('wheelchair', 'Wheelchair', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 82),
      ('yoga', 'Yoga', 'exercise', '#22c55e', true, 'ExerciseSessionRecord', 83)
    ON CONFLICT (name) DO NOTHING;
    UPDATE activity_type_definitions
       SET data_schema = $json$${JSON.stringify(strengthTrainingDataSchema)}$json$::jsonb
     WHERE name = 'strength_training' AND is_builtin = true AND data_schema IS NULL;
    ${previousStrengthTrainingDataSchemas
      .map(
        (previous) => `UPDATE activity_type_definitions
       SET data_schema = $json$${JSON.stringify(strengthTrainingDataSchema)}$json$::jsonb
     WHERE name = 'strength_training' AND is_builtin = true
       AND data_schema = $json$${JSON.stringify(previous)}$json$::jsonb;`,
      )
      .join('\n    ')}
    UPDATE activity_type_definitions
       SET data_schema = $json$${JSON.stringify(catalogSchemaFor('meditation'))}$json$::jsonb
     WHERE name = 'meditation' AND is_builtin = true AND data_schema IS NULL;
    UPDATE activity_type_definitions
       SET data_schema = $json$${JSON.stringify(catalogSchemaFor('guided_breathing'))}$json$::jsonb
     WHERE name = 'guided_breathing' AND is_builtin = true AND data_schema IS NULL;
    UPDATE activity_type_definitions
       SET display_name = 'Breathwork'
     WHERE name = 'guided_breathing' AND is_builtin = true AND display_name = 'Guided Breathing';
    -- Seed the built-in hierarchy: exercise subtypes → 'exercise', nap/rest → 'sleep'.
    UPDATE activity_type_definitions
       SET parent_type = 'exercise'
     WHERE is_builtin = true
       AND display_category = 'exercise'
       AND name != 'exercise'
       AND parent_type IS NULL;
    UPDATE activity_type_definitions
       SET parent_type = 'sleep'
     WHERE is_builtin = true
       AND name IN ('nap', 'rest')
       AND parent_type IS NULL;
    -- music_scrobble type: point-in-time activity for a Last.fm scrobble.
    -- show_on_timeline=false because scrobbles are rendered on the dedicated
    -- music staff track, not the main activity lane.
    INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema) VALUES
      ('music_scrobble', 'Music Scrobble', 'other', '#ec4899', '🎵', true, false, $json$
        {"fields":[
          {"name":"artist","type":"string","required":true,"show_in_summary":true,"is_categorical":true},
          {"name":"track","type":"string","required":true,"show_in_summary":true},
          {"name":"album","type":"string","required":false}
        ]}
      $json$::jsonb)
    ON CONFLICT (name) DO NOTHING;
    -- screentime type: time-span activity for merged categorized screen time.
    -- show_on_timeline=false because screentime is rendered on its own
    -- dedicated track, not the main activity lane. category_path is stored
    -- as joined string so chart breakdowns by the field just work.
    INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema) VALUES
      ('screentime', 'Screen Time', 'productivity', '#64748b', '💻', true, false, $json$
        {"fields":[
          {"name":"category_path","type":"string","required":true,"show_in_summary":true,"is_categorical":true},
          {"name":"score","type":"number","required":false,"show_in_summary":true,"unit":""}
        ]}
      $json$::jsonb)
    ON CONFLICT (name) DO NOTHING;
    -- location_visit type: time-span activity for a visit to an opted-in
    -- named location. Rendered on the dedicated location track (show_on_timeline=false).
    INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, is_builtin, show_on_timeline, data_schema) VALUES
      ('location_visit', 'Location Visit', 'travel', '#0ea5e9', '📍', true, false, $json$
        {"fields":[
          {"name":"location_name","type":"string","required":true,"show_in_summary":true,"is_categorical":true},
          {"name":"lat","type":"number","required":false},
          {"name":"lon","type":"number","required":false}
        ]}
      $json$::jsonb)
    ON CONFLICT (name) DO NOTHING
  `,

  // Deduction rules — automatically create activities from data conditions
  deduction_rules: `
    CREATE TABLE IF NOT EXISTS deduction_rules (
      id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name                  VARCHAR(255) NOT NULL,
      enabled               BOOLEAN NOT NULL DEFAULT true,
      priority              INTEGER NOT NULL DEFAULT 0,
      conditions            JSONB NOT NULL,
      output_activity_type  VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
      output_title          VARCHAR(255),
      merge_gap_seconds     INTEGER,
      mode                  VARCHAR(10) NOT NULL DEFAULT 'create',
      output_data           JSONB,
      output_media_field    JSONB,
      output_title_field    TEXT,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  deduction_rules_output_category: `
    ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS output_category VARCHAR(64)
  `,
  deduction_rules_output_people: `
    ALTER TABLE deduction_rules ADD COLUMN IF NOT EXISTS output_people UUID[]
  `,
  deduction_rules_indexes: `
    CREATE INDEX IF NOT EXISTS idx_deduction_rules_enabled ON deduction_rules (enabled, priority) WHERE enabled = true
  `,

  // Deduction rule run audit log
  deduction_rule_runs: `
    CREATE TABLE IF NOT EXISTS deduction_rule_runs (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      rule_id           UUID NOT NULL REFERENCES deduction_rules(id) ON DELETE CASCADE,
      evaluated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      window_start      TIMESTAMPTZ NOT NULL,
      window_end        TIMESTAMPTZ NOT NULL,
      activities_created INTEGER NOT NULL DEFAULT 0,
      duration_ms       INTEGER
    )
  `,
  deduction_rule_runs_indexes: `
    CREATE INDEX IF NOT EXISTS idx_deduction_rule_runs_rule ON deduction_rule_runs (rule_id, evaluated_at DESC)
  `,

  // Legacy table — kept for migration only, no new data written
  tag_definitions: `
    CREATE TABLE IF NOT EXISTS tag_definitions (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name            VARCHAR(100) NOT NULL,
      icon            TEXT,
      show_on_timeline BOOLEAN NOT NULL DEFAULT true,
      aliases         TEXT[] NOT NULL DEFAULT '{}',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  tag_definitions_indexes: `
    CREATE INDEX IF NOT EXISTS idx_tag_definitions_aliases ON tag_definitions USING GIN (aliases);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tag_definitions_name ON tag_definitions (lower(name))
  `,

  // Legacy table — kept for migration only, no new data written
  tags: `
    CREATE TABLE IF NOT EXISTS tags (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source          VARCHAR(50) NOT NULL,
      external_id     VARCHAR(255),
      tag             VARCHAR(100) NOT NULL,
      tag_key         VARCHAR(255),
      tag_definition_id UUID REFERENCES tag_definitions(id),
      start_time      TIMESTAMPTZ NOT NULL,
      end_time        TIMESTAMPTZ,
      deleted_at      TIMESTAMPTZ,
      CONSTRAINT unique_tag UNIQUE (source, external_id)
    )
  `,
  tags_indexes: `
    CREATE INDEX IF NOT EXISTS idx_tags_time ON tags (start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_tags_tag_time ON tags (tag, start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_tags_tag_key ON tags (tag_key) WHERE tag_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_tags_not_deleted ON tags (start_time DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_tags_definition_id ON tags (tag_definition_id) WHERE tag_definition_id IS NOT NULL
  `,

  item_value_aliases: `
    CREATE TABLE IF NOT EXISTS item_value_aliases (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field      VARCHAR(200) NOT NULL,
      alias      TEXT NOT NULL,
      value      TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  item_value_aliases_updated_at: `
    ALTER TABLE item_value_aliases ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  `,
  item_value_aliases_indexes: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_item_value_aliases_field_alias ON item_value_aliases (field, lower(btrim(alias)))
  `,

  item_value_identities: `
    CREATE TABLE IF NOT EXISTS item_value_identities (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field       VARCHAR(200) NOT NULL,
      value       TEXT NOT NULL,
      catalog_key TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  item_value_identities_indexes: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_item_value_identities_field_value ON item_value_identities (field, lower(btrim(value)))
  `,

  exercise_timers: `
    CREATE TABLE IF NOT EXISTS exercise_timers (
      exercise   TEXT PRIMARY KEY,
      timer      JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  exercise_timers_indexes: `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exercise_timers_exercise ON exercise_timers (lower(btrim(exercise)))
  `,

  strength_plans: `
    CREATE TABLE IF NOT EXISTS strength_plans (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name        TEXT NOT NULL,
      planned_for DATE,
      note        TEXT,
      sets        JSONB NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  strength_plans_indexes: `
    CREATE INDEX IF NOT EXISTS idx_activities_plan_id ON activities ((data->>'plan_id')) WHERE data ? 'plan_id'
  `,

  training_instructions: `
    CREATE TABLE IF NOT EXISTS training_instructions (
      singleton  BOOLEAN PRIMARY KEY DEFAULT true,
      text       TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  scorecards: `
    CREATE TABLE IF NOT EXISTS scorecards (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name       TEXT NOT NULL,
      areas      JSONB NOT NULL,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  scorecards_reminded: `
    ALTER TABLE scorecards ADD COLUMN IF NOT EXISTS reminded JSONB NOT NULL DEFAULT '{}'
  `,
}
