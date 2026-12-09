import type { UncategorizedApp, UncategorizedApps } from '@aurboda/api-spec'

import { compileRule, escapeRegexChars } from './rules'

export interface AddedPattern {
  ignoreCase: boolean
  regex: string
}

export const addedPattern = (category: { ignore_case: boolean }, term: string): AddedPattern => ({
  ignoreCase: category.ignore_case,
  regex: escapeRegexChars(term),
})

export const formatDuration = (totalSec: number): string => {
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

export const UNCATEGORIZED_PERIODS: ReadonlyArray<{ days: number | null; label: string }> = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 365, label: 'Last year' },
  { days: null, label: 'All time' },
]

const DAY_MS = 24 * 60 * 60 * 1000

export const periodWindow = (days: number | null, now: Date): { start: Date; end: Date } => ({
  end: now,
  start: days === null ? new Date(0) : new Date(now.getTime() - days * DAY_MS),
})

export const filterUncategorizedApps = (apps: UncategorizedApp[], search: string): UncategorizedApp[] => {
  const needle = search.trim().toLowerCase()
  if (!needle) return apps
  return apps.filter(
    (app) =>
      app.activity.toLowerCase().includes(needle) ||
      app.titles.some((t) => t.title.toLowerCase().includes(needle)),
  )
}

const compilePattern = (pattern: AddedPattern): RegExp | undefined =>
  compileRule(pattern.regex, pattern.ignoreCase)

const sum = <T>(items: T[], value: (item: T) => number): number =>
  items.reduce((total, item) => total + value(item), 0)

const totalSec = (apps: UncategorizedApp[]): number => sum(apps, (app) => app.total_duration_sec)

const uncategorizedPart = (
  app: UncategorizedApp,
  matches: (text: string) => boolean,
): UncategorizedApp | undefined => {
  if (matches(app.activity)) return undefined
  const hidden = app.titles.filter((t) => matches(t.title))
  if (hidden.length === 0) return app
  const left = app.total_duration_sec - sum(hidden, (t) => t.total_duration_sec)
  if (left <= 0) return undefined
  return {
    ...app,
    record_count: app.record_count - sum(hidden, (t) => t.record_count),
    title_count: app.title_count - hidden.length,
    titles: app.titles.filter((t) => !matches(t.title)),
    total_duration_sec: left,
  }
}

/**
 * Leaves out what the patterns added since the last finished recategorization already match, and
 * takes it out of the totals too.
 */
export const hideCategorized = (data: UncategorizedApps, patterns: AddedPattern[]): UncategorizedApps => {
  const regexes = patterns.map(compilePattern).filter((r): r is RegExp => r !== undefined)
  if (regexes.length === 0) return data
  const matches = (text: string) => regexes.some((r) => r.test(text))
  const items = data.items
    .map((app) => uncategorizedPart(app, matches))
    .filter((app): app is UncategorizedApp => app !== undefined)
  return {
    distinct_apps: data.distinct_apps - (data.items.length - items.length),
    items,
    total_duration_sec: data.total_duration_sec - (totalSec(data.items) - totalSec(items)),
  }
}

/** "3 sites", "3 titles" or "3 titles and sites", after the entries listed. */
export const titleCountLabel = (count: number, entries: ReadonlyArray<{ is_site?: boolean }>): string => {
  const sites = entries.filter((entry) => entry.is_site).length
  if (sites > 0 && sites === entries.length) return `${count} ${count === 1 ? 'site' : 'sites'}`
  if (sites > 0) return `${count} titles and sites`
  return `${count} ${count === 1 ? 'title' : 'titles'}`
}
