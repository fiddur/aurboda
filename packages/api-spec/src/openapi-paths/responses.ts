import type { ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

export const errorResponseSchema = z
  .object({
    error: z.string(),
    success: z.boolean().meta({ description: 'Always false for error responses' }),
  })
  .meta({ id: 'ErrorResponse' })

export const deleteResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .meta({ id: 'DeleteResponse' })

export const errorResponse = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: errorResponseSchema } },
  description,
})

export const SITE_ROOT_SERVERS = [
  {
    description: 'Site root: nginx forwards this path to the backend unprefixed',
    url: 'https://aurboda.net',
  },
]
