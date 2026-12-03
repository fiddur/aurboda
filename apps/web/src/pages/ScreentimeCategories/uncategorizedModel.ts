import type { UncategorizedApp } from '@aurboda/api-spec'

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

const compilePattern = (pattern: { regex: string; ignoreCase: boolean }): RegExp | undefined => {
  try {
    return new RegExp(pattern.regex, pattern.ignoreCase ? 'im' : 'm')
  } catch {
    return undefined
  }
}

/** Leaves out what the patterns added since the last finished recategorization already match. */
export const hideCategorized = (
  apps: UncategorizedApp[],
  patterns: Array<{ regex: string; ignoreCase: boolean }>,
): UncategorizedApp[] => {
  const regexes = patterns.map(compilePattern).filter((r): r is RegExp => r !== undefined)
  if (regexes.length === 0) return apps
  const matches = (text: string) => regexes.some((r) => r.test(text))
  return apps
    .filter((app) => !matches(app.activity))
    .map((app) => {
      const titles = app.titles.filter((t) => !matches(t.title))
      if (titles.length === app.titles.length) return app
      return { ...app, title_count: app.title_count - (app.titles.length - titles.length), titles }
    })
}
