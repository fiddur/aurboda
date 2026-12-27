import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  addRecipeSiteBodySchema,
  recipeSearchQuerySchema,
  recipeSearchResponseSchema,
  recipeSiteResponseSchema,
  recipeSitesResponseSchema,
  recipeSiteSuggestionsResponseSchema,
  updateRecipeSiteBodySchema,
} from '../schemas/recipes.ts'
import { deleteResponseSchema, errorResponse } from './responses.ts'

const recipeSiteIdPathSchema = z.object({
  id: z.string().uuid().meta({ description: 'Recipe site ID' }),
})

/** A function: a shared object becomes YAML aliases, of which the Kotlin generator reads at most 50. */
const siteResponse = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: recipeSiteResponseSchema } },
  description,
})

export const paths: ZodOpenApiPathsObject = {
  '/recipe-sites': {
    get: {
      description:
        "The person's recipe sites, in their order. `search_kind` is null for a site that is not searched.",
      responses: {
        200: {
          content: { 'application/json': { schema: recipeSitesResponseSchema } },
          description: 'The sites',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List recipe sites',
      tags: ['Food items'],
    },
    post: {
      description:
        'Add a recipe site by any address at it. The server reads the site to name it and to see whether it is a Byggvir collection, which can be searched. A site that is already listed is returned as it is. At most 20 sites can be listed.',
      requestBody: { content: { 'application/json': { schema: addRecipeSiteBodySchema } } },
      responses: {
        200: siteResponse('The site, which was listed already'),
        201: siteResponse('The new site'),
        400: errorResponse('Invalid body, or not a public https address'),
        409: errorResponse('20 sites are listed already'),
        429: errorResponse('More than 30 recipes and sites read in a minute'),
        502: errorResponse('The site could not be read'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add recipe site',
      tags: ['Food items'],
    },
  },
  '/recipe-sites/search': {
    get: {
      description:
        'Search the recipe sites that can be searched, all at once. A site that fails says so in its own `status`. Answers are kept for five minutes; a search that has to ask a site counts as one of the 30 recipes a person can read a minute, and past that `rate_limited` is true and the sites that were not asked are `failed`.',
      requestParams: { query: recipeSearchQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: recipeSearchResponseSchema } },
          description: 'The recipes found, by site',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Search recipe sites',
      tags: ['Food items'],
    },
  },
  '/recipe-sites/suggestions': {
    get: {
      description:
        'The sites the person has imported recipes from that are not in their list, the latest used first.',
      responses: {
        200: {
          content: { 'application/json': { schema: recipeSiteSuggestionsResponseSchema } },
          description: 'The suggested sites',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List recipe site suggestions',
      tags: ['Food items'],
    },
  },
  '/recipe-sites/{id}': {
    delete: {
      description: 'Remove a recipe site from the list. Foods imported from it stay.',
      requestParams: { path: recipeSiteIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Removed',
        },
        404: errorResponse('Recipe site not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Remove recipe site',
      tags: ['Food items'],
    },
    patch: {
      description: 'Rename a recipe site or change its place in the list.',
      requestBody: { content: { 'application/json': { schema: updateRecipeSiteBodySchema } } },
      requestParams: { path: recipeSiteIdPathSchema },
      responses: {
        200: siteResponse('The changed site'),
        400: errorResponse('Invalid body'),
        404: errorResponse('Recipe site not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update recipe site',
      tags: ['Food items'],
    },
  },
}
