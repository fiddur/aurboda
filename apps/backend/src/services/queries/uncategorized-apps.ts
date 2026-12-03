import type { UncategorizedApp, UncategorizedApps } from '@aurboda/api-spec'

import { getUncategorizedAppTitles } from '../../db/index.ts'

export interface UncategorizedAppsDeps {
  getUncategorizedAppTitles: typeof getUncategorizedAppTitles
}

type TitleRow = Awaited<ReturnType<typeof getUncategorizedAppTitles>>[number]

const byDurationThen =
  <T extends { total_duration_sec: number }>(key: (item: T) => string) =>
  (a: T, b: T): number =>
    b.total_duration_sec - a.total_duration_sec || key(a).localeCompare(key(b))

const toApp = (activity: string, rows: TitleRow[], titles: number): UncategorizedApp => {
  const titled = rows
    .filter((row): row is TitleRow & { title: string } => row.title !== undefined)
    .sort(byDurationThen((row) => row.title))
  const lastSeen = Math.max(...rows.map((row) => row.last_seen.getTime()))
  return {
    activity,
    last_seen: new Date(lastSeen).toISOString(),
    record_count: rows.reduce((sum, row) => sum + row.record_count, 0),
    title_count: titled.length,
    titles: titled.slice(0, titles).map((row) => ({
      last_seen: row.last_seen.toISOString(),
      record_count: row.record_count,
      title: row.title,
      total_duration_sec: row.total_duration_sec,
    })),
    total_duration_sec: rows.reduce((sum, row) => sum + row.total_duration_sec, 0),
  }
}

/** Uncategorized screen time over `[start, end]`, grouped by app, most time first. */
export const getUncategorizedApps = async (
  user: string,
  window: { start: Date; end: Date },
  options: { limit: number; titles: number },
  deps: UncategorizedAppsDeps = { getUncategorizedAppTitles },
): Promise<UncategorizedApps> => {
  const rows = await deps.getUncategorizedAppTitles(user, window.start, window.end)
  const byApp = Map.groupBy(rows, (row) => row.activity)
  const apps = [...byApp]
    .map(([activity, appRows]) => toApp(activity, appRows, options.titles))
    .sort(byDurationThen((app) => app.activity))
  return {
    distinct_apps: apps.length,
    items: apps.slice(0, options.limit),
    total_duration_sec: apps.reduce((sum, app) => sum + app.total_duration_sec, 0),
  }
}
