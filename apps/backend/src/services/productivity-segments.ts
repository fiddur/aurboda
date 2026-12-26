import type { BrowserSegment, ProductivityPart } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'
import type { ProductivitySegmentRow, ProductivitySegmentSource } from '../db/productivity-segments.ts'

import {
  getProductivitySegments,
  getProductivitySegmentSources,
  replaceProductivitySegments,
} from '../db/productivity-segments.ts'
import { type CategoryResolver, categoryToStore } from './screentime-rules.ts'

export interface RecordPart {
  offset_sec: number
  duration_sec: number
  title?: string
  context?: string
  match: string[]
}

interface PartSource {
  lo: number
  hi: number
  title?: string
  context?: string
  match: string[]
}

const partSources = (segments: BrowserSegment[], durationSec: number): PartSource[] =>
  segments.map((segment) => ({
    context: segment.hostname,
    hi: Math.min(durationSec, Math.round(segment.offset_sec + segment.duration_sec)),
    lo: Math.min(durationSec, Math.round(segment.offset_sec)),
    match: [
      segment.hostname,
      ...(segment.path ? [segment.path] : []),
      segment.hostname + (segment.path ?? ''),
    ],
    title: segment.title,
  }))

/** The parts covering a record's whole duration, or [] when it has no segments. */
export const recordParts = (record: {
  duration_sec: number
  title?: string | null
  browser_segments?: BrowserSegment[] | null
}): RecordPart[] => {
  if (!record.browser_segments?.length) return []
  const sources = partSources(record.browser_segments, record.duration_sec)
  const edges = [...new Set([0, record.duration_sec, ...sources.flatMap(({ hi, lo }) => [lo, hi])])].sort(
    (a, b) => a - b,
  )
  const recordTitle = record.title ?? undefined
  return edges.slice(1).flatMap((hi, i) => {
    const lo = edges[i]
    if (hi <= lo) return []
    const source = sources.find((s) => s.lo <= lo && lo < s.hi)
    return [
      {
        duration_sec: hi - lo,
        offset_sec: lo,
        ...(source
          ? {
              context: source.context,
              match: source.match,
              title: source.title ?? recordTitle,
            }
          : { match: [], title: recordTitle }),
      },
    ]
  })
}

/** The parts each record should have stored, in the order of the records. */
export const desiredSegmentRows = async (
  records: ProductivitySegmentSource[],
  { resolve }: Pick<CategoryResolver, 'resolve'>,
): Promise<ProductivitySegmentRow[][]> => {
  const parts = records.map(recordParts)
  const categories = await resolve(
    records.flatMap(({ activity }, i) =>
      parts[i].map(({ match, title }) => ({ activity, extra: match, title })),
    ),
  )
  let next = 0
  return records.map((record, i) =>
    parts[i].map((part) => {
      const start = new Date(record.start_time.getTime() + part.offset_sec * 1000)
      return {
        context: part.context,
        duration_sec: part.duration_sec,
        end_time: new Date(start.getTime() + part.duration_sec * 1000),
        productivity_id: record.id,
        resolved_category: categories[next++],
        start_time: start,
        title: part.title,
      }
    }),
  )
}

export const toProductivityParts = (recordStart: Date, rows: ProductivitySegmentRow[]): ProductivityPart[] =>
  rows.map((row) => ({
    ...(row.context === undefined ? {} : { context: row.context }),
    duration_sec: row.duration_sec,
    offset_sec: Math.round((row.start_time.getTime() - recordStart.getTime()) / 1000),
    ...(row.resolved_category ? { resolved_category: row.resolved_category } : {}),
    ...(row.title === undefined ? {} : { title: row.title }),
  }))

const rowKey = (row: ProductivitySegmentRow) =>
  JSON.stringify([
    row.start_time.getTime(),
    row.end_time.getTime(),
    row.duration_sec,
    row.title ?? null,
    row.context ?? null,
    row.resolved_category ?? null,
  ])

export const sameSegmentRows = (a: ProductivitySegmentRow[], b: ProductivitySegmentRow[]): boolean =>
  a.length === b.length && a.every((row, i) => rowKey(row) === rowKey(b[i]))

const partKey = ({ context, start_time, title }: ProductivitySegmentRow) =>
  JSON.stringify([start_time.getTime(), context ?? null, title ?? null])

/** `desired`, where a part that was stored before may keep its category: see {@link categoryToStore}. */
export const keepStoredCategories = (
  desired: ProductivitySegmentRow[],
  stored: ProductivitySegmentRow[],
  timedOut: boolean,
): ProductivitySegmentRow[] => {
  if (!timedOut) return desired
  const categories = new Map(stored.map((row) => [partKey(row), row.resolved_category]))
  return desired.map((row) => ({
    ...row,
    resolved_category: categoryToStore(categories.get(partKey(row)) ?? null, row.resolved_category, true),
  }))
}

/** Rebuilds the stored parts of these records from their current state; returns the ids that changed. */
export const syncProductivitySegments = async (
  tx: Queryable,
  ids: string[],
  resolver: Pick<CategoryResolver, 'resolve' | 'timedOut'>,
): Promise<string[]> => {
  if (ids.length === 0) return []
  const sources = await getProductivitySegmentSources(tx, ids)
  const stored = await getProductivitySegments(tx, ids)
  const storedById = new Map<string, ProductivitySegmentRow[]>()
  for (const row of stored) {
    const rows = storedById.get(row.productivity_id) ?? []
    rows.push(row)
    storedById.set(row.productivity_id, rows)
  }
  const changed: string[] = []
  const rows: ProductivitySegmentRow[] = []
  const desiredRows = await desiredSegmentRows(sources, resolver)
  const timedOut = resolver.timedOut()
  for (const [i, source] of sources.entries()) {
    const before = storedById.get(source.id) ?? []
    const desired = keepStoredCategories(desiredRows[i], before, timedOut)
    if (sameSegmentRows(desired, before)) continue
    changed.push(source.id)
    rows.push(...desired)
  }
  await replaceProductivitySegments(tx, changed, rows)
  return changed
}
