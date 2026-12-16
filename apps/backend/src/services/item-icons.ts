import { activityIconKey, categoryIconKey } from '@aurboda/api-spec'

import { activityTypeKey, legacyActivityTypeKey } from './activity-type-name.ts'

export interface ItemIconIndex {
  types: { name: string; display_name: string; aliases: string[] }[]
  categories: { id: string; name: string[] }[]
}

export interface RekeyedItemIcons {
  icons: Record<string, string>
  rekeyed: number
  discarded: number
  dropped: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** `activity:`, `exercise:`, `meal:` and any other lowercase word and colon; a display name such as "Coffee" has none. */
const PREFIXED = /^[a-z_]+:/

const CATEGORY_PREFIX = categoryIconKey('')

const resolveType = (key: string, types: ItemIconIndex['types']): string | undefined => {
  const named = (name: string) => types.find((t) => t.name === name)?.name
  const legacy = legacyActivityTypeKey(key)
  const lower = key.toLowerCase()
  return (
    named(key) ??
    (legacy === 'unknown' ? undefined : named(legacy)) ??
    types.find((t) => t.aliases.includes(lower))?.name ??
    named(activityTypeKey(key)) ??
    types.find((t) => t.display_name.toLowerCase() === lower)?.name
  )
}

const resolveCategory = (path: string, categories: ItemIconIndex['categories']): string | undefined => {
  const lower = path.toLowerCase()
  return (
    categories.find((c) => c.name.join(' > ') === path) ??
    categories.find((c) => c.name.join(' > ').toLowerCase() === lower)
  )?.id
}

/** The id key a name key stands for; the key itself when it is already one; undefined when it names no item. */
const idKeyFor = (key: string, index: ItemIconIndex): string | undefined => {
  if (key.startsWith(CATEGORY_PREFIX)) {
    const rest = key.slice(CATEGORY_PREFIX.length)
    if (UUID.test(rest)) return key
    const id = resolveCategory(rest, index.categories)
    return id === undefined ? undefined : categoryIconKey(id)
  }
  if (PREFIXED.test(key)) return key
  const type = resolveType(key, index.types)
  return type === undefined ? undefined : activityIconKey(type)
}

/**
 * `item_icons` with every name key (a tag display name, a category path) moved to the id key of the item it
 * names, so a renamed item keeps its icon. An id key already present wins over a name key for the same item,
 * and among name keys the first wins; a name key that loses is counted as `discarded`. A name key that names no item is dropped when `dropUnmatched`, else
 * kept. A second run changes nothing.
 */
export const rekeyItemIcons = (
  icons: Record<string, string>,
  index: ItemIconIndex,
  { dropUnmatched }: { dropUnmatched: boolean },
): RekeyedItemIcons => {
  const result: Record<string, string> = {}
  const legacy: [string, string, string | undefined][] = []
  for (const [key, icon] of Object.entries(icons)) {
    const idKey = idKeyFor(key, index)
    if (idKey === key) result[key] = icon
    else legacy.push([key, icon, idKey])
  }
  let rekeyed = 0
  let discarded = 0
  let dropped = 0
  for (const [key, icon, idKey] of legacy) {
    if (idKey !== undefined && idKey in result) {
      discarded++
    } else if (idKey !== undefined) {
      result[idKey] = icon
      rekeyed++
    } else if (dropUnmatched) {
      dropped++
    } else {
      result[key] = icon
    }
  }
  return { discarded, dropped, icons: result, rekeyed }
}

/** The icons with the renamed type's icon (by id key, else its plain name from before) under its new id key; undefined when it has none. */
export const renamedActivityIcons = (
  icons: Record<string, string>,
  oldName: string,
  newName: string,
): Record<string, string> | undefined => {
  const oldKey = activityIconKey(oldName)
  const icon = icons[oldKey] ?? icons[oldName]
  if (icon === undefined) return undefined
  const moved = { ...icons }
  delete moved[oldKey]
  delete moved[oldName]
  moved[activityIconKey(newName)] = icon
  return moved
}

/**
 * The icons without the merged-away type's (by id key, else its plain name from before), which moves to the
 * target's id key when the target has none; undefined when the source has none.
 */
export const mergedActivityIcons = (
  icons: Record<string, string>,
  source: string,
  target: string,
): Record<string, string> | undefined => {
  const sourceKey = activityIconKey(source)
  const icon = icons[sourceKey] ?? icons[source]
  if (icon === undefined) return undefined
  const merged = { ...icons }
  delete merged[sourceKey]
  delete merged[source]
  const targetKey = activityIconKey(target)
  if (merged[targetKey] === undefined && merged[target] === undefined) merged[targetKey] = icon
  return merged
}

/** The icons without those of the given categories; undefined when none of them has one. */
export const withoutCategoryIcons = (
  icons: Record<string, string>,
  ids: readonly string[],
): Record<string, string> | undefined => {
  const keys = ids.map(categoryIconKey).filter((key) => key in icons)
  if (keys.length === 0) return undefined
  return Object.fromEntries(Object.entries(icons).filter(([key]) => !keys.includes(key)))
}
