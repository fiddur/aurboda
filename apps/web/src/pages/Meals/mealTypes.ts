import type { MealSlot } from '@aurboda/api-spec'

/**
 * Shared meal-type constants + the dropdown sentinel logic.
 * Pulled out of MealDetail so MealDetail and the meals overview agree
 * on the default custom value by reference, and so the dropdown logic
 * is independently unit-testable.
 */

export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'drink'] as const

export type KnownMealType = (typeof MEAL_TYPES)[number]

/** The day page's slots for a person who has configured none. */
export const DEFAULT_MEAL_SLOTS: MealSlot[] = [
  { name: 'Breakfast', default_hour: 7 },
  { name: 'Lunch', default_hour: 12 },
  { name: 'Snack', default_hour: 15 },
  { name: 'Dinner', default_hour: 18 },
]

/** A meal type to choose, with the hour of its slot when the person has configured one. */
export interface MealTypeChoice {
  type: string
  hour?: number
}

/** The types of the person's meal slots, else the known ones. */
export const mealTypeChoices = (slots: MealSlot[] | null | undefined): MealTypeChoice[] => {
  if (!slots?.length) return MEAL_TYPES.map((type) => ({ type }))
  const hours = new Map<string, number>()
  for (const { default_hour, name } of slots) {
    const type = name.toLowerCase()
    if (!hours.has(type)) hours.set(type, default_hour)
  }
  return [...hours].map(([type, hour]) => ({ hour, type }))
}

const typeByClock = (hour: number): KnownMealType => {
  if (hour < 10) return 'breakfast'
  if (hour < 15) return 'lunch'
  if (hour < 17) return 'snack'
  return hour < 21 ? 'dinner' : 'snack'
}

/** The meal type to propose at this time of day: the slot nearest in time, else by fixed hours. */
export const mealTypeForTime = (date: Date, types: MealTypeChoice[]): string => {
  const now = date.getHours() + date.getMinutes() / 60
  const timed = types.flatMap(({ hour, type }) =>
    hour === undefined ? [] : [{ distance: Math.abs(hour - now), type }],
  )
  if (timed.length > 0) return timed.reduce((a, b) => (b.distance < a.distance ? b : a)).type
  return typeByClock(date.getHours())
}

/**
 * When a new meal took place. Today's meal that the clock proposes is being eaten now; any other gets
 * the hour of its slot, as on the day page.
 */
export const newMealTime = (day: Date, type: string, types: MealTypeChoice[], now: Date): Date => {
  const isNow = day.toDateString() === now.toDateString() && type === mealTypeForTime(now, types)
  if (isNow) return now
  const slotHour = types.find((choice) => choice.type === type)?.hour
  const defaultHour = DEFAULT_MEAL_SLOTS.find(({ name }) => name.toLowerCase() === type)?.default_hour
  const time = new Date(day)
  time.setHours(slotHour ?? defaultHour ?? 12, 0, 0, 0)
  return time
}

/**
 * The value committed when the user selects "Other..." while not already
 * in custom mode. It's a real string the backend will accept; the editor
 * input below the dropdown lets the user refine it from there.
 */
export const DEFAULT_CUSTOM_TYPE = 'other'

/** A meal type as the page shows it. */
export const mealTypeLabel = (type: string): string => type.charAt(0).toUpperCase() + type.slice(1)

/** What a meal is called where food is added to it: its name, else its type. */
export const mealLabelOf = (name: string | undefined, type: string | undefined): string =>
  name?.trim() || mealTypeLabel(type || DEFAULT_CUSTOM_TYPE)

/** Sentinel value used by the <select> for "Other..." */
export const CUSTOM_SENTINEL = '__custom'

/**
 * Decide what the editor's onChange should fire given the current value
 * and the option the user just picked from the dropdown.
 *
 * Returns the new value to commit, or `null` when the selection is a
 * no-op (picking "Other..." while already in custom mode — keeping the
 * user's existing custom string instead of clobbering it).
 */
export const resolveMealTypeChange = (current: string, selected: string): string | null => {
  if (selected !== CUSTOM_SENTINEL) return selected
  // Already in custom mode — picking "Other..." again shouldn't replace
  // a meaningful custom value (e.g. "midnight snack") with the default.
  if (!(MEAL_TYPES as readonly string[]).includes(current)) return null
  return DEFAULT_CUSTOM_TYPE
}
