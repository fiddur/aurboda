import type { ArchiveImportCounts, ArchiveImportRun } from '@aurboda/api-spec'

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
