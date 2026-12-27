import {
  type AddRecipeSiteBody,
  addRecipeSiteBodySchema,
  type BaseResponse,
  type CompleteOAuthBody,
  completeOAuthBodySchema,
  type ConnectRecipeSiteResponse,
  type RecipeSearchQuery,
  recipeSearchQuerySchema,
  type RecipeSearchResponse,
  type RecipeSiteResponse,
  type RecipeSitesClientDocument,
  type RecipeSitesResponse,
  type RecipeSiteSuggestionsResponse,
  type UpdateRecipeSiteBody,
  updateRecipeSiteBodySchema,
} from '@aurboda/api-spec'

import {
  connectionFailure,
  type RecipeSiteConnections,
  recipeSiteConnections,
} from '../services/recipes/connection.ts'
import { recipeSiteFailure, type RecipeSitesService, recipeSitesService } from '../services/recipes/sites.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createRecipeSitesRouter = (
  authMiddleware: AnyMiddleware,
  sites: RecipeSitesService = recipeSitesService,
  connections: RecipeSiteConnections = recipeSiteConnections,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, RecipeSitesResponse, unknown, Record<string, never>>(
    '/',
    authMiddleware,
    async (req, res) => {
      res.json({ data: await sites.list(req.user!), success: true })
    },
  )

  router.post<Record<string, never>, RecipeSiteResponse, AddRecipeSiteBody, Record<string, never>>(
    '/',
    authMiddleware,
    validateBody(addRecipeSiteBodySchema),
    async (req, res) => {
      const result = await sites.add(req.user!, req.body.url)
      if (!('site' in result)) {
        const { status, error } = recipeSiteFailure(result.kind)
        return res.status(status).json({ error, success: false })
      }
      res.status(result.kind === 'added' ? 201 : 200).json({ data: result.site, success: true })
    },
  )

  router.get<Record<string, never>, RecipeSiteSuggestionsResponse, unknown, Record<string, never>>(
    '/suggestions',
    authMiddleware,
    async (req, res) => {
      res.json({ data: await sites.suggestions(req.user!), success: true })
    },
  )

  router.get<Record<string, never>, RecipeSearchResponse, unknown, RecipeSearchQuery>(
    '/search',
    authMiddleware,
    validateQuery(recipeSearchQuerySchema),
    async (req, res) => {
      res.json({ data: await sites.search(req.user!, req.query), success: true })
    },
  )

  router.get<Record<string, never>, BaseResponse | RecipeSitesClientDocument, unknown, Record<string, never>>(
    '/oauth/client.json',
    (_req, res) => {
      const document = connections.clientDocument()
      if (!document) {
        const { error, status } = connectionFailure({ kind: 'not_configured' })
        return res.status(status).json({ error, success: false })
      }
      res.set('Cache-Control', 'public, max-age=3600').json(document)
    },
  )

  router.get<Record<string, never>, never>('/oauth/callback', async (req, res) => {
    res.redirect(await connections.callback(req.query))
  })

  router.post<Record<string, never>, RecipeSiteResponse, CompleteOAuthBody, Record<string, never>>(
    '/oauth/complete',
    authMiddleware,
    validateBody(completeOAuthBodySchema),
    async (req, res) => {
      const result = await connections.complete(req.user!, req.body.code, req.body.state)
      if (result.kind !== 'connected') {
        const { error, status } = connectionFailure(result)
        return res.status(status).json({ error, success: false })
      }
      res.json({ data: result.site, success: true })
    },
  )

  router.post<{ id: string }, ConnectRecipeSiteResponse, unknown, Record<string, never>>(
    '/:id/connect',
    authMiddleware,
    async (req, res) => {
      const result = await connections.start(req.user!, req.params.id)
      if (result.kind !== 'started') {
        const { error, status } = connectionFailure(result)
        return res.status(status).json({ error, success: false })
      }
      res.json({ data: { authorize_url: result.authorize_url }, success: true })
    },
  )

  router.post<{ id: string }, RecipeSiteResponse, unknown, Record<string, never>>(
    '/:id/disconnect',
    authMiddleware,
    async (req, res) => {
      const site = await connections.disconnect(req.user!, req.params.id)
      if (!site) return res.status(404).json({ error: 'Recipe site not found', success: false })
      res.json({ data: site, success: true })
    },
  )

  router.patch<{ id: string }, RecipeSiteResponse, UpdateRecipeSiteBody, Record<string, never>>(
    '/:id',
    authMiddleware,
    validateBody(updateRecipeSiteBodySchema),
    async (req, res) => {
      const site = await sites.update(req.user!, req.params.id, req.body)
      if (!site) return res.status(404).json({ error: 'Recipe site not found', success: false })
      res.json({ data: site, success: true })
    },
  )

  router.delete<{ id: string }, BaseResponse, unknown, Record<string, never>>(
    '/:id',
    authMiddleware,
    async (req, res) => {
      if (!(await sites.remove(req.user!, req.params.id))) {
        return res.status(404).json({ error: 'Recipe site not found', success: false })
      }
      res.json({ success: true })
    },
  )

  return router
}
