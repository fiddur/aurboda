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
  // The original event owns the duration. Project its boundaries into disjoint intervals
  // for category totals, keeping uncovered time under the original app/title rule.
  productivity_intervals: `
    CREATE OR REPLACE VIEW productivity_intervals AS
    SELECT p.id, p.source, p.activity, p.category, p.productivity, p.is_mobile, p.device_name,
           p.deleted_at, p.title, p.resolved_category, p.start_time, p.end_time, p.duration_sec, false AS browser_interval
      FROM productivity p
     WHERE COALESCE(jsonb_array_length(p.browser_segments), 0) = 0
    UNION ALL
    SELECT p.id, p.source, p.activity, p.category, p.productivity, p.is_mobile, p.device_name,
           p.deleted_at, COALESCE(s.detail->>'title', p.title),
           CASE WHEN s.detail IS NULL THEN p.resolved_category
                WHEN s.detail ? 'resolved_category' THEN ARRAY(SELECT jsonb_array_elements_text(s.detail->'resolved_category'))
           END,
           p.start_time + s.lo * INTERVAL '1 second', p.start_time + s.hi * INTERVAL '1 second', s.hi - s.lo, true AS browser_interval
      FROM productivity p
      CROSS JOIN LATERAL (
        WITH tabs AS (
          SELECT entry AS detail, LEAST(p.duration_sec, ROUND((entry->>'offset_sec')::numeric)::int) AS lo,
                 LEAST(p.duration_sec, ROUND((entry->>'offset_sec')::numeric + (entry->>'duration_sec')::numeric)::int) AS hi
            FROM jsonb_array_elements(p.browser_segments) entry
        ), bounds AS (
          SELECT 0 AS edge UNION SELECT p.duration_sec UNION SELECT lo FROM tabs UNION SELECT hi FROM tabs
        ), intervals AS (
          SELECT edge AS lo, lead(edge) OVER (ORDER BY edge) AS hi FROM bounds
        )
        SELECT i.lo, i.hi, t.detail FROM intervals i LEFT JOIN tabs t ON i.lo >= t.lo AND i.lo < t.hi
         WHERE i.hi > i.lo
      ) s
     WHERE jsonb_array_length(p.browser_segments) > 0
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
