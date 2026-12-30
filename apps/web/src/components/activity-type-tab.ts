export type ActivityTypeTab = 'overview' | 'settings'

export const ACTIVITY_TYPE_TABS: { key: ActivityTypeTab; label: string }[] = [
  { key: 'overview', label: 'Overview & sessions' },
  { key: 'settings', label: 'Settings & fields' },
]

export const activityTypeTab = (query: Record<string, string | undefined>): ActivityTypeTab =>
  query.tab === 'settings' ? 'settings' : 'overview'

/** The address of a tab of an activity type's page; `embed` is the current query's, kept for the Android app. */
export const activityTypeHref = (
  name: string,
  { embed, tab }: { embed?: string; tab?: ActivityTypeTab } = {},
): string => {
  const params = new URLSearchParams({
    ...(tab === 'settings' ? { tab } : {}),
    ...(embed === undefined ? {} : { embed }),
  }).toString()
  return `/activity-type/${encodeURIComponent(name)}${params && `?${params}`}`
}
