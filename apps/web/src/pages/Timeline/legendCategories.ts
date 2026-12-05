import type { ActivityTypeDefinition } from '../../state/api'
import type { ChartItem, Column } from './types'

import { TAG_SOURCE_COLORS } from '../../theme'
import { rootTypeOf } from './activityMerge'

/**
 * The Activity-side legend has a curated layer (sleep_rest / meditation /
 * exercise / other / calendar / meal) plus, in the horizontal layout where
 * screen time is also drawn as blocks in the Activity lane, a `screentime`
 * umbrella toggle and one dynamic sub-toggle per top-level screentime category
 * (e.g. `Work`, `Media`, `Comms`). Dynamic keys use the
 * `screentime:<top-level-slug>` namespace so they coexist with the static
 * union below. `screen_time_h` toggles the stacked screen time bars in the
 * Metrics track of both layouts.
 */
export type LegendCategory =
  // Top-level track toggles
  | 'music'
  | 'activity'
  | 'metrics'
  | 'location'
  | 'comments'
  | 'important_dates'
  // Activity sub-toggles (curated)
  | 'sleep_rest' // replaces sleep+nap+rest
  | 'meditation'
  | 'exercise'
  | 'other'
  | 'calendar'
  | 'meal'
  | 'screentime' // horizontal only: the screen time blocks in the Activity lane
  // Metrics sub-toggles
  | 'hr'
  | 'hrv'
  | 'stress'
  | 'steps'
  | 'calories'
  | 'training_load' // horizontal only
  | 'screen_time_h' // screentime stacked bars
  // Dynamic per-top-level screentime category (e.g. "screentime:work").
  | `screentime:${string}`

// Legacy category names for URL hash backward compatibility.
export const LEGACY_CATEGORY_MAP: Record<string, LegendCategory> = {
  nap: 'sleep_rest',
  rest: 'sleep_rest',
  sleep: 'sleep_rest',
}

/** The vertical layout's item columns; screen time is drawn as bars in its Metrics track, not as a column. */
export const ITEM_COLUMNS: Column[] = ['Activity', 'Location', 'Comments']

const SCREENTIME_SUB_PREFIX = 'screentime:' as const

export const screentimeSubKey = (topLevelSlug: string): LegendCategory =>
  `${SCREENTIME_SUB_PREFIX}${topLevelSlug}` as LegendCategory

export const isScreentimeSubKey = (cat: string): boolean => cat.startsWith(SCREENTIME_SUB_PREFIX)

const STATIC_CATEGORY_MATCHERS: Record<
  Exclude<LegendCategory, `screentime:${string}`>,
  (item: ChartItem) => boolean
> = {
  activity: (item) => item.column === 'Activity' || item.column === 'Screen Time',
  calendar: (item) => item.column === 'Activity' && item.color === TAG_SOURCE_COLORS.calendar,
  calories: () => false, // metrics sub-toggles handled at draw level
  comments: (item) => item.column === 'Comments',
  important_dates: () => false, // all-day markers, filtered where they are built
  exercise: (item) => item.column === 'Activity' && item.activity_type === 'exercise',
  hr: () => false,
  hrv: () => false,
  stress: () => false,
  location: (item) => item.column === 'Location',
  meal: (item) => item.entity_type === 'meal',
  meditation: (item) => item.column === 'Activity' && item.activity_type === 'meditation',
  metrics: () => false, // metrics track controlled via sub-toggles at draw level
  music: (item) => item.column === 'Music',
  // The Screen Time column is the source of truth post-routing fix: legacy
  // `screentime` activities and all derived screentime types both land here.
  screentime: (item) => item.column === 'Screen Time',
  sleep_rest: (item) =>
    item.column === 'Activity' && ['sleep', 'nap', 'rest'].includes(item.activity_type ?? ''),
  steps: () => false,
  other: (item) =>
    item.column === 'Activity' &&
    item.entity_type === 'activity' &&
    item.color !== TAG_SOURCE_COLORS.calendar &&
    !item.activity_type,
  screen_time_h: () => false, // screentime bars controlled at draw level
  training_load: () => false,
}

/**
 * Top-level screentime categories visible in the legend, ordered alphabetically
 * by label. Built from the activity_type_definitions tree intersected with the
 * slugs that appear on at least one screentime_categories row, then filtered
 * to those whose `parent_type` is unset (the roots of each category subtree).
 *
 * Assumption: every top-level screentime grouping the user wants in the legend
 * has its own `screentime_categories` row whose `activity_type_name` resolves
 * to a top-level (`parent_type=null`) type def. If a user only configured
 * leaf-level categories (e.g. a `Programming` category but no parent `Work`),
 * no per-top-level sub-toggles will appear — the umbrella `screentime` toggle
 * still works as a single hide-everything switch. Restructure follow-up if
 * this assumption gets in the way (#721 makes it moot anyway).
 */
export interface ScreentimeSubEntry {
  /** The top-level activity_type slug (e.g. "work"). */
  type: string
  label: string
  color: string
  legendKey: LegendCategory
}

export const buildScreentimeSubEntries = (
  typeDefs: ActivityTypeDefinition[],
  screentimeDerivedTypes: ReadonlySet<string>,
): ScreentimeSubEntry[] =>
  typeDefs
    .filter((d) => screentimeDerivedTypes.has(d.name) && !d.parent_type && d.show_on_timeline !== false)
    .map((d) => ({
      color: d.color,
      label: d.display_name,
      legendKey: screentimeSubKey(d.name),
      type: d.name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label))

/** Map of LegendCategory → matcher. Static keys are exhaustive; dynamic keys are present only when their corresponding sub-entry exists. */
export type CategoryMatchers = Record<
  Exclude<LegendCategory, `screentime:${string}`>,
  (item: ChartItem) => boolean
> & {
  [K in `screentime:${string}`]?: (item: ChartItem) => boolean
}

/**
 * Build the matcher set including dynamic screentime sub-toggle entries.
 * Each `screentime:<top-level>` entry matches a Screen Time-column item whose
 * activity_type's root (via parent_type walk) equals the top-level slug.
 */
export const buildCategoryMatchers = (
  typeDefsMap: ReadonlyMap<string, { parent_type?: string }>,
  screentimeSubEntries: ScreentimeSubEntry[],
): CategoryMatchers => {
  const matchers = { ...STATIC_CATEGORY_MATCHERS } as CategoryMatchers
  for (const entry of screentimeSubEntries) {
    const topLevel = entry.type
    matchers[entry.legendKey] = (item) =>
      item.column === 'Screen Time' &&
      Boolean(item.activity_type) &&
      rootTypeOf(item.activity_type!, typeDefsMap) === topLevel
  }
  return matchers
}
