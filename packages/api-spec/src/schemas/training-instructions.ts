import { z } from 'zod'

import { createDataResponseSchema, iso8601DateTimeSchema } from './common.ts'

export const TRAINING_INSTRUCTIONS_MAX_LENGTH = 10_000

export const trainingInstructionsSchema = z
  .object({
    text: z.string().meta({
      description:
        "The user's training instructions: goals, split, equipment at hand, injuries to work around. Empty when none are written.",
    }),
    updated_at: iso8601DateTimeSchema.nullable().meta({
      description: 'When they were last written; null when there are none.',
    }),
  })
  .meta({
    description:
      'Private text the user writes once for anyone planning their training; an assistant reads it before planning a workout. Never shared or federated',
    id: 'TrainingInstructions',
  })

export type TrainingInstructions = z.infer<typeof trainingInstructionsSchema>

export const setTrainingInstructionsBodySchema = z
  .object({
    text: z
      .string()
      .max(TRAINING_INSTRUCTIONS_MAX_LENGTH)
      .meta({
        description: `The whole text, at most ${TRAINING_INSTRUCTIONS_MAX_LENGTH} characters`,
      }),
  })
  .meta({
    description: 'Replaces the whole text; an empty or blank text clears it',
    id: 'SetTrainingInstructionsBody',
  })

export type SetTrainingInstructionsBody = z.infer<typeof setTrainingInstructionsBodySchema>

export const trainingInstructionsResponseSchema = createDataResponseSchema(trainingInstructionsSchema).meta({
  id: 'TrainingInstructionsResponse',
})

export type TrainingInstructionsResponse = z.infer<typeof trainingInstructionsResponseSchema>
