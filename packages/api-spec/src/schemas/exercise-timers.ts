import { z } from 'zod'

import { baseResponseSchema, createDataArrayResponseSchema, createDataResponseSchema } from './common.ts'
import { timerInputSchema, timerSchema } from './timers.ts'

const exerciseNameSchema = z.string().trim().min(1).max(200).meta({
  description:
    'The logged exercise name (the `exercise` of a strength set), matched ignoring case and surrounding spaces',
  example: 'Dead hang',
})

export const exerciseTimerSchema = z
  .object({
    exercise: z.string().meta({ description: 'The logged exercise name, as stored' }),
    timer: timerSchema,
  })
  .meta({
    description:
      "An exercise's own hold timer: its count-in, sounds and vibration. Its `length_s` and `at_length` are kept but not used: the goal of a hold comes from the set (the planned time, the Seconds field, else the last hold)",
    id: 'ExerciseTimer',
  })

export type ExerciseTimer = z.infer<typeof exerciseTimerSchema>

export const setExerciseTimerBodySchema = z
  .object({
    exercise: exerciseNameSchema,
    timer: timerInputSchema,
  })
  .meta({
    description:
      "Set an exercise's hold timer, replacing the one it had; the server fills a missing timer id. `length_s` and `at_length` are stored as given and not used",
    id: 'SetExerciseTimerBody',
  })

export type SetExerciseTimerBody = z.infer<typeof setExerciseTimerBodySchema>

export const clearExerciseTimerQuerySchema = z
  .object({ exercise: exerciseNameSchema })
  .meta({ description: 'Which exercise goes back to the default hold timer', id: 'ClearExerciseTimerQuery' })

export type ClearExerciseTimerQuery = z.infer<typeof clearExerciseTimerQuerySchema>

export const setExerciseTimerToolSchema = z
  .object({
    exercise: exerciseNameSchema,
    timer: timerInputSchema.nullable().meta({
      description:
        'The timer the exercise gets, or null to remove its own and use the default hold timer again',
    }),
  })
  .meta({
    description: "Input for setting or removing an exercise's hold timer over MCP",
    id: 'SetExerciseTimerToolInput',
  })

export const exerciseTimerResponseSchema = createDataResponseSchema(exerciseTimerSchema).meta({
  id: 'ExerciseTimerResponse',
})

export type ExerciseTimerResponse = z.infer<typeof exerciseTimerResponseSchema>

export const exerciseTimersResponseSchema = createDataArrayResponseSchema(exerciseTimerSchema).meta({
  id: 'ExerciseTimersResponse',
})

export type ExerciseTimersResponse = z.infer<typeof exerciseTimersResponseSchema>

export const clearExerciseTimerResponseSchema = baseResponseSchema
  .extend({
    cleared: z
      .boolean()
      .meta({ description: 'Whether the exercise had a timer of its own; false when it already had none' }),
  })
  .meta({ id: 'ClearExerciseTimerResponse' })

export type ClearExerciseTimerResponse = z.infer<typeof clearExerciseTimerResponseSchema>
