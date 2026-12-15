export const testRunsTables: Record<string, string> = {
  test_runs: `
    CREATE TABLE IF NOT EXISTS test_runs (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      protocol    TEXT NOT NULL,
      input       TEXT NOT NULL,
      started_at  TIMESTAMPTZ NOT NULL,
      finished_at TIMESTAMPTZ NOT NULL,
      summary     JSONB NOT NULL,
      trials      JSONB NOT NULL,
      deleted_at  TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  test_runs_indexes: `
    CREATE INDEX IF NOT EXISTS idx_test_runs_protocol_started ON test_runs (protocol, started_at DESC)
  `,
}
