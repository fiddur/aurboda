import {
  type AddRecipeSiteBody,
  addRecipeSiteBodySchema,
  type BaseResponse,
  type RecipeSearchQuery,
  recipeSearchQuerySchema,
  type RecipeSearchResponse,
  type RecipeSiteResponse,
  type RecipeSitesResponse,
  type RecipeSiteSuggestionsResponse,
  type UpdateRecipeSiteBody,
  updateRecipeSiteBodySchema,
} from '@aurboda/api-spec'

import { recipeSiteFailure, type RecipeSitesService, recipeSitesService } from '../services/recipes/sites.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createRecipeSitesRouter = (
  authMiddleware: AnyMiddleware,
  sites: RecipeSitesService = recipeSitesService,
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
