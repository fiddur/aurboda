/**
 * Oura's workout `activity` names mapped to the snake_case exercise types Aurboda shares with Health Connect, as the
 * Strava sync maps its sport types. An unmapped name becomes its snake_case form, created on the fly as an exercise.
 */
const ouraWorkoutActivityMap: Record<string, string> = {
  cycling: 'biking',
  hiit: 'high_intensity_interval_training',
  indoor_cycling: 'biking_stationary',
  other: 'other_workout',
  strength_training: 'strength_training',
  swimming: 'swimming_pool',
  treadmill_running: 'running_treadmill',
  weight_training: 'strength_training',
}

const toSnakeCase = (name: string): string =>
  name
    .trim()
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replaceAll(/[\s-]+/g, '_')
    .toLowerCase()

export const mapOuraWorkoutActivity = (activity: string | null | undefined): string => {
  const name = toSnakeCase(activity ?? '')
  if (name === '') return 'other_workout'
  return ouraWorkoutActivityMap[name] ?? name
}
