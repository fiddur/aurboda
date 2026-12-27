import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  addRecipeSiteBodySchema,
  connectRecipeSiteResponseSchema,
  recipeSearchQuerySchema,
  recipeSearchResponseSchema,
  recipeSiteResponseSchema,
  recipeSitesClientDocumentSchema,
  recipeSitesResponseSchema,
  recipeSiteSuggestionsResponseSchema,
  updateRecipeSiteBodySchema,
} from '../schemas/recipes.ts'
import { completeOAuthBodySchema } from '../schemas/sync.ts'
import { deleteResponseSchema, errorResponse } from './responses.ts'

const recipeSiteIdPathSchema = z.object({
  id: z.string().uuid().meta({ description: 'Recipe site ID' }),
})

const signInCallbackQuerySchema = z.object({
  code: z.string().optional().meta({ description: 'The authorization code the collection returned' }),
  error: z.string().optional().meta({ description: 'Set when the person declined or it failed' }),
  iss: z.string().optional().meta({ description: 'The issuer of the collection that answered (RFC 9207)' }),
  state: z.string().optional().meta({ description: 'The state the sign-in was started with' }),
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
  '/recipe-sites/oauth/callback': {
    get: {
      description:
        'Where a Byggvir collection sends the browser back to after a sign-in. It signs nobody in, since the redirect carries no Aurboda login: it checks the state, and `iss` against the collection the sign-in was started at, and redirects to `/recipe-sites?site_code=…&site_state=…` for the signed-in page to finish with the complete endpoint, or to `/recipe-sites?error=<code>` with `auth_failed`, `not_configured` or `invalid_state`.',
      requestParams: { query: signInCallbackQuerySchema },
      responses: { 302: { description: 'Redirect to the recipe sites page' } },
      summary: 'Recipe site redirect target',
      tags: ['Food items'],
      'x-audience': 'login',
    },
  },
  '/recipe-sites/oauth/client.json': {
    get: {
      description:
        "The Client ID Metadata Document of this server. Its address is the `client_id` Aurboda signs in to Byggvir collections with, and the collection's server reads it. Public, kept for an hour.",
      responses: {
        200: {
          content: { 'application/json': { schema: recipeSitesClientDocumentSchema } },
          description: 'The document',
        },
        503: errorResponse('Signing in to collections is not set up on this server'),
      },
      summary: 'Get the recipe site client metadata',
      tags: ['Food items'],
      'x-audience': 'login',
    },
  },
  '/recipe-sites/oauth/complete': {
    post: {
      description:
        'Finish a sign-in to a Byggvir collection with the code and state the callback handed to the page. Refused unless the signed-in user is the user that started it, and unless the collection gave read access only.',
      requestBody: { content: { 'application/json': { schema: completeOAuthBodySchema } } },
      responses: {
        200: siteResponse('The site, signed in'),
        400: errorResponse('Invalid body, an expired or tampered state, or an unfit collection'),
        403: errorResponse('The sign-in was started from another Aurboda account'),
        404: errorResponse('Recipe site not found'),
        429: errorResponse('More than 30 recipes and sites read in a minute'),
        502: errorResponse('The collection did not answer or did not complete the sign-in'),
        503: errorResponse('Signing in to collections is not set up on this server'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Finish signing in to a recipe site',
      tags: ['Food items'],
    },
  },
  '/recipe-sites/search': {
    get: {
      description:
        'Search the recipe sites that can be searched, all at once. A collection the person has signed in to also answers their private recipes and drafts. A site that fails says so in its own `status`. Answers are kept for five minutes; a search that has to ask a site counts as one of the 30 recipes a person can read a minute, and past that `rate_limited` is true and the sites that were not asked are `failed`.',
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
      description:
        'Remove a recipe site from the list, signing out of it first when signed in. Foods imported from it stay.',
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
  '/recipe-sites/{id}/connect': {
    post: {
      description:
        "Start signing in to a Byggvir collection, to reach the person's private recipes and drafts there. Answers the collection's approval page to send the browser to. Aurboda asks for read access only (`recipes:read`). Nothing changes until the sign-in is finished. Counts as one of the 30 recipes a person can read a minute.",
      requestParams: { path: recipeSiteIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: connectRecipeSiteResponseSchema } },
          description: 'The approval page',
        },
        400: errorResponse('Not a Byggvir collection, or one that cannot be signed in to'),
        404: errorResponse('Recipe site not found'),
        429: errorResponse('More than 30 recipes and sites read in a minute'),
        502: errorResponse('The collection did not answer'),
        503: errorResponse('Signing in to collections is not set up on this server'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Start signing in to a recipe site',
      tags: ['Food items'],
    },
  },
  '/recipe-sites/{id}/disconnect': {
    post: {
      description:
        "Sign out of a Byggvir collection: withdraw Aurboda's access there (best effort) and forget it here. The site stays in the list, and so do foods imported from it.",
      requestParams: { path: recipeSiteIdPathSchema },
      responses: {
        200: siteResponse('The site, signed out'),
        404: errorResponse('Recipe site not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sign out of a recipe site',
      tags: ['Food items'],
    },
  },
}
