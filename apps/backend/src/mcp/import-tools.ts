/** Admin-only — non-admin callers see a permission error. */

import { importJobsQuerySchema } from '@aurboda/api-spec'
import { z } from 'zod'

import type { CentralDb } from '../services/central-db.ts'

import { startImport } from '../services/imports/runner.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'

export const registerImportTools = (server: McpServer, user: string, centralDb: CentralDb) => {
  const requireAdmin = async (): Promise<string | null> => {
    const isAdmin = await centralDb.isAdmin(user)
    if (!isAdmin) return 'Admin permission required'
    return null
  }

  server.tool(
    'start_livsmedelsverket_import',
    "Start a bulk import of the Livsmedelsverket (Swedish Food Agency) food database into the central shared library. Admin-only. Runs in the background — poll list_import_jobs with the job's id for progress.",
    {},
    async () => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      const job = await startImport(centralDb, 'livsmedelsverket', user)
      return jsonResponse({ data: job, success: true })
    },
  )

  server.tool(
    'list_import_jobs',
    'List recent bulk-import jobs, newest first, or get one by `id`. Admin-only.',
    {
      id: z.string().uuid().optional().describe('Only this import job. Takes nothing else with it'),
      ...importJobsQuerySchema.shape,
    },
    async ({ id, ...params }) => {
      const denied = await requireAdmin()
      if (denied) return errorResponse(denied)
      if (id === undefined) {
        const jobs = await centralDb.listImportJobs(params.source, params.limit ?? 10)
        return jsonResponse({ data: jobs, success: true })
      }
      const untaken = untakenParameters('id', params, [])
      if (untaken) return errorResponse(untaken)
      const job = await centralDb.getImportJobById(id)
      return job ? jsonResponse({ data: job, success: true }) : errorResponse('Import job not found')
    },
  )
}
