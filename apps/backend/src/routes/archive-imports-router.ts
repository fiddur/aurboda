import {
  type ArchiveImportCheckResponse,
  type ArchiveImportFileResponse,
  type ArchiveImportItemsQuery,
  archiveImportItemsQuerySchema,
  type ArchiveImportItemsResponse,
  type ArchiveImportRunResponse,
  type ArchiveImportRunsResponse,
  type ArchiveImportsQuery,
  archiveImportsQuerySchema,
  type ArchiveImportSourcesResponse,
  type CheckArchiveImportPathsBody,
  checkArchiveImportPathsBodySchema,
  type ImportArchiveFileBody,
  importArchiveFileBodySchema,
  type StartArchiveImportBody,
  startArchiveImportBodySchema,
} from '@aurboda/api-spec'

import {
  type ArchiveImportDeps,
  checkArchiveImportPaths,
  completeArchiveImport,
  getArchiveImport,
  importArchiveFile,
  listArchiveImportItems,
  listArchiveImports,
  listArchiveImportSources,
  startArchiveImport,
} from '../services/archive-imports/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createArchiveImportsRouter = (
  authMiddleware: AnyMiddleware,
  deps: ArchiveImportDeps,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, ArchiveImportSourcesResponse>('/sources', authMiddleware, (_req, res) => {
    res.json({ data: listArchiveImportSources(), success: true })
  })

  router.get<Record<string, never>, ArchiveImportRunsResponse, unknown, ArchiveImportsQuery>(
    '/',
    authMiddleware,
    validateQuery(archiveImportsQuerySchema),
    async (req, res) => {
      res.json({ data: await listArchiveImports(req.user!, req.query, deps), success: true })
    },
  )

  router.post<Record<string, never>, ArchiveImportRunResponse, StartArchiveImportBody>(
    '/',
    authMiddleware,
    validateBody(startArchiveImportBodySchema),
    async (req, res) => {
      res
        .status(201)
        .json({ data: await startArchiveImport(req.user!, req.body.source, deps), success: true })
    },
  )

  router.get<{ id: string }, ArchiveImportRunResponse>('/:id', authMiddleware, async (req, res) => {
    const result = await getArchiveImport(req.user!, req.params.id, deps)
    if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
    res.json({ data: result.value, success: true })
  })

  router.get<{ id: string }, ArchiveImportItemsResponse, unknown, ArchiveImportItemsQuery>(
    '/:id/items',
    authMiddleware,
    validateQuery(archiveImportItemsQuerySchema),
    async (req, res) => {
      const result = await listArchiveImportItems(req.user!, req.params.id, req.query, deps)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ data: result.value, success: true })
    },
  )

  router.post<{ id: string }, ArchiveImportCheckResponse, CheckArchiveImportPathsBody>(
    '/:id/check',
    authMiddleware,
    validateBody(checkArchiveImportPathsBodySchema),
    async (req, res) => {
      const result = await checkArchiveImportPaths(req.user!, req.params.id, req.body.paths, deps)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ data: result.value, success: true })
    },
  )

  router.post<{ id: string }, ArchiveImportFileResponse, ImportArchiveFileBody>(
    '/:id/files',
    authMiddleware,
    validateBody(importArchiveFileBodySchema),
    async (req, res) => {
      const result = await importArchiveFile(req.user!, req.params.id, req.body, deps)
      if (!result.ok) {
        if (result.retry_after_seconds !== undefined) {
          res.set('Retry-After', String(result.retry_after_seconds))
        }
        return res.status(result.status).json({ error: result.error, success: false })
      }
      res.json({ data: result.value, success: true })
    },
  )

  router.post<{ id: string }, ArchiveImportRunResponse>('/:id/complete', authMiddleware, async (req, res) => {
    const result = await completeArchiveImport(req.user!, req.params.id, deps)
    if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
    res.json({ data: result.value, success: true })
  })

  return router
}
