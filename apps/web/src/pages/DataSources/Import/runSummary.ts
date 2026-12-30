import type { ArchiveImportCounts, ArchiveImportRun } from '@aurboda/api-spec'

import type { LocalOutcome } from './runArchiveImport'
import type { RunsInThisTab } from './runsInThisTab'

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

const countParts = (run: Pick<ArchiveImportRun, 'counts'>): string[] =>
  PARTS.flatMap(([key, label]) => (run.counts[key] > 0 ? [`${run.counts[key]} ${label}`] : []))

/** E.g. "12 imported, 3 already in Aurboda", with the status when the run did not complete. */
export const runSummary = (run: Pick<ArchiveImportRun, 'counts' | 'status'>): string => {
  const parts = countParts(run)
  const counts = parts.length > 0 ? parts.join(', ') : 'nothing listed'
  return STATUS[run.status] ? `${counts} (${STATUS[run.status]})` : counts
}

const RUNNING_WITHIN_MS = 10 * 60 * 1000

/** Whether files are still coming in: a guess from when the last one did, for a run another tab or device started. */
export const isRunning = (
  run: Pick<ArchiveImportRun, 'id' | 'status' | 'updated_at'>,
  now: Date,
  here: RunsInThisTab,
): boolean => {
  if (run.status !== 'open') return false
  const known = here.get(run.id)
  if (known) return known === 'running'
  return now.getTime() - new Date(run.updated_at).getTime() < RUNNING_WITHIN_MS
}

/** A run in the list of a source's imports: how it went, or how far it is. */
export const runLine = (
  run: Pick<ArchiveImportRun, 'counts' | 'id' | 'status' | 'updated_at'>,
  now: Date,
  here: RunsInThisTab,
): string =>
  isRunning(run, now, here) ? `${countParts(run).join(', ') || 'nothing yet'} (running)` : runSummary(run)

/**
 * What choosing a file does to the import that is running. Starting one by hand stops only another one started by
 * hand, and a run does not say who started it: Dropbox, Nextcloud and Wahoo import activity files on their own.
 */
export const runningNotice = (run: Pick<ArchiveImportRun, 'id' | 'source'>, here: RunsInThisTab): string =>
  run.source === 'activity_files' && !here.has(run.id)
    ? 'An import is running. Choosing files stops it, unless it comes from Dropbox, Nextcloud or Wahoo.'
    : 'An import is running. Choosing a file stops it.'

const nothingGotThrough = ({ counts }: Pick<ArchiveImportRun, 'counts'>): boolean =>
  counts.failed > 0 && counts.imported + counts.updated + counts.duplicate === 0

/** How a source's latest import went, or how far it is, for its card. */
export const lastImportText = (
  run: Pick<ArchiveImportRun, 'counts' | 'created_at' | 'id' | 'status' | 'updated_at'>,
  now: Date,
  here: RunsInThisTab,
): string => {
  if (isRunning(run, now, here)) {
    return ['Import running', countParts(run).join(', ')].filter(Boolean).join(': ')
  }
  const label = nothingGotThrough(run) ? 'Failed' : 'Last import'
  return `${label} ${new Date(run.created_at).toLocaleDateString()}: ${runSummary(run)}`
}

/** What to do about a finished run in which something failed: the next run of the same archive retries it. */
export const retryNote = (
  run: Pick<ArchiveImportRun, 'counts'>,
  local: Pick<LocalOutcome, 'outcome'>[],
): string | null =>
  run.counts.failed > 0 || local.some((outcome) => outcome.outcome === 'failed')
    ? 'Choose the same archive again to retry what failed.'
    : null
