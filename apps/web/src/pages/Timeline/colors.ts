import type { Activity } from '../../state/api'

import {
  EXERCISE_ZONE_COLORS,
  OTHER_COLOR,
  PLACE_COLORS,
  PRODUCTIVITY_COLORS,
  TAG_SOURCE_COLORS,
} from '../../theme'

export const getPlaceColor = (name: string, allNames: string[]): string => {
  if (!name || name === 'Travel' || name === 'Unknown') return OTHER_COLOR
  const index = allNames.indexOf(name)
  return PLACE_COLORS[index % PLACE_COLORS.length]!
}

export const getExerciseColor = (activity: Activity): string => {
  const zones = activity.hr_zone_secs
  if (!zones) return EXERCISE_ZONE_COLORS[0]!
  let maxZone = 0
  let maxSecs = 0
  for (let z = 0; z <= 5; z++) {
    const secs = (zones as Record<number, number>)[z] ?? 0
    if (secs > maxSecs) {
      maxSecs = secs
      maxZone = z
    }
  }
  return EXERCISE_ZONE_COLORS[maxZone] ?? EXERCISE_ZONE_COLORS[0]!
}

export const getActivityColor = (activity: Activity): string =>
  TAG_SOURCE_COLORS[activity.source ?? 'default'] ?? TAG_SOURCE_COLORS.default!

export const getProductivityColor = (score: number | undefined): string =>
  PRODUCTIVITY_COLORS[score ?? 0] ?? PRODUCTIVITY_COLORS[0]!

export const resolveCategoryIcon = (
  resolvedCategory: string[] | undefined,
  itemIcons: Record<string, string>,
): string | undefined => {
  if (!resolvedCategory || resolvedCategory.length === 0) return undefined
  for (let depth = resolvedCategory.length; depth > 0; depth--) {
    const path = resolvedCategory.slice(0, depth).join(' > ')
    const icon = itemIcons[`category:${path}`]
    if (icon) return icon
  }
  return undefined
}
