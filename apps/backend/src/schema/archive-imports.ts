/** Imports of another service's data export (`/archive-imports`): one run per import, one item per entry. */
export const archiveImportsTables: Record<string, string> = {
  archive_import_runs: `
    CREATE TABLE IF NOT EXISTS archive_import_runs (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source        VARCHAR(50) NOT NULL,
      status        VARCHAR(20) NOT NULL DEFAULT 'open',
      warnings      JSONB NOT NULL DEFAULT '[]',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at  TIMESTAMPTZ
    )
  `,
  archive_import_runs_indexes: `
    CREATE INDEX IF NOT EXISTS idx_archive_import_runs_source ON archive_import_runs (source, created_at DESC)
  `,
  archive_import_items: `
    CREATE TABLE IF NOT EXISTS archive_import_items (
      run_id        UUID NOT NULL REFERENCES archive_import_runs(id) ON DELETE CASCADE,
      item_key      TEXT NOT NULL,
      data          JSONB,
      outcome       VARCHAR(20) NOT NULL,
      message       TEXT,
      activity_id   UUID,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (run_id, item_key)
    )
  `,
  archive_import_items_indexes: `
    CREATE INDEX IF NOT EXISTS idx_archive_import_items_outcome ON archive_import_items (run_id, outcome)
  `,
}
