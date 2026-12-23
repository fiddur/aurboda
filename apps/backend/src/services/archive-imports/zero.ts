import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { type ImportedActivity, importActivitiesOnce } from './activities.ts'
import { attempt, countNote, joinedNotes, settle, unchanged } from './outcomes.ts'
import { parseZeroFirestore, type ZeroFast } from './zero-export.ts'

const SOURCE = 'zero'
const NO_RECORDS = 'nothing in the file looks like a fast, so Zero may have changed its export'
export const MAX_FIRESTORE_BYTES = 64 * 1024 * 1024
const EXTENDED_AFTER_MS = 24 * 3600_000

const fastExternalId = (fast: ZeroFast): string => `zero-fast-${fast.id}`

const fastActivity = (fast: ZeroFast, activityType: string) =>
  ({
    activity_type: activityType,
    data: {
      kind: fast.end.getTime() - fast.start.getTime() > EXTENDED_AFTER_MS ? 'extended' : 'intermittent',
      ...(fast.goal_hours === undefined ? {} : { goal_hours: fast.goal_hours }),
    },
    end_time: fast.end,
    external_id: fastExternalId(fast),
    source: SOURCE,
    start_time: fast.start,
    title: 'Fasting',
  }) satisfies ImportedActivity

/**
 * Each ended fast as a `zero` fasting, unless Aurboda has it: under its own id (live, or deleted here), or as a
 * fasting of any source that starts and ends within a minute of it.
 */
const importFile = async (ctx: ArchiveImportContext, bytes: Uint8Array): Promise<FileOutcome> => {
  if (bytes.length > MAX_FIRESTORE_BYTES) {
    return {
      message: `firestore.json is larger than ${MAX_FIRESTORE_BYTES / 1024 / 1024} MB`,
      outcome: 'failed',
    }
  }
  const parsed = parseZeroFirestore(new TextDecoder().decode(bytes))
  const note = joinedNotes(
    countNote(parsed.ongoing, 'ongoing fasts left out'),
    countNote(parsed.unreadable, 'fasts without a readable start and end left out'),
  )
  if (parsed.fasts.length === 0) {
    return { message: joinedNotes('No fasts', note ?? NO_RECORDS), outcome: 'skipped' }
  }
  const activityType = await ctx.deps.zero.landCatalogActivityType(ctx.user, 'fasting')
  if (!activityType) return { message: 'Aurboda has no fasting activity type', outcome: 'failed' }

  return importActivitiesOnce(ctx, ctx.deps.zero, {
    activities: parsed.fasts.map((fast) => fastActivity(fast, activityType)),
    label: 'fasts',
    note,
    source: SOURCE,
  })
}

export const zeroAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, path, await attempt(() => importFile(ctx, bytes)))
  },

  ingestIndex: async () => ({ message: 'The Zero export has no index', outcome: 'skipped' }),

  neededItems: async (_ctx, paths) => paths,
}
