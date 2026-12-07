import {
  type ScorecardArea,
  type ScorecardComputedRow,
  type ScorecardRow,
  scorecardRemindDays,
} from '@aurboda/api-spec'

import type { ScorecardRecord } from '../../db/index.ts'
import type { NotificationRecord } from '../../db/types.ts'
import type { LoadedScorecard } from './load.ts'

import {
  getNotificationPreference,
  getScorecard,
  getScorecardReminded,
  listUnreadNotificationsByType,
  setScorecardReminded,
} from '../../db/index.ts'
import { IMPORTANT_DATE_NOTIFY_HOUR } from '../important-dates.ts'
import { type Notifier, notifier } from '../notifications.ts'
import { getUserTimezone } from '../settings.ts'
import { defaultScorecardLoadDeps } from './index.ts'
import { loadScorecardInputs } from './load.ts'
import { computeRow, computeScorecard } from './score.ts'

const DAY_MS = 24 * 60 * 60 * 1000
/** Rows whose reminder is due within this long of one that is due now come in the same notification. */
const FOLD_MS = 7 * DAY_MS
const MAX_NAMES = 4

export interface ScorecardReminderDeps {
  now: () => Date
  getTimezone: (user: string) => Promise<string>
  isEnabled: (user: string) => Promise<boolean>
  getScorecard: (user: string) => Promise<ScorecardRecord | null>
  load: (user: string, areas: ScorecardArea[], now: Date) => Promise<LoadedScorecard>
  getReminded: (user: string) => Promise<Record<string, string>>
  setReminded: (user: string, reminded: Record<string, string>) => Promise<void>
  listUnread: (user: string) => Promise<NotificationRecord[]>
  raise: Notifier['raise']
  revise: Notifier['revise']
  /** user -> the local day last handled; in memory, since the reminded map and the dedupe key make a repeat harmless. */
  handledDays: Map<string, string>
}

/** A row standing on a result, with when that result leaves its window. */
export interface StandingRow {
  row: ScorecardComputedRow
  at: string
  expires_at: Date
  remind_at: Date
}

export interface RetestItem {
  row: ScorecardComputedRow
  expires_at: Date
  /** What the row falls back to once the result leaves its window, if anything. */
  fallback?: number
}

interface RetestDataRow {
  id: string
  at: string
  expires_at: string
}

export const remindAt = (row: ScorecardRow, expiresAt: Date): Date =>
  new Date(expiresAt.getTime() - scorecardRemindDays(row) * DAY_MS)

/** The rows that remind, stand on a result, and were not yet reminded about that result. */
export const retestCandidates = (
  rows: ScorecardComputedRow[],
  reminded: Record<string, string>,
): StandingRow[] =>
  rows.flatMap((row) => {
    if (row.remind === false || row.value === undefined || !row.at || !row.expires_at) return []
    if (reminded[row.id] === row.at) return []
    const expiresAt = new Date(row.expires_at)
    return [{ at: row.at, expires_at: expiresAt, remind_at: remindAt(row, expiresAt), row }]
  })

/**
 * The rows one notification covers at `now`: none unless a candidate's reminder is due; else every candidate due
 * within the next week, by when its result leaves the window.
 */
export const dueRetests = (candidates: StandingRow[], now: Date): StandingRow[] => {
  if (!candidates.some((c) => c.remind_at.getTime() <= now.getTime())) return []
  return candidates
    .filter((c) => c.remind_at.getTime() <= now.getTime() + FOLD_MS)
    .toSorted((a, b) => a.expires_at.getTime() - b.expires_at.getTime())
}

export const retestDedupeKey = (first: StandingRow): string => `scorecard_retest:${first.row.id}:${first.at}`

export const retestLink = (rows: { row: { id: string } }[]): string =>
  rows.length === 1 ? `/fitness#test-${rows[0]?.row.id}` : '/fitness'

export const retestData = (rows: StandingRow[]): { rows: RetestDataRow[] } => ({
  rows: rows.map((r) => ({ at: r.at, expires_at: r.expires_at.toISOString(), id: r.row.id })),
})

/** The old map limited to rows still in the scorecard, plus the results now reminded about. */
export const nextReminded = (
  old: Record<string, string>,
  rowIds: Set<string>,
  folded: StandingRow[],
): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(old).filter(([id]) => rowIds.has(id))),
  ...Object.fromEntries(folded.map((r) => [r.row.id, r.at])),
})

const dataRows = (notification: NotificationRecord): RetestDataRow[] | null => {
  const rows = (notification.data as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) return null
  return rows.filter(
    (r): r is RetestDataRow => typeof r === 'object' && r !== null && typeof r.id === 'string',
  )
}

/** The dedupe keys of unread retest notifications none of whose rows still stands on the result it named. */
export const settledRetests = (
  notifications: NotificationRecord[],
  rows: ScorecardComputedRow[],
): string[] => {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const stands = (entry: RetestDataRow): boolean => {
    const row = byId.get(entry.id)
    return row !== undefined && row.value !== undefined && row.at === entry.at
  }
  return notifications.flatMap((n) => {
    const entries = dataRows(n)
    if (n.dedupe_key === null || entries === null || entries.some(stands)) return []
    return [n.dedupe_key]
  })
}

export const formatRetestValue = (value: number, unit: string | undefined): string => {
  const number = Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10)
  return unit ? `${number} ${unit}` : number
}

export const formatRetestDate = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone, year: 'numeric' }).format(
    new Date(iso),
  )

export const daysUntil = (expiresAt: Date, now: Date): number =>
  Math.max(1, Math.floor((expiresAt.getTime() - now.getTime()) / DAY_MS))

const inDays = (n: number): string => (n === 1 ? 'in 1 day' : `in ${n} days`)

const monthsText = (months: number): string => (months === 1 ? '1 month' : `${months} months`)

export const joinNames = (names: string[]): string => {
  const shown =
    names.length > MAX_NAMES ? [...names.slice(0, MAX_NAMES), `${names.length - MAX_NAMES} more`] : names
  if (shown.length <= 1) return shown.join('')
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

const isLatestValue = (row: ScorecardRow): boolean =>
  row.source.type === 'metric' && row.source.pick !== 'best'

export const retestText = (
  items: RetestItem[],
  now: Date,
  timeZone: string,
): { title: string; body: string } => {
  const first = items[0]
  if (!first) throw new Error('No rows to retest')
  const when = inDays(daysUntil(first.expires_at, now))
  if (items.length > 1) {
    return {
      body: `${joinNames(items.map((i) => i.row.name))} leave the scorecard soon, the first ${when}.`,
      title: `${items.length} tests to retest on your fitness scorecard`,
    }
  }
  const { fallback, row } = first
  const value = formatRetestValue(row.value ?? 0, row.unit)
  const date = formatRetestDate(row.at ?? first.expires_at.toISOString(), timeZone)
  const noResult = 'After that the test has no result.'
  const body = isLatestValue(row)
    ? `Your latest value, ${value} from ${date}, leaves the scorecard ${when}. ${noResult}`
    : `Your best of ${monthsText(row.window_months)}, ${value} on ${date}, leaves the scorecard ${when}. ${
        fallback === undefined
          ? noResult
          : `After that it falls back to ${formatRetestValue(fallback, row.unit)}.`
      }`
  return { body, title: `${row.name}: time to retest` }
}

const localDay = (now: Date, timeZone: string): { day: string; hour: number } => {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone)
  return { day: local.toPlainDate().toString(), hour: local.hour }
}

const pass = async (
  deps: ScorecardReminderDeps,
  user: string,
  now: Date,
  timeZone: string,
): Promise<void> => {
  const record = await deps.getScorecard(user)
  if (!record) return
  const [loaded, reminded, unread] = await Promise.all([
    deps.load(user, record.areas, now),
    deps.getReminded(user),
    deps.listUnread(user),
  ])
  const rows = computeScorecard(
    record,
    loaded.inputs,
    loaded.subjectAt(now),
    now,
    loaded.unitOf,
  ).areas.flatMap((area) => area.rows)
  for (const key of settledRetests(unread, rows)) await deps.revise(user, key, { mark_read: true })

  const folded = dueRetests(retestCandidates(rows, reminded), now)
  const first = folded[0]
  if (!first) return
  const definitions = new Map(record.areas.flatMap((area) => area.rows).map((row) => [row.id, row]))
  const items: RetestItem[] = folded.map(({ expires_at, row }) => {
    const definition = definitions.get(row.id) ?? row
    const after = new Date(expires_at.getTime() + 1)
    const fallback = computeRow(definition, loaded.inputs, loaded.subjectAt(after), after).value
    return { expires_at, row, ...(fallback !== undefined && { fallback }) }
  })
  await deps.raise(user, {
    ...retestText(items, now, timeZone),
    data: retestData(folded),
    dedupe_key: retestDedupeKey(first),
    link: retestLink(folded),
    type: 'scorecard_retest',
  })
  await deps.setReminded(user, nextReminded(reminded, new Set(rows.map((row) => row.id)), folded))
}

/** One call per user per scheduler tick: from 08:00 local, one pass a day that settles and raises retest reminders. */
export const raiseScorecardRetests = async (deps: ScorecardReminderDeps, user: string): Promise<void> => {
  const now = deps.now()
  const timeZone = await deps.getTimezone(user)
  const { day, hour } = localDay(now, timeZone)
  if (hour < IMPORTANT_DATE_NOTIFY_HOUR || deps.handledDays.get(user) === day) return
  if (await deps.isEnabled(user)) await pass(deps, user, now, timeZone)
  deps.handledDays.set(user, day)
}

export const defaultScorecardReminderDeps = (): ScorecardReminderDeps => ({
  getReminded: (user) => getScorecardReminded(user),
  getScorecard: (user) => getScorecard(user),
  getTimezone: (user) => getUserTimezone(user),
  handledDays: new Map(),
  isEnabled: async (user) => {
    const preference = await getNotificationPreference(user, 'scorecard_retest')
    return preference === null || preference.in_app || preference.push
  },
  listUnread: (user) => listUnreadNotificationsByType(user, 'scorecard_retest'),
  load: (user, areas, now) => loadScorecardInputs(user, areas, now, now, defaultScorecardLoadDeps()),
  now: () => new Date(),
  raise: (user, input) => notifier.raise(user, input),
  revise: (user, dedupeKey, patch) => notifier.revise(user, dedupeKey, patch),
  setReminded: (user, reminded) => setScorecardReminded(user, reminded),
})
