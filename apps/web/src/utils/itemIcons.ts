import { activityIconKey, categoryIconKey, type ScreentimeCategory } from '@aurboda/api-spec'

/**
 * The user's icon for an activity type: its id key, else the name keys from before (`item_icons` keyed by the
 * type name or display name). A present id key decides, so `""`, an explicit clear, stops the lookup.
 */
export const activityItemIcon = (
  icons: Record<string, string>,
  activityType: string,
  displayName?: string,
): string | undefined =>
  icons[activityIconKey(activityType)] ??
  icons[activityType] ??
  (displayName === undefined ? undefined : (icons[displayName] ?? icons[displayName.toLowerCase()]))

const samePath = (a: string[], b: string[]): boolean => a.length === b.length && a.every((n, i) => n === b[i])

/**
 * The user's icon for a screen time category path, from the deepest category that has one: its id key, else the
 * path key from before (`category:A > B`). An id key set to `""` clears that level, as an empty path key did.
 */
export const categoryPathIcon = (
  path: string[] | undefined,
  categories: ScreentimeCategory[],
  icons: Record<string, string>,
): string | undefined => {
  if (!path) return undefined
  for (let depth = path.length; depth > 0; depth--) {
    const prefix = path.slice(0, depth)
    const category = categories.find((c) => samePath(c.name, prefix))
    const byId = category ? icons[categoryIconKey(category.id)] : undefined
    const icon = byId ?? icons[`category:${prefix.join(' > ')}`]
    if (icon) return icon
  }
  return undefined
}
