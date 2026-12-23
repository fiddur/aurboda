import type { ArchiveImportItemRecord, ImportWriteCounts } from '../../db/index.ts'
import type { ArchiveImportContext, FileOutcome } from './types.ts'

export const definedOnly = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const settle = async (
  ctx: ArchiveImportContext,
  key: string,
  outcome: FileOutcome,
): Promise<FileOutcome> => {
  await ctx.deps.db.setItemOutcomes(ctx.user, ctx.run.id, [{ key, ...outcome }])
  return outcome
}

export const existingOutcome = (state: 'live' | 'deleted' | undefined): FileOutcome | null => {
  if (state === 'live') return { message: 'Already in Aurboda', outcome: 'duplicate' }
  if (state === 'deleted') return { message: 'Deleted in Aurboda', outcome: 'skipped' }
  return null
}

export const unchanged = (item: ArchiveImportItemRecord): FileOutcome => ({
  activity_id: item.activity_id ?? undefined,
  message: item.message ?? undefined,
  outcome: item.outcome,
})

/** The outcome of `run`, or `failed` with the message of what it threw. */
export const attempt = async (run: () => Promise<FileOutcome>): Promise<FileOutcome> => {
  try {
    return await run()
  } catch (error) {
    return { message: errorMessage(error), outcome: 'failed' }
  }
}

export interface Tally extends ImportWriteCounts {
  label: string
  note?: string
}

/** `<n> <what> imported, <m> already in Aurboda` for each kind of data, and the outcome they add up to. */
export const tallied = (tallies: Tally[]): FileOutcome => {
  const written = tallies.reduce((sum, t) => sum + t.written, 0)
  const already = tallies.reduce((sum, t) => sum + t.already, 0)
  return {
    message: tallies
      .map(
        (t) =>
          `${t.written} ${t.label} imported, ${t.already} already in Aurboda${t.note ? `; ${t.note}` : ''}`,
      )
      .join('; '),
    outcome: written > 0 ? 'imported' : already > 0 ? 'duplicate' : 'skipped',
  }
}

/** The notes that are there, joined by `; `; undefined when there is none. */
export const joinedNotes = (...parts: (string | undefined)[]): string | undefined => {
  const kept = parts.filter((part): part is string => part !== undefined)
  return kept.length > 0 ? kept.join('; ') : undefined
}

/** `<count> <what>`, or undefined for none. */
export const countNote = (count: number, what: string): string | undefined =>
  count > 0 ? `${count} ${what}` : undefined
