import {
  type AddTestRunBody,
  addTestRunBodySchema,
  type TestRunResponse,
  type TestRunsQuery,
  testRunsQuerySchema,
  type TestRunsResponse,
} from '@aurboda/api-spec'

import {
  addTestRun,
  deleteTestRunById,
  queryTestRuns,
  restoreTestRunById,
  type TestRunDeps,
  testRunDeps,
} from '../services/test-runs.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createTestRunsRouter = (
  authMiddleware: AnyMiddleware,
  deps: TestRunDeps = testRunDeps,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, TestRunsResponse, unknown, TestRunsQuery>(
    '/',
    authMiddleware,
    validateQuery(testRunsQuerySchema),
    async (req, res) => {
      res.json({ success: true, test_runs: await queryTestRuns(deps, req.user!, req.query) })
    },
  )

  router.post<Record<string, never>, TestRunResponse, AddTestRunBody>(
    '/',
    authMiddleware,
    validateBody(addTestRunBodySchema),
    async (req, res) => {
      const outcome = await addTestRun(deps, req.user!, req.body)
      if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error, success: false })
      res.json({ ...outcome.value, success: true })
    },
  )

  router.delete<{ id: string }, TestRunResponse>('/:id', authMiddleware, async (req, res) => {
    const testRun = await deleteTestRunById(deps, req.user!, req.params.id)
    if (!testRun) return res.status(404).json({ error: 'Test run not found', success: false })
    res.json({ success: true, test_run: testRun })
  })

  router.post<{ id: string }, TestRunResponse>('/:id/restore', authMiddleware, async (req, res) => {
    const outcome = await restoreTestRunById(deps, req.user!, req.params.id)
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error, success: false })
    res.json({ success: true, test_run: outcome.value })
  })

  return router
}
