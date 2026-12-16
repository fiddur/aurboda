import {
  type ClearExerciseTimerQuery,
  clearExerciseTimerQuerySchema,
  type ClearExerciseTimerResponse,
  type ExerciseTimerResponse,
  type ExerciseTimersResponse,
  type SetExerciseTimerBody,
  setExerciseTimerBodySchema,
} from '@aurboda/api-spec'

import { createExerciseTimersService, type ExerciseTimersService } from '../services/exercise-timers.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createExerciseTimersRouter = (
  authMiddleware: AnyMiddleware,
  service: ExerciseTimersService = createExerciseTimersService(),
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, ExerciseTimersResponse>('/', authMiddleware, async (req, res) => {
    res.json({ data: await service.list(req.user!), success: true })
  })

  router.put<Record<string, never>, ExerciseTimerResponse, SetExerciseTimerBody>(
    '/',
    authMiddleware,
    validateBody(setExerciseTimerBodySchema),
    async (req, res) => {
      res.json({ data: await service.set(req.user!, req.body), success: true })
    },
  )

  router.delete<Record<string, never>, ClearExerciseTimerResponse, unknown, ClearExerciseTimerQuery>(
    '/',
    authMiddleware,
    validateQuery(clearExerciseTimerQuerySchema),
    async (req, res) => {
      const { cleared } = await service.clear(req.user!, req.query.exercise)
      res.json({ cleared, success: true })
    },
  )

  return router
}
