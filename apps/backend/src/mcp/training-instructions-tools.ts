import { setTrainingInstructionsBodySchema } from '@aurboda/api-spec'

import {
  createTrainingInstructionsService,
  type TrainingInstructionsService,
} from '../services/training-instructions.ts'
import { jsonResponse, type McpServer } from './helpers.ts'

export const registerTrainingInstructionsTools = (
  server: McpServer,
  user: string,
  service: TrainingInstructionsService = createTrainingInstructionsService(),
) => {
  server.tool(
    'get_training_instructions',
    "Read the user's training instructions: the text they wrote once for anyone planning their training (goals, split, equipment at hand, injuries to work around). Read it before create_strength_plan or update_strength_plan and plan by it. An empty `text` means none are written.",
    {},
    async () => jsonResponse(await service.get(user)),
  )

  server.tool(
    'set_training_instructions',
    "Replace the user's training instructions with `text` (at most 10000 characters; an empty text clears them). It replaces the whole text, so read get_training_instructions first and keep what the user did not ask to change. Change it only when the user asks.",
    { ...setTrainingInstructionsBodySchema.shape },
    async ({ text }) => jsonResponse(await service.set(user, text)),
  )
}
