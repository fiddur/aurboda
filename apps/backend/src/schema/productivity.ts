export const productivityTables: Record<string, string> = {
  // Productivity data (RescueTime, ActivityWatch, etc.)
  productivity: `
    CREATE TABLE IF NOT EXISTS productivity (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source          VARCHAR(50) NOT NULL DEFAULT 'rescuetime',
      start_time      TIMESTAMPTZ NOT NULL,
      end_time        TIMESTAMPTZ NOT NULL,
      activity        VARCHAR(255) NOT NULL,
      title           TEXT,
      browser_segments JSONB,
      category        VARCHAR(100),
      productivity    SMALLINT,
      duration_sec    INTEGER NOT NULL,
      is_mobile       BOOLEAN DEFAULT FALSE,
      device_name     VARCHAR(100) NOT NULL DEFAULT '',
      resolved_category TEXT[],
      deleted_at      TIMESTAMPTZ,
      CONSTRAINT unique_productivity UNIQUE (source, start_time, activity, device_name)
    )
  `,
  // Derived from each record's browser_segments and the category rules: the parts of one record
  // categorized on their own, covering its whole duration.
  productivity_segments: `
    CREATE TABLE IF NOT EXISTS productivity_segments (
      productivity_id   UUID NOT NULL REFERENCES productivity(id) ON DELETE CASCADE,
      start_time        TIMESTAMPTZ NOT NULL,
      end_time          TIMESTAMPTZ NOT NULL,
      duration_sec      INTEGER NOT NULL,
      title             TEXT,
      context           TEXT,
      resolved_category TEXT[],
      PRIMARY KEY (productivity_id, start_time)
    )
  `,
  productivity_segments_indexes: `
    CREATE INDEX IF NOT EXISTS idx_productivity_segments_time ON productivity_segments (start_time)
  `,
  productivity_intervals: `
    CREATE OR REPLACE VIEW productivity_intervals AS
    SELECT p.id, p.source, p.activity, p.category, p.productivity, p.is_mobile, p.device_name, p.deleted_at,
           p.title, NULL::text AS context, p.resolved_category, p.start_time, p.end_time, p.duration_sec,
           false AS is_segment
      FROM productivity p
     WHERE NOT EXISTS (SELECT 1 FROM productivity_segments s WHERE s.productivity_id = p.id)
    UNION ALL
    SELECT p.id, p.source, p.activity, p.category, p.productivity, p.is_mobile, p.device_name, p.deleted_at,
           s.title, s.context, s.resolved_category, s.start_time, s.end_time, s.duration_sec, true
      FROM productivity_segments s JOIN productivity p ON p.id = s.productivity_id
  `,
  productivity_indexes: `
    CREATE INDEX IF NOT EXISTS idx_aw_device_time ON productivity (device_name, start_time)
      WHERE source = 'activitywatch' AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_productivity_time ON productivity (start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_productivity_category ON productivity (category, start_time DESC);
    CREATE INDEX IF NOT EXISTS idx_productivity_not_deleted ON productivity (start_time DESC) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_productivity_resolved_category ON productivity (resolved_category) WHERE resolved_category IS NOT NULL
  `,

  // Screentime category rules for categorizing productivity records.
  // activity_type_name points to the linked activity_type_definitions row;
  // it is set once on first sync and never auto-changed (renames/moves don't
  // touch it). Multiple categories may share a single activity_type_name —
  // either because they have the same leaf slug (Sport > Tennis and Hobby >
  // Tennis both → `tennis`) or because they converge onto a pre-existing
  // non-builtin type. Hence the column is intentionally NOT unique; only a
  // plain (non-unique) index supports lookup.
  screentime_categories: `
    CREATE TABLE IF NOT EXISTS screentime_categories (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name            TEXT[] NOT NULL,
      rule_type       VARCHAR(20) NOT NULL DEFAULT 'none',
      rule_regex      TEXT,
      ignore_case     BOOLEAN DEFAULT TRUE,
      color           VARCHAR(20),
      score           SMALLINT,
      exclude_from_screentime BOOLEAN DEFAULT FALSE,
      sort_order      INTEGER DEFAULT 0,
      activity_type_name VARCHAR(100),
      -- True when this category created its activity_type_definitions row,
      -- false when it converged onto a pre-existing one. Drives whether a
      -- category move propagates parent_type to the shared type def.
      category_owns_type BOOLEAN NOT NULL DEFAULT FALSE,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  screentime_categories_indexes: `
    CREATE INDEX IF NOT EXISTS idx_screentime_categories_name ON screentime_categories USING GIN (name);
    CREATE INDEX IF NOT EXISTS idx_screentime_categories_activity_type_name
      ON screentime_categories (activity_type_name) WHERE activity_type_name IS NOT NULL
  `,
}
