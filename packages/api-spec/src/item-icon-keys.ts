/** The `item_icons` key of an activity type, by its `name`, so a new display name keeps the icon. */
export const activityIconKey = (name: string): string => `activity:${name}`

/** The `item_icons` key of a screen time category, by its id, so a renamed category keeps the icon. */
export const categoryIconKey = (id: string): string => `category:${id}`

export const ITEM_ICON_PREFIXES = ['activity:', 'category:', 'exercise:', 'meal:'] as const
