import type { ArchiveImportCounts, ArchiveImportRun } from '@aurboda/api-spec'

import type { LocalOutcome } from './runArchiveImport'

const PARTS: [keyof ArchiveImportCounts, string][] = [
  ['imported', 'imported'],
  ['updated', 'updated'],
  ['duplicate', 'already in Aurboda'],
  ['skipped', 'skipped'],
  ['failed', 'failed'],
  ['indexed', 'not imported yet'],
]

const STATUS: Record<ArchiveImportRun['status'], string> = {
  abandoned: 'stopped before it finished',
  completed: '',
  open: 'not finished',
}

/** E.g. "12 imported, 3 already in Aurboda", with the status when the run did not complete. */
export const runSummary = (run: Pick<ArchiveImportRun, 'counts' | 'status'>): string => {
  const parts = PARTS.flatMap(([key, label]) => (run.counts[key] > 0 ? [`${run.counts[key]} ${label}`] : []))
  const counts = parts.length > 0 ? parts.join(', ') : 'nothing listed'
  return STATUS[run.status] ? `${counts} (${STATUS[run.status]})` : counts
}

/** What to do about a finished run in which something failed: the next run of the same archive retries it. */
export const retryNote = (
  run: Pick<ArchiveImportRun, 'counts'>,
  local: Pick<LocalOutcome, 'outcome'>[],
): string | null =>
  run.counts.failed > 0 || local.some((outcome) => outcome.outcome === 'failed')
    ? 'Choose the same archive again to retry what failed.'
    : null
