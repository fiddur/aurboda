import { partialMatchKey, type Query, type QueryKey } from '@tanstack/react-query'
import { format, isSameDay, isSameYear, subDays } from 'date-fns'

import { LATEST_NOTIFICATIONS_KEY } from './notification-keys'

/**
 * What every page loads around its own content, or shares with most others. That one of these is there does not make
 * the page one of which something is kept.
 */
const AROUND_THE_PAGE: readonly QueryKey[] = [
  ['activityTypeDefinitions'],
  ['myPlan'],
  LATEST_NOTIFICATIONS_KEY,
  ['running-activities'],
  ['session'],
  ['userSettings'],
]

/** Where one of those is the content of the page, by how its path starts. */
const MADE_OF: readonly { key: QueryKey; path: RegExp }[] = [
  { key: ['userSettings'], path: /^\/(settings$|data-sources\/)/ },
  { key: ['activityTypeDefinitions'], path: /^\/(add$|activity-types$|activity-type\/)/ },
]

const isOwn = (queryKey: QueryKey, path: string): boolean =>
  !AROUND_THE_PAGE.some((key) => partialMatchKey(queryKey, key)) ||
  MADE_OF.some((page) => page.path.test(path) && partialMatchKey(queryKey, page.key))

export type ShownState = 'waiting' | 'nothing' | { since: number | undefined }

type ShownQuery = Pick<Query, 'queryHash' | 'queryKey' | 'state'>

const oldest = (times: number[]): number | undefined => {
  const known = times.filter((time) => time > 0)
  return known.length > 0 ? Math.min(...known) : undefined
}

/** What the page shows without a connection, from the queries it uses and when the kept copies among them were given. */
export const shownState = (
  active: readonly ShownQuery[],
  shownFrom: ReadonlyMap<string, number>,
  path: string,
): ShownState => {
  const own = active.filter(({ queryKey }) => isOwn(queryKey, path))
  const page = own.length > 0 ? own : active
  const shown = page.filter(({ state }) => state.data !== undefined)
  if (shown.length === 0) {
    return page.some(({ state }) => state.status === 'error') ? 'nothing' : 'waiting'
  }
  const keptSince = (queries: readonly ShownQuery[]) =>
    oldest(queries.flatMap(({ queryHash }) => shownFrom.get(queryHash) ?? []))
  return {
    since: keptSince(page) ?? keptSince(active) ?? oldest(shown.map(({ state }) => state.dataUpdatedAt)),
  }
}

/** "at 22:10", "yesterday at 22:10", "28 Dec at 22:10", "28 Dec 2025 at 22:10". */
export const loadedWhen = (at: Date, now: Date): string => {
  const time = format(at, 'HH:mm')
  if (isSameDay(at, now)) return `at ${time}`
  if (isSameDay(at, subDays(now, 1))) return `yesterday at ${time}`
  return `${format(at, isSameYear(at, now) ? 'd MMM' : 'd MMM yyyy')} at ${time}`
}

export const offlineText = (host: string, shown: ShownState, now: Date): string => {
  const lost = `No connection to ${host}.`
  if (shown === 'waiting') return lost
  if (shown === 'nothing') {
    return `${lost} Nothing of this page is kept on this device, so there is nothing to show yet.`
  }
  if (shown.since === undefined) return `${lost} Showing what was loaded before.`
  return `${lost} Showing what was loaded ${loadedWhen(new Date(shown.since), now)}.`
}
