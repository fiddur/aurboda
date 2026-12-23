/**
 * An item's `data.start_ms` when it is a number. The guard keeps the cast from failing on other data; the index
 * below and the query that matches files to items by their start both use exactly this expression.
 */
export const archiveImportItemHasStartMs = `jsonb_typeof(data -> 'start_ms') = 'number'`
export const archiveImportItemStartMs = `CASE WHEN ${archiveImportItemHasStartMs} THEN (data ->> 'start_ms')::numeric END`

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
  // A run abandons only open runs of its own origin, so a Dropbox pass and a manual upload never end each other's.
  archive_import_runs_origin: `
    ALTER TABLE archive_import_runs ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual'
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
    CREATE INDEX IF NOT EXISTS idx_archive_import_items_outcome ON archive_import_items (run_id, outcome);
    CREATE INDEX IF NOT EXISTS idx_archive_import_items_start_ms ON archive_import_items
      (run_id, (${archiveImportItemStartMs}))
      WHERE ${archiveImportItemHasStartMs}
  `,
}
