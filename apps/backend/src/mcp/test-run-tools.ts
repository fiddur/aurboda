import { testRunsQuerySchema } from '@aurboda/api-spec'
import { z } from 'zod'

import {
  deleteTestRunById,
  queryTestRuns,
  restoreTestRunById,
  type TestRunDeps,
  testRunDeps,
} from '../services/test-runs.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

const issues = (error: z.ZodError): string => error.issues.map((issue) => issue.message).join('; ')

export const registerTestRunTools = (server: McpServer, user: string, deps: TestRunDeps = testRunDeps) => {
  server.tool(
    'query_test_runs',
    "List the user's runs of Aurboda's built-in tests (reaction-v1: a 3-minute reaction time test; span-v1: a memory span test in the style of Corsi blocks, which writes `memory_span`), newest first, each with the summary the server computed and the metric points it wrote (source `aurboda_tests`, at its start). `include_trials` adds every trial's timing; `deleted` lists deleted runs. Taking a test needs a screen: it is done on the web page /tests.",
    { ...testRunsQuerySchema.shape },
    async (params) => {
      const parsed = testRunsQuerySchema.safeParse(params)
      if (!parsed.success) return errorResponse(issues(parsed.error))
      return jsonResponse({ success: true, test_runs: await queryTestRuns(deps, user, parsed.data) })
    },
  )

  server.tool(
    'delete_test_run',
    'Delete a test run by ID and the metric points it wrote. Restorable for 30 days with restore_test_run.',
    { id: z.string().describe('The test run ID') },
    async ({ id }) => {
      const testRun = await deleteTestRunById(deps, user, id)
      if (!testRun) return errorResponse('Test run not found')
      return jsonResponse({ success: true, test_run: testRun })
    },
  )

  server.tool(
    'restore_test_run',
    'Restore a deleted test run; its metric points are written again.',
    { id: z.string().describe('The test run ID') },
    async ({ id }) => {
      const outcome = await restoreTestRunById(deps, user, id)
      if (!outcome.ok) return errorResponse(outcome.error)
      return jsonResponse({ success: true, test_run: outcome.value })
    },
  )
}
