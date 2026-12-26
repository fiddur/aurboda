import { z } from 'zod'

import { baseResponseSchema, iso8601DateTimeSchema } from './common.ts'

export const apiTokenSchema = z
  .object({
    created_at: iso8601DateTimeSchema.meta({ description: 'When the token was created' }),
    id: z.uuid().meta({ description: 'Token id, used to revoke it' }),
    last_used_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'When the token was last used (to within a few minutes), or null if never' }),
    name: z.string().meta({ description: 'The name the user gave the token' }),
  })
  .meta({
    description:
      'A named API token: a credential that reads and writes the account’s data, usable as a Bearer token or as the password in HTTP Basic auth (OwnTracks). The secret itself is never listed.',
    id: 'ApiToken',
  })

export type ApiToken = z.infer<typeof apiTokenSchema>

export const createApiTokenBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .meta({ description: 'A name that says what uses the token, e.g. "OwnTracks on my phone"' }),
  })
  .meta({ description: 'Create a named API token', id: 'CreateApiTokenBody' })

export type CreateApiTokenBody = z.infer<typeof createApiTokenBodySchema>

export const createApiTokenResponseSchema = baseResponseSchema
  .extend({
    api_token: apiTokenSchema,
    token: z.string().meta({
      description: 'The token secret. It is only ever returned here: store it now, it cannot be shown again.',
    }),
  })
  .meta({
    description:
      'The created token. `token` is the secret and is only ever returned in this response; only its hash is stored.',
    id: 'CreateApiTokenResponse',
  })

export type CreateApiTokenResponse = z.infer<typeof createApiTokenResponseSchema>

export const apiTokensResponseSchema = baseResponseSchema
  .extend({
    tokens: z.array(apiTokenSchema).meta({ description: 'The user’s API tokens, newest first' }),
  })
  .meta({ description: 'The signed-in user’s API tokens', id: 'ApiTokensResponse' })

export type ApiTokensResponse = z.infer<typeof apiTokensResponseSchema>
