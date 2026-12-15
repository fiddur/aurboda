import { type ExerciseTypeName, isExerciseActivityType } from '@aurboda/api-spec'

import { ancestorsByType, typeAndAncestors } from './correlations/type-family.ts'

export interface WorkoutTypeDefinition {
  name: string
  display_category: string
  parent_type?: string | null
}

/** Types that are, or descend from, `exercise`, a Health Connect exercise subtype or a type in the exercise category. */
export const workoutTypeNames = (definitions: readonly WorkoutTypeDefinition[]): string[] => {
  const ancestors = ancestorsByType(definitions)
  const categoryOf = new Map(definitions.map((d) => [d.name, d.display_category]))
  const isWorkoutItself = (type: string): boolean =>
    isExerciseActivityType(type) || categoryOf.get(type) === 'exercise'
  const names = new Set(['exercise'])
  for (const { name } of definitions) {
    if (typeAndAncestors(name, ancestors).some(isWorkoutItself)) names.add(name)
  }
  return [...names]
}

/**
 * Workouts done as one continuous effort, where a long stretch in zone 2 is endurance; a strength session, a class,
 * a ball game or intervals can keep the heart rate up as long without being steady.
 */
export const ENDURANCE_WORKOUT_TYPES: readonly ExerciseTypeName[] = [
  'biking',
  'biking_stationary',
  'elliptical',
  'hiking',
  'ice_skating',
  'paddling',
  'rowing',
  'rowing_machine',
  'running',
  'running_treadmill',
  'skating',
  'skiing',
  'snowshoeing',
  'stair_climbing',
  'stair_climbing_machine',
  'swimming_open_water',
  'swimming_pool',
  'walking',
  'wheelchair',
]

/** The endurance workout types and every type that descends from one. */
export const enduranceWorkoutTypeNames = (definitions: readonly WorkoutTypeDefinition[]): string[] => {
  const ancestors = ancestorsByType(definitions)
  const endurance = new Set<string>(ENDURANCE_WORKOUT_TYPES)
  const names = new Set<string>(ENDURANCE_WORKOUT_TYPES)
  for (const { name } of definitions) {
    if (typeAndAncestors(name, ancestors).some((t) => endurance.has(t))) names.add(name)
  }
  return [...names]
}
