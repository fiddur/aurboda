import type { Activity } from '../../db/types.ts'
import type { ArchiveImportContext, FileOutcome, ZeroArchiveImportDeps } from './types.ts'

import { maxOf, minOf } from '../numeric-extremes.ts'
import { countNote, joinedNotes, tallied } from './outcomes.ts'

export type ImportedActivity = Activity & { external_id: string; end_time: Date }

export type ActivityWriter = Pick<ZeroArchiveImportDeps, 'findEquivalentActivity' | 'insertActivity'>

/**
 * Stores each activity unless Aurboda has it: under its own id (live, or deleted here), or as an equivalent
 * activity of any source that starts and ends within a minute of it. Deduction runs over the span stored.
 */
export const importActivitiesOnce = async (
  ctx: ArchiveImportContext,
  writer: ActivityWriter,
  {
    activities,
    label,
    note,
    source,
  }: { activities: ImportedActivity[]; label: string; note?: string; source: string },
): Promise<FileOutcome> => {
  const states = await ctx.deps.db.findActivityStates(
    ctx.user,
    source,
    activities.map((activity) => activity.external_id),
  )
  const stored: ImportedActivity[] = []
  let already = 0
  let deleted = 0
  for (const activity of activities) {
    const state = states.get(activity.external_id)
    if (state === 'deleted') {
      deleted++
      continue
    }
    if (state === 'live' || (await writer.findEquivalentActivity(ctx.user, activity))) {
      already++
      continue
    }
    if (await writer.insertActivity(ctx.user, activity)) stored.push(activity)
    else deleted++
  }

  const start = minOf(stored.map((activity) => activity.start_time.getTime()))
  const end = maxOf(stored.map((activity) => activity.end_time.getTime()))
  if (start !== undefined && end !== undefined) {
    ctx.deps.onActivityMutated?.(ctx.user, '*', new Date(start), new Date(end))
  }
  return tallied([
    {
      already,
      label,
      note: joinedNotes(countNote(deleted, 'deleted in Aurboda'), note),
      written: stored.length,
    },
  ])
}
