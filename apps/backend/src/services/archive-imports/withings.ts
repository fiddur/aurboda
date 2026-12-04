import type { MetricType } from '@aurboda/api-spec'

import type { Activity } from '../../db/types.ts'
import type { ArchiveImportAdapter, ArchiveImportContext, FileOutcome } from './types.ts'

import { maxOf, minOf } from '../numeric-extremes.ts'
import { attempt, settle, type Tally, tallied, unchanged } from './outcomes.ts'
import {
  parseWithingsDailyTotals,
  parseWithingsMeasurements,
  parseWithingsSleep,
  readWithingsCsv,
  type WithingsCsv,
  withingsFileKind,
  type WithingsMeasurements,
  type WithingsNight,
} from './withings-export.ts'

const SOURCE = 'withings'

const LABELS: Partial<Record<MetricType, string>> = {
  blood_pressure_diastolic: 'diastolic pressures',
  blood_pressure_systolic: 'systolic pressures',
  body_fat: 'body fat percentages',
  body_temperature: 'temperatures',
  body_water_mass: 'body water masses',
  bone_mass: 'bone masses',
  heart_rate: 'heart rates',
  spo2: 'SpO2 readings',
  weight: 'weights',
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const joined = (...parts: (string | undefined)[]): string | undefined => {
  const kept = parts.filter((part): part is string => part !== undefined)
  return kept.length > 0 ? kept.join('; ') : undefined
}

const leftOut = (count: number, what: string): string | undefined =>
  count > 0 ? `${count} ${what} left out` : undefined

const unreadNote = (unread: string[]): string | undefined =>
  unread.length > 0 ? `not read, of a unit this import does not know: ${unread.join(', ')}` : undefined

const notRead = (csv: WithingsCsv): FileOutcome => ({
  message: `No columns this import reads; the header is ${csv.header.join(',') || 'empty'}`,
  outcome: 'skipped',
})

const nothing = (what: string, note: string | undefined): FileOutcome => ({
  message: joined(`No ${what}`, note),
  outcome: 'skipped',
})

/** Each metric written on its own, so the message counts each. */
const importMeasurements = async (
  ctx: ArchiveImportContext,
  parsed: WithingsMeasurements,
): Promise<FileOutcome> => {
  const note = joined(leftOut(parsed.unreadable, 'rows that could not be read'), unreadNote(parsed.unread))
  if (parsed.points.length === 0) return nothing('measurements', note)
  const tallies: Tally[] = []
  for (const metric of new Set(parsed.points.map((point) => point.metric))) {
    const points = parsed.points.filter((point) => point.metric === metric)
    const counts = await ctx.deps.withings.insertTimeSeriesSkippingEqual(ctx.user, points)
    tallies.push({ label: LABELS[metric as MetricType] ?? metric, ...counts })
  }
  tallies[tallies.length - 1].note = note
  return tallied(tallies)
}

/** A file holds each of its days whole, so a day imported before under another timezone is replaced. */
const importDailyTotals = async (
  ctx: ArchiveImportContext,
  csv: WithingsCsv,
  metric: 'steps' | 'distance',
  timezone: string,
): Promise<FileOutcome> => {
  const parsed = parseWithingsDailyTotals(csv, metric, timezone)
  if (!parsed) return notRead(csv)
  const note = joined(leftOut(parsed.undated, 'rows without a readable date'), unreadNote(parsed.unread))
  const label = metric === 'steps' ? 'daily step totals' : 'daily distances'
  if (parsed.points.length === 0) return nothing(label, note)
  const counts = await ctx.deps.withings.writeCumulativeImport(ctx.user, SOURCE, parsed.points, timezone, {
    replace_own_days: parsed.days,
  })
  return tallied([{ label, note, ...counts }])
}

const sleepExternalId = (night: WithingsNight): string => `withings-sleep-${night.start.toISOString()}`

const sleepActivity = (night: WithingsNight) =>
  ({
    activity_type: 'sleep',
    data: night.data,
    end_time: night.end,
    external_id: sleepExternalId(night),
    source: SOURCE,
    start_time: night.start,
    title: 'Sleep',
  }) satisfies Activity

/**
 * Each night as a `withings` sleep, unless Aurboda has it: under its own id (live, or deleted here), or as a sleep of
 * any source that starts and ends within a minute of it.
 */
const importNights = async (
  ctx: ArchiveImportContext,
  csv: WithingsCsv,
  timezone: string,
): Promise<FileOutcome> => {
  const parsed = parseWithingsSleep(csv, timezone)
  if (!parsed) return notRead(csv)
  const nights = [...new Map(parsed.nights.map((night) => [sleepExternalId(night), night])).values()]
  const note = joined(leftOut(parsed.left_out, 'rows without a start and end'), unreadNote(parsed.unread))
  if (nights.length === 0) return nothing('nights', note)

  const states = await ctx.deps.db.findActivityStates(ctx.user, SOURCE, nights.map(sleepExternalId))
  const stored: WithingsNight[] = []
  let already = 0
  let deleted = 0
  for (const night of nights) {
    const state = states.get(sleepExternalId(night))
    if (state === 'deleted') {
      deleted++
      continue
    }
    const activity = sleepActivity(night)
    if (state === 'live' || (await ctx.deps.withings.findEquivalentActivity(ctx.user, activity))) {
      already++
      continue
    }
    if (await ctx.deps.withings.insertActivity(ctx.user, activity)) stored.push(night)
    else deleted++
  }

  const start = minOf(stored.map((night) => night.start.getTime()))
  const end = maxOf(stored.map((night) => night.end.getTime()))
  if (start !== undefined && end !== undefined) {
    ctx.deps.onActivityMutated?.(ctx.user, '*', new Date(start), new Date(end))
  }
  const deletedNote = deleted > 0 ? `${deleted} deleted in Aurboda` : undefined
  return tallied([{ already, label: 'nights', note: joined(deletedNote, note), written: stored.length }])
}

const importFile = async (
  ctx: ArchiveImportContext,
  path: string,
  bytes: Uint8Array,
): Promise<FileOutcome> => {
  const kind = withingsFileKind(path)
  if (!kind) return { message: 'Not a file this import reads', outcome: 'skipped' }
  const csv = readWithingsCsv(decode(bytes))
  const timezone = await ctx.deps.withings.getUserTimezone(ctx.user)
  switch (kind) {
    case 'sleep':
      return importNights(ctx, csv, timezone)
    case 'steps':
    case 'distance':
      return importDailyTotals(ctx, csv, kind, timezone)
    default: {
      const parsed = parseWithingsMeasurements(kind, csv, timezone)
      return parsed ? importMeasurements(ctx, parsed) : notRead(csv)
    }
  }
}

export const withingsAdapter: ArchiveImportAdapter = {
  complete: async () => {},

  /** A file sent again in the same run answers its first outcome. */
  importItem: async (ctx, path, bytes) => {
    const item = await ctx.deps.db.getItem(ctx.user, ctx.run.id, path)
    if (item && item.outcome !== 'indexed' && item.outcome !== 'failed') return unchanged(item)
    return settle(ctx, path, await attempt(() => importFile(ctx, path, bytes)))
  },

  ingestIndex: async () => ({ message: 'The Withings export has no index', outcome: 'skipped' }),

  /** Every file is needed: their paths name no record to look up. */
  neededItems: async (_ctx, paths) => paths,
}
