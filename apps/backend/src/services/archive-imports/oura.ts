import { createHash } from 'node:crypto'

import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import {
  type OuraSession,
  type OuraTag,
  ouraSessionRecord,
  ouraTagWithComment,
} from '../../integrations/oura/records.ts'
import {
  ouraCategoryDataTypes,
  ouraCategoryLabels,
  ouraDocuments,
  type OuraExportCategory,
  readOuraExportFile,
} from './oura-export.ts'
import { attempt, settle, type Tally, tallied, unchanged } from './outcomes.ts'

const SOURCE = 'oura'

type JsonObject = Record<string, unknown>

const fileNameOf = (path: string): string => path.split('/').at(-1) ?? path

/** A file is keyed on its path and content, so another file at the same path is an item of its own. */
const itemKey = (path: string, bytes: Uint8Array): string =>
  `${path}@sha256:${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`

/** What the sync's processing takes: sessions and tags as its client maps them, the rest as the API answers. */
const processingInput = (
  category: OuraExportCategory,
  documents: JsonObject[],
  tagMappings: Record<string, string> | undefined,
): unknown[] => {
  if (category === 'session') return documents.map((doc) => ouraSessionRecord(doc as unknown as OuraSession))
  if (category === 'enhanced_tag') {
    return documents.map((doc) => ouraTagWithComment(doc as unknown as OuraTag, tagMappings))
  }
  return documents
}

const ACTIVITY_TIMES: Partial<Record<OuraExportCategory, [string, string]>> = {
  enhanced_tag: ['start_time', 'end_time'],
  session: ['start_datetime', 'end_datetime'],
  sleep: ['bedtime_start', 'bedtime_end'],
  workout: ['start_datetime', 'end_datetime'],
}

/** The span of the activities the documents become, if they become any. */
const activitySpan = (
  category: OuraExportCategory,
  documents: JsonObject[],
): { start: Date; end: Date } | null => {
  const fields = ACTIVITY_TIMES[category]
  if (!fields || documents.length === 0) return null
  const times = documents.flatMap((doc) =>
    fields.flatMap((field) => (typeof doc[field] === 'string' ? [Date.parse(doc[field])] : [])),
  )
  return { end: new Date(Math.max(...times)), start: new Date(Math.min(...times)) }
}

/**
 * Heart rate has no raw records to tell what is there already: every row goes through the processing, which upserts
 * its point, so a file sent again changes nothing.
 */
const importHeartRate = async (
  ctx: ArchiveImportContext,
  records: JsonObject[],
  timezone: string,
): Promise<Tally> => {
  const { documents, left_out } = ouraDocuments('heartrate', records, timezone)
  if (documents.length > 0) await ctx.deps.oura.process(ctx.user, 'heartRate', documents)
  return {
    already: 0,
    label: ouraCategoryLabels.heartrate,
    note: left_out > 0 ? `${left_out} without a time left out` : undefined,
    written: documents.length,
  }
}

/**
 * The records Aurboda has no raw record of go through the Oura sync's processing, which writes what the sync writes;
 * the others (synced, or imported before) are left as they are.
 */
const importSection = async (
  ctx: ArchiveImportContext,
  category: OuraExportCategory,
  records: JsonObject[],
  timezone: string,
): Promise<Tally> => {
  if (category === 'heartrate') return importHeartRate(ctx, records, timezone)
  const deps = ctx.deps.oura
  const { documents, left_out } = ouraDocuments(category, records, timezone)
  const byId = new Map(documents.map((doc) => [doc.id as string, doc]))
  const there = await deps.findRawRecordExternalIds(ctx.user, SOURCE, category, [...byId.keys()])
  const fresh = [...byId].flatMap(([id, doc]) => (there.has(id) ? [] : [doc]))
  if (fresh.length > 0) {
    const tagMappings = category === 'enhanced_tag' ? await deps.getTagMappings(ctx.user) : undefined
    await deps.process(
      ctx.user,
      ouraCategoryDataTypes[category],
      processingInput(category, fresh, tagMappings),
    )
    const span = activitySpan(category, fresh)
    if (span) ctx.deps.onActivityMutated?.(ctx.user, '*', span.start, span.end)
  }
  return {
    already: byId.size - fresh.length,
    label: ouraCategoryLabels[category],
    note: left_out > 0 ? `${left_out} without a time left out` : undefined,
    written: fresh.length,
  }
}

const importFile = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const file = readOuraExportFile(path, bytes)
  const imported = file.sections
  if (imported.length === 0) {
    return {
      message: `${fileNameOf(path)} is not an Oura export file this import reads (${file.description})`,
      outcome: 'skipped',
    }
  }
  const recordCount = imported.reduce((sum, section) => sum + section.records.length, 0)
  if (recordCount === 0) return { message: 'No records', outcome: 'skipped' }

  const timezone = await ctx.deps.oura.getUserTimezone(ctx.user)
  const tallies: Tally[] = []
  for (const { category, records } of imported) {
    tallies.push(await importSection(ctx, category, records, timezone))
  }
  const outcome = tallied(tallies)
  const unrecognised =
    file.unrecognised > 0 ? `${file.unrecognised} records of no known category left out` : undefined
  return unrecognised ? { ...outcome, message: [outcome.message, unrecognised].join('; ') } : outcome
}

export const ouraAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const key = itemKey(path, bytes)
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, key)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, key, await attempt(() => importFile(ctx, path, bytes)))
  },

  ingestIndex: async () => ({ message: 'The Oura export has no index', outcome: 'skipped' }),

  /** Nothing is known of a file before its content arrives, so every one is needed. */
  neededItems: async (_ctx, paths) => paths,
}
