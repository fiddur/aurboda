import {
  type SetTrainingInstructionsBody,
  setTrainingInstructionsBodySchema,
  type TrainingInstructionsResponse,
} from '@aurboda/api-spec'

import {
  createTrainingInstructionsService,
  type TrainingInstructionsService,
} from '../services/training-instructions.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

export const createTrainingInstructionsRouter = (
  authMiddleware: AnyMiddleware,
  service: TrainingInstructionsService = createTrainingInstructionsService(),
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, TrainingInstructionsResponse>('/', authMiddleware, async (req, res) => {
    res.json({ data: await service.get(req.user!), success: true })
  })

  router.put<Record<string, never>, TrainingInstructionsResponse, SetTrainingInstructionsBody>(
    '/',
    authMiddleware,
    validateBody(setTrainingInstructionsBodySchema),
    async (req, res) => {
      res.json({ data: await service.set(req.user!, req.body.text), success: true })
    },
  )

  return router
}
