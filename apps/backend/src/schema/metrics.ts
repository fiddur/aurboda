export const metricsTables: Record<string, string> = {
  // Normalized time-series metrics for fast charting queries
  time_series: `
    CREATE TABLE IF NOT EXISTS time_series (
      time            TIMESTAMPTZ NOT NULL,
      metric          VARCHAR(50) NOT NULL,
      value           DOUBLE PRECISION NOT NULL,
      unit            VARCHAR(20) NOT NULL,
      source          VARCHAR(50) NOT NULL,
      deleted_at      TIMESTAMPTZ,
      PRIMARY KEY (time, metric, source)
    )
  `,
  time_series_indexes: `
    CREATE INDEX IF NOT EXISTS idx_time_series_metric_time ON time_series (metric, time DESC);
    CREATE INDEX IF NOT EXISTS idx_time_series_metric_source_time ON time_series (metric, source, time DESC)
  `,
  // When the stored value last changed — distinct from \`time\`, which is the
  // data point's own timestamp. Daily aggregates (steps, distance, …) keep one
  // row per day stamped at local midnight and are rewritten in place all day,
  // so \`time\` never says when the number moved. Added without a default and
  // only then given one: ADD COLUMN ... DEFAULT NOW() would stamp every
  // historic row with the migration time, which is not when its value changed.
  // Pre-existing rows stay NULL ("unknown"); readers fall back to \`time\`.
  time_series_updated_at: `
    ALTER TABLE time_series ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
    ALTER TABLE time_series ALTER COLUMN updated_at SET DEFAULT NOW()
  `,
  // Where each provider's daily total of a date is stored, so a re-send of the date at another instant (another
  // time zone) replaces its row rather than adding a second one to the day.
  daily_total_days: `
    CREATE TABLE IF NOT EXISTS daily_total_days (
      source  VARCHAR(50) NOT NULL,
      metric  VARCHAR(50) NOT NULL,
      date    DATE NOT NULL,
      time    TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (source, metric, date)
    )
  `,

  // User-defined custom metric types (extracted from user_settings JSONB)
  custom_metrics: `
    CREATE TABLE IF NOT EXISTS custom_metrics (
      id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name                     VARCHAR(100) NOT NULL UNIQUE,
      unit                     VARCHAR(30) NOT NULL,
      description              TEXT,
      min_value                DOUBLE PRECISION,
      max_value                DOUBLE PRECISION,
      include_in_daily_summary BOOLEAN NOT NULL DEFAULT FALSE,
      aggregation              VARCHAR(10) NOT NULL DEFAULT 'avg',
      better                   VARCHAR(10) NOT NULL DEFAULT 'neutral',
      created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  custom_metrics_indexes: `
    CREATE INDEX IF NOT EXISTS idx_custom_metrics_name ON custom_metrics (name)
  `,

  derived_metric_state: `
    CREATE TABLE IF NOT EXISTS derived_metric_state (
      name        VARCHAR(50) PRIMARY KEY,
      stamp       TEXT NOT NULL,
      computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Raw data sink - stores all incoming data in original form
  raw_records: `
    CREATE TABLE IF NOT EXISTS raw_records (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source          VARCHAR(50) NOT NULL,
      record_type     VARCHAR(100) NOT NULL,
      external_id     VARCHAR(255),
      recorded_at     TIMESTAMPTZ NOT NULL,
      received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      data            JSONB NOT NULL,
      CONSTRAINT unique_source_record UNIQUE (source, record_type, external_id)
    )
  `,
  raw_records_indexes: `
    CREATE INDEX IF NOT EXISTS idx_raw_records_source_time ON raw_records (source, recorded_at);
    CREATE INDEX IF NOT EXISTS idx_raw_records_type_time ON raw_records (record_type, recorded_at);
    CREATE INDEX IF NOT EXISTS idx_raw_records_data ON raw_records USING GIN (data)
  `,
  // When the record first arrived, which no later copy of it changes: received_at moves with every one. Given its
  // default separately for the reason time_series_updated_at is; a row from before the column stays NULL.
  raw_records_first_received_at: `
    ALTER TABLE raw_records ADD COLUMN IF NOT EXISTS first_received_at TIMESTAMPTZ;
    ALTER TABLE raw_records ALTER COLUMN first_received_at SET DEFAULT NOW()
  `,
  // On its own, since a statement here is one transaction: the ALTER TABLE locks out reads until it is over.
  raw_records_first_received_index: `
    CREATE INDEX IF NOT EXISTS idx_raw_records_source_first_received
      ON raw_records (source, first_received_at) WHERE first_received_at IS NOT NULL
  `,

  // The kind (music, spoken, video) the user set for an artist; artist_key is the folded trimmed name
  media_artist_kinds: `
    CREATE TABLE IF NOT EXISTS media_artist_kinds (
      artist_key  TEXT PRIMARY KEY,
      artist      TEXT NOT NULL,
      kind        VARCHAR(20) NOT NULL,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // NOT VALID: a row already stored with an unknown kind stays (the read side drops it) rather than
  // failing the startup that adds the check. Widening it to a new kind means replacing it under the
  // same name, as note_links_more_targets does.
  media_artist_kinds_kind_check: `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_artist_kinds_kind_check') THEN
        ALTER TABLE media_artist_kinds ADD CONSTRAINT media_artist_kinds_kind_check
          CHECK (kind IN ('music', 'spoken', 'video')) NOT VALID;
      END IF;
    END $$
  `,

  // Where each Health Bridge stream sample (kept as no raw record) was written, so its deletion finds the point
  health_bridge_stream_samples: `
    CREATE TABLE IF NOT EXISTS health_bridge_stream_samples (
      external_id TEXT PRIMARY KEY,
      metric      TEXT NOT NULL,
      time        TIMESTAMPTZ NOT NULL
    )
  `,
}
