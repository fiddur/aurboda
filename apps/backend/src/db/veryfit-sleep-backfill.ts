import type { Queryable } from './pool.ts'

import { metricUnits } from '../schema.ts'
import { applyVeryFitSleepNotes } from '../services/veryfit-sleep-notes.ts'

interface CandidateRow {
  id: string
  data: Record<string, unknown> | null
  end_time: Date | null
  note_id: string | null
  text: string
}

/**
 * Re-parses VeryFit sleep results stored as Health Connect notes before ingest parsed them (#2229):
 * the activity gets the parsed data, the wake-up instant a `sleep_score` point, and the synced note
 * is cut to its leftover text or deleted (unless it has replies, attachments, links or revisions). Idempotent. Returns the activities
 * whose data or note changed. Writes the point itself, as `insertTimeSeries` does: its module
 * imports `connection.ts`, which runs this, and `import/no-cycle` forbids the loop.
 */
export const backfillVeryFitSleepNotes = async (db: Queryable): Promise<number> => {
  const candidates = await db.query<CandidateRow>(
    `SELECT a.id, a.data, a.end_time, n.id AS note_id, COALESCE(n.content, a.data->>'notes') AS text
       FROM activities a
       LEFT JOIN notes n
         ON n.entity_type = 'activity' AND n.entity_id = a.id::text
        AND n.source = 'health_connect' AND n.deleted_at IS NULL
      WHERE a.activity_type = 'sleep' AND a.deleted_at IS NULL AND a.source = 'health_connect'
        AND COALESCE(n.content, a.data->>'notes') ILIKE '%score%'`,
  )
  let changed = 0
  for (const row of candidates.rows) {
    const veryfit = applyVeryFitSleepNotes(row.data ?? {}, row.text)
    if (!veryfit) continue
    const updated = await db.query(
      `UPDATE activities SET data = $1::jsonb WHERE id = $2 AND data IS DISTINCT FROM $1::jsonb`,
      [veryfit.data, row.id],
    )
    let touched = (updated.rowCount ?? 0) > 0
    if (row.end_time) {
      await db.query(
        `INSERT INTO time_series (time, metric, value, unit, source)
         VALUES ($1, 'sleep_score', $2, $3, 'health_connect')
         ON CONFLICT (time, metric, source) DO UPDATE SET
           value = EXCLUDED.value,
           updated_at = CASE
             WHEN time_series.value IS DISTINCT FROM EXCLUDED.value THEN NOW()
             ELSE time_series.updated_at
           END
         WHERE time_series.deleted_at IS NULL`,
        [row.end_time, veryfit.score, metricUnits.sleep_score],
      )
    }
    if (row.note_id) {
      const note = veryfit.notes
        ? await db.query(
            `UPDATE notes SET content = $1, updated_at = NOW() WHERE id = $2 AND content <> $1`,
            [veryfit.notes, row.note_id],
          )
        : await db.query(
            `DELETE FROM notes n
              WHERE n.id = $1
                AND NOT EXISTS (SELECT 1 FROM note_attachments a WHERE a.note_id = n.id)
                AND NOT EXISTS (SELECT 1 FROM note_links l WHERE l.note_id = n.id)
                AND NOT EXISTS (SELECT 1 FROM note_revisions v WHERE v.note_id = n.id)
                AND NOT EXISTS (SELECT 1 FROM notes r WHERE r.entity_type = 'note' AND r.entity_id = n.id::text)`,
            [row.note_id],
          )
      touched ||= (note.rowCount ?? 0) > 0
    }
    if (touched) changed++
  }
  return changed
}
