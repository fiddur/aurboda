import { z } from 'zod'

import { isLoneTokenScope, tokenScopes } from '../token-scopes.ts'
import { baseResponseSchema, iso8601DateTimeSchema } from './common.ts'

export const apiTokenScopeSchema = z.enum(tokenScopes).meta({
  description:
    'What a named API token may do: `read` reads all your data, `write:<area>` changes that area and does not open `read`, though its answers can show what is there (`write:settings` all your settings, `write:sources` what a connected source offers), `account` does both for the whole account but does not run the server, and `admin` runs the server. `source:owntracks` opens `POST /ownTracks` only, `source:scrobbles` the ListenBrainz (`/listenbrainz/1`) and Last.fm (`/audioscrobbler/2.0`) endpoints only, and `source:activitywatch` `POST /sync/activitywatch` only. Each operation says which scopes open it',
  id: 'ApiTokenScope',
})

export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>

export const apiTokenSchema = z
  .object({
    created_at: iso8601DateTimeSchema.meta({ description: 'When the token was created' }),
    expired: z.boolean().meta({ description: 'Whether the expiry has passed, so that the token is refused' }),
    expires_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'When the token stops working, or null for never' }),
    id: z.uuid().meta({ description: 'Token id, used to change or revoke it' }),
    last_used_at: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'When the token was last used (to within a few minutes), or null if never' }),
    name: z.string().meta({ description: 'The name the user gave the token' }),
    scopes: z.array(z.string()).nullable().meta({
      description:
        'What the token may do, such as `read` and `write:food`; null for full access. Take a scope you do not know as limited, not as full',
    }),
    used_scopes: z.array(z.string()).meta({
      description:
        'What it has been used for since `used_scopes_since`: a source scope per receiver, `read`, `write:<area>`, `account` for what shows or changes a way into the account or spans several areas, and `admin` for running the server. `full` stands for a use that was not told apart, and `unlisted` for an attempt at what needs a signed-in session',
    }),
    used_scopes_since: iso8601DateTimeSchema.nullable().meta({
      description:
        'From when `used_scopes` is complete: the token’s creation; or when it was given more in `scopes`, or a new expiry after it had expired, either of which empties `used_scopes`; or later for a token that was in use before this was recorded. Null when nothing is recorded yet',
    }),
  })
  .meta({
    description:
      'A named API token: a credential usable as a Bearer token or as the password in HTTP Basic auth (OwnTracks). It reads and writes the account’s data, or only what `scopes` says, until it is revoked or its expiry passes. The secret itself is never listed.',
    id: 'ApiToken',
  })

export type ApiToken = z.infer<typeof apiTokenSchema>

const tokenNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .meta({ description: 'A name that says what uses the token, e.g. "OwnTracks on my phone"' })

const tokenScopesFieldSchema = z
  .array(apiTokenScopeSchema)
  .min(1)
  .max(tokenScopes.length)
  .refine((scopes) => scopes.length === 1 || !scopes.some(isLoneTokenScope), {
    message: 'Give `account` and the scope of a data source alone',
  })
  .nullable()
  .optional()

const SCOPES_RULE = '`account` and the scope of a data source are given alone, and `admin` only by an admin.'

const tokenExpiryFieldSchema = iso8601DateTimeSchema.nullable().optional()

/** Strict: a misspelt `scopes` or `expires_at` would otherwise be dropped, and make a full token that never expires. */
export const createApiTokenBodySchema = z
  .strictObject({
    expires_at: tokenExpiryFieldSchema.meta({
      description:
        'When the token stops working, at least an hour and at most 10 years from now. Left out or null: never',
    }),
    name: tokenNameSchema,
    scopes: tokenScopesFieldSchema.meta({
      description: `What the token is limited to. ${SCOPES_RULE} Left out or null: full access`,
    }),
  })
  .meta({ description: 'Create a named API token', id: 'CreateApiTokenBody' })

export type CreateApiTokenBody = z.infer<typeof createApiTokenBodySchema>

export const updateApiTokenBodySchema = z
  .strictObject({
    expires_at: tokenExpiryFieldSchema.meta({
      description:
        'When the token stops working, at least an hour and at most 10 years from now; null for never. Left out: unchanged',
    }),
    name: tokenNameSchema.optional(),
    scopes: tokenScopesFieldSchema.meta({
      description: `What the token is limited to, in place of what it had; null for full access. ${SCOPES_RULE} Left out: unchanged`,
    }),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Give a name, scopes or expires_at to change',
  })
  .meta({
    description: 'Change a named API token. At least one field has to be given; one left out is unchanged',
    id: 'UpdateApiTokenBody',
  })

export type UpdateApiTokenBody = z.infer<typeof updateApiTokenBodySchema>

export const apiTokenResponseSchema = baseResponseSchema
  .extend({ api_token: apiTokenSchema })
  .meta({ description: 'One of the signed-in user’s API tokens', id: 'ApiTokenResponse' })

export type ApiTokenResponse = z.infer<typeof apiTokenResponseSchema>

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
    tokens: z.array(apiTokenSchema).meta({
      description:
        'The user’s API tokens, newest first, expired ones included until 30 days after they expired',
    }),
  })
  .meta({ description: 'The signed-in user’s API tokens', id: 'ApiTokensResponse' })

export type ApiTokensResponse = z.infer<typeof apiTokensResponseSchema>
