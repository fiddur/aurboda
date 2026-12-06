import type { ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import { unknownPeopleErrorSchema } from '../schemas/people.ts'

export const errorResponseSchema = z
  .object({
    details: z.record(z.string(), z.array(z.string())).optional().meta({
      description:
        'A validation error (400) only: the messages per invalid field, with those about the request as a whole under `_errors`. `error` names the first few.',
    }),
    error: z.string().meta({ description: 'What went wrong, as a message to show' }),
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

/** A 400 that names a person id that is no live person with `error_code` `unknown_people` and the ids. */
export const unknownPeopleErrorResponse = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: z.union([unknownPeopleErrorSchema, errorResponseSchema]) } },
  description,
})

/** Relative, so the spec an instance serves points these paths at its own host. */
export const SITE_ROOT_SERVERS = [
  {
    description: 'Site root: nginx forwards this path to the backend unprefixed',
    url: '/',
  },
]
