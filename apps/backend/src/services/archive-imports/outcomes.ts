import type { ArchiveImportItemRecord } from '../../db/index.ts'
import type { ArchiveImportContext, FileOutcome } from './types.ts'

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
