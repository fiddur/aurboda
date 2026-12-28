/**
 * Documents the backend serves at the site root, outside the `/api` base: OAuth 2.1 for MCP
 * clients and connected apps, discovery metadata, oEmbed and the ActivityPub answers that carry no `success` flag.
 */

import { z } from 'zod'

import { isSafeRedirectUri } from '../oauth-redirect.ts'
import { MCP_CLIENT_READ_SCOPE, mcpClientAccess, oauthScopes } from '../oauth-scopes.ts'
import { baseResponseSchema, iso8601DateTimeSchema } from './common.ts'

export const plainErrorSchema = z
  .object({ error: z.string().meta({ description: 'Why the request was refused' }) })
  .meta({ description: 'An error answer without the `success` flag', id: 'PlainError' })

export type PlainError = z.infer<typeof plainErrorSchema>

export const assetLinksStatementSchema = z
  .object({
    relation: z.array(z.string()).meta({
      description: 'The granted relations: URL handling and sharing sign-in credentials (passkeys)',
    }),
    target: z.object({
      namespace: z.literal('android_app'),
      package_name: z
        .string()
        .meta({ description: 'Android package name, `net.aurboda` for the official app' }),
      sha256_cert_fingerprints: z
        .array(z.string())
        .meta({ description: 'SHA-256 fingerprints of the signing certificates trusted for this domain' }),
    }),
  })
  .meta({
    description: 'A Digital Asset Links statement tying an Android app to this domain',
    id: 'AssetLinksStatement',
  })

export type AssetLinksStatement = z.infer<typeof assetLinksStatementSchema>

export const oauthProtectedResourceMetadataSchema = z
  .object({
    authorization_servers: z.array(z.string()).meta({ description: 'Issuers that grant tokens for it' }),
    bearer_methods_supported: z.array(z.string()),
    resource: z.string().meta({ description: 'The MCP endpoint URL' }),
  })
  .meta({
    description: 'OAuth 2.0 protected resource metadata (RFC 9728) for the MCP endpoint',
    id: 'OAuthProtectedResourceMetadata',
  })

export type OAuthProtectedResourceMetadata = z.infer<typeof oauthProtectedResourceMetadataSchema>

export const oauthAuthorizationServerMetadataSchema = z
  .object({
    authorization_endpoint: z.string(),
    code_challenge_methods_supported: z.array(z.string()),
    grant_types_supported: z.array(z.string()),
    issuer: z.string(),
    registration_endpoint: z.string(),
    response_types_supported: z.array(z.string()),
    revocation_endpoint: z
      .string()
      .optional()
      .meta({ description: 'Where an app revokes a token of its own (RFC 7009)' }),
    revocation_endpoint_auth_methods_supported: z
      .array(z.string())
      .optional()
      .meta({ description: 'How an app authenticates there: its client ID and secret in the body' }),
    scopes_supported: z
      .array(z.string())
      .optional()
      .meta({ description: 'The scopes an app may ask for; an MCP client has none' }),
    token_endpoint: z.string(),
    token_endpoint_auth_methods_supported: z.array(z.string()),
  })
  .meta({
    description: 'OAuth 2.0 authorization server metadata (RFC 8414)',
    id: 'OAuthAuthorizationServerMetadata',
  })

export type OAuthAuthorizationServerMetadata = z.infer<typeof oauthAuthorizationServerMetadataSchema>

export const oauthAuthorizeQuerySchema = z
  .object({
    client_id: z.string().meta({ description: 'Client ID from registration' }),
    code_challenge: z.string().meta({ description: 'PKCE code challenge' }),
    code_challenge_method: z.string().meta({ description: 'PKCE method; only `S256` is accepted' }),
    redirect_uri: z.string().meta({ description: 'One of the redirect URIs the client registered' }),
    scope: z.string().optional().meta({
      description:
        'The scopes asked for, space separated. Only meaningful for an app: a subset of the scopes it registered, all of them when absent. Ignored for an MCP client.',
    }),
    state: z.string().optional().meta({ description: 'Opaque value returned unchanged on the redirect' }),
  })
  .meta({ id: 'OAuthAuthorizeQuery' })

export type OAuthAuthorizeQuery = z.infer<typeof oauthAuthorizeQuerySchema>

const mcpClientAccessSchema = z.enum(mcpClientAccess).meta({
  description:
    'What an MCP client may do: `full` reads and changes the data, `read` reads all of it and changes nothing',
  id: 'McpClientAccess',
})

export const oauthAuthorizationBodySchema = oauthAuthorizeQuerySchema
  .extend({
    access: mcpClientAccessSchema.optional().meta({
      description:
        'What an MCP client may do; `full` when it is left out. Refused for an app, whose scopes say it.',
    }),
  })
  .meta({
    description:
      'The signed-in user allows an MCP client or an app: the OAuth parameters of its authorization request, carried over from `/authorize`, and what the user chose',
    id: 'OAuthAuthorizationBody',
  })

export type OAuthAuthorizationBody = z.infer<typeof oauthAuthorizationBodySchema>

export const oauthClientInfoResponseSchema = baseResponseSchema
  .extend({
    client_id: z.string().optional().meta({ description: 'The client ID registration issued' }),
    last_access: mcpClientAccessSchema.optional().meta({
      description:
        'What the signed-in user gave this MCP client the last time, connected or not; absent for one never connected and for an app',
    }),
    client_name: z.string().optional().meta({
      description: 'The name the client registered itself with; chosen by the client, so show it as text',
    }),
    redirect_uris: z
      .array(z.string())
      .optional()
      .meta({ description: 'The redirect URIs the client registered' }),
    scopes: z.array(z.enum(oauthScopes)).optional().meta({
      description: 'The scopes an app registered; absent for an MCP client',
    }),
    website: z
      .string()
      .optional()
      .meta({ description: "An app's website, when it gave one; chosen by the app, so show it as text" }),
  })
  .meta({
    description: 'A registered OAuth client, as the consent screen shows it; the fields are set on success',
    id: 'OAuthClientInfoResponse',
  })

export type OAuthClientInfoResponse = z.infer<typeof oauthClientInfoResponseSchema>

export const oauthAuthorizationResponseSchema = baseResponseSchema
  .extend({
    access: mcpClientAccessSchema.optional().meta({
      description:
        'What the MCP client was given; absent for an app. Send the browser on only when it is what the user chose: a server that does not know the choice leaves it out and gives full access.',
    }),
    redirect_url: z.string().optional().meta({
      description:
        "On success: the client's `redirect_uri` carrying `code` and `state`, to send the browser to",
    }),
  })
  .meta({
    description: 'The answer to allowing an MCP client or an app',
    id: 'OAuthAuthorizationResponse',
  })

export type OAuthAuthorizationResponse = z.infer<typeof oauthAuthorizationResponseSchema>

export const oauthTokenBodySchema = z
  .object({
    client_id: z.string(),
    client_secret: z.string().optional().meta({
      description:
        "With `authorization_code`: an app's secret, required when the code is an app's. An MCP client has none.",
    }),
    code: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the code from the redirect' }),
    code_verifier: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the PKCE verifier' }),
    grant_type: z.enum(['authorization_code', 'refresh_token']),
    redirect_uri: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the redirect URI the code was issued for' }),
    refresh_token: z.string().optional().meta({ description: 'With `refresh_token`: the refresh token' }),
  })
  .meta({ id: 'OAuthTokenBody' })

export type OAuthTokenBody = z.infer<typeof oauthTokenBodySchema>

export const oauthTokenResponseSchema = z
  .object({
    access_token: z.string().meta({ description: 'Bearer token for `/mcp`, prefixed `aur_at_`' }),
    expires_in: z.number().int().meta({ description: 'Seconds until the access token expires (3600)' }),
    refresh_token: z
      .string()
      .meta({ description: 'Single-use refresh token, prefixed `aur_rt_`, valid 30 days' }),
    token_type: z.literal('bearer'),
  })
  .meta({ id: 'OAuthTokenResponse' })

export type OAuthTokenResponse = z.infer<typeof oauthTokenResponseSchema>

export const oauthErrorSchema = z
  .object({
    error: z.string().meta({ description: 'OAuth error code, e.g. `invalid_grant`' }),
    error_description: z.string().optional(),
  })
  .meta({ description: 'An OAuth 2.0 error answer (RFC 6749 §5.2)', id: 'OAuthError' })

export type OAuthError = z.infer<typeof oauthErrorSchema>

export const oauthClientRegistrationBodySchema = z
  .object({
    client_name: z.string().min(1).max(200),
    redirect_uris: z
      .array(z.string().max(2000).refine(isSafeRedirectUri, 'Not a redirect URI a browser may be sent to'))
      .min(1)
      .max(10)
      .meta({
        description:
          'Where a sign-in may return to: web addresses, loopback ones included, or an app’s own scheme. 1 to 10, at most 2,000 characters each.',
      }),
  })
  .meta({
    description: 'Dynamic client registration request (RFC 7591); other metadata is ignored',
    id: 'OAuthClientRegistrationBody',
  })

export type OAuthClientRegistrationBody = z.infer<typeof oauthClientRegistrationBodySchema>

export const oauthClientRegistrationResponseSchema = z
  .object({
    client_id: z.string(),
    client_name: z.string(),
    redirect_uris: z.array(z.string()),
    token_endpoint_auth_method: z
      .string()
      .meta({ description: 'Always `none`: clients are public and get no secret' }),
  })
  .meta({ id: 'OAuthClientRegistrationResponse' })

export type OAuthClientRegistrationResponse = z.infer<typeof oauthClientRegistrationResponseSchema>

export const mastodonAppBodySchema = z
  .object({
    client_name: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .meta({ description: 'The name of the app, shown to the people it asks to connect' }),
    redirect_uris: z.union([z.string(), z.array(z.string())]).meta({
      description:
        'Where a sign-in may return to: a list, or one text with the URIs separated by whitespace. 1 to 10, at most 2,000 characters each. `urn:ietf:wg:oauth:2.0:oob` is not supported.',
    }),
    scopes: z
      .string()
      .optional()
      .meta({
        description: `The scopes the app will ask for, space separated, of ${oauthScopes.map((s) => `\`${s}\``).join(', ')}. \`profile\` when absent.`,
      }),
    website: z
      .string()
      .optional()
      .meta({ description: "The app's website, an http(s) URL; anything else is dropped" }),
  })
  .meta({
    description: 'Register an app, in the form Mastodon clients send to `POST /api/v1/apps`',
    id: 'MastodonAppBody',
  })

export type MastodonAppBody = z.infer<typeof mastodonAppBodySchema>

export const mastodonAppResponseSchema = z
  .object({
    client_id: z.string(),
    client_secret: z
      .string()
      .meta({ description: 'The secret, only ever returned here; only its hash is stored' }),
    client_secret_expires_at: z.literal(0).meta({ description: 'Always 0: the secret does not expire' }),
    id: z.string().meta({ description: 'The same as `client_id`' }),
    name: z.string(),
    redirect_uri: z.string().meta({ description: 'The redirect URIs as one text, one per line' }),
    redirect_uris: z.array(z.string()),
    scopes: z.array(z.string()),
    website: z.string().nullable(),
  })
  .meta({ description: 'A registered app, as Mastodon answers one', id: 'MastodonAppResponse' })

export type MastodonAppResponse = z.infer<typeof mastodonAppResponseSchema>

export const oauthAppTokenBodySchema = z
  .object({
    client_id: z.string().optional(),
    client_secret: z.string().optional(),
    code: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the code from the redirect' }),
    code_verifier: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the PKCE verifier, always required' }),
    grant_type: z.string().meta({
      description:
        '`authorization_code`. `client_credentials` only checks the client: it answers `unsupported_grant_type` for a registered app and `invalid_client` otherwise, and issues no token.',
    }),
    redirect_uri: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the redirect URI the code was issued for' }),
    scope: z
      .string()
      .optional()
      .meta({ description: 'Ignored: the token has the scopes the user allowed at authorization' }),
  })
  .meta({ id: 'OAuthAppTokenBody' })

export type OAuthAppTokenBody = z.infer<typeof oauthAppTokenBodySchema>

export const oauthAppTokenResponseSchema = z
  .object({
    access_token: z.string().meta({
      description:
        'Bearer token for the endpoints of its scopes only, prefixed `aur_at_`; lasts until revoked',
    }),
    created_at: z.number().int().meta({ description: 'When it was issued, in unix seconds' }),
    scope: z.string().meta({ description: 'The scopes of the token, space separated' }),
    token_type: z.literal('Bearer'),
  })
  .meta({ description: "An app's access token", id: 'OAuthAppTokenResponse' })

export type OAuthAppTokenResponse = z.infer<typeof oauthAppTokenResponseSchema>

export const oauthRevokeBodySchema = z
  .object({
    client_id: z.string(),
    client_secret: z.string(),
    token: z.string().meta({ description: 'The token to revoke' }),
  })
  .meta({ description: 'Revoke a token of the app (RFC 7009)', id: 'OAuthRevokeBody' })

export type OAuthRevokeBody = z.infer<typeof oauthRevokeBodySchema>

export const oauthRevokeResponseSchema = z
  .object({})
  .meta({ description: 'Always an empty object', id: 'OAuthRevokeResponse' })

export type OAuthRevokeResponse = z.infer<typeof oauthRevokeResponseSchema>

export const connectedAppSchema = z
  .object({
    client_id: z.string().meta({ description: 'The client ID, used to disconnect it' }),
    connected_at: iso8601DateTimeSchema.meta({ description: 'When the user first connected it' }),
    name: z.string().meta({
      description: 'The name the client registered itself with; chosen by the client, so show it as text',
    }),
    scopes: z
      .array(z.enum([...oauthScopes, MCP_CLIENT_READ_SCOPE]))
      .nullable()
      .meta({
        description:
          'What the user allowed: the scopes of an app, `read` for an MCP client that may only read, or null for an MCP client that has the whole account',
      }),
    website: z.string().nullable().meta({ description: "The app's website, when it gave one" }),
  })
  .meta({
    description: 'An app or MCP client that holds a live token for the account',
    id: 'ConnectedApp',
  })

export type ConnectedApp = z.infer<typeof connectedAppSchema>

export const connectedAppsResponseSchema = baseResponseSchema
  .extend({
    apps: z.array(connectedAppSchema).meta({ description: 'The connected apps, newest first' }),
  })
  .meta({ description: 'The apps connected to the signed-in user’s account', id: 'ConnectedAppsResponse' })

export type ConnectedAppsResponse = z.infer<typeof connectedAppsResponseSchema>

export const oembedQuerySchema = z
  .object({
    format: z.string().optional().meta({ description: 'Only `json` (the default) is supported' }),
    url: z.string().meta({ description: 'A public profile or share page URL, `/u/{username}[/{slug}]`' }),
  })
  .meta({ id: 'OEmbedQuery' })

export type OEmbedQuery = z.infer<typeof oembedQuerySchema>

export const oembedLinkSchema = z
  .object({
    author_name: z.string(),
    author_url: z.string(),
    provider_name: z.string(),
    provider_url: z.string(),
    thumbnail_height: z.number().int(),
    thumbnail_url: z.string().meta({ description: 'The Open Graph card of the resource' }),
    thumbnail_width: z.number().int(),
    title: z.string(),
    type: z.literal('link'),
    version: z.literal('1.0'),
  })
  .meta({ description: 'An oEmbed `link` document', id: 'OEmbedLink' })

export type OEmbedLink = z.infer<typeof oembedLinkSchema>

export const quantpubContextDocumentSchema = z
  .object({
    '@context': z
      .record(z.string(), z.unknown())
      .meta({ description: 'The `quant:` prefix and its term definitions' }),
  })
  .meta({ description: 'The QuantPub JSON-LD context document', id: 'QuantpubContextDocument' })

export type QuantpubContextDocument = z.infer<typeof quantpubContextDocumentSchema>

export const activityStreamsTombstoneSchema = z
  .object({
    '@context': z.string(),
    deleted: z.string().meta({ description: 'When the post was deleted (ISO 8601)' }),
    formerType: z.string().meta({ description: 'What the object was, `Note`' }),
    id: z.string(),
    type: z.literal('Tombstone'),
  })
  .meta({ description: 'An ActivityStreams `Tombstone` for a deleted post', id: 'ActivityStreamsTombstone' })

export type ActivityStreamsTombstone = z.infer<typeof activityStreamsTombstoneSchema>

export const notAcceptableResponseSchema = z
  .object({
    accepts: z.array(z.string()).meta({ description: 'The media types the resource can be served as' }),
    error: z.string(),
  })
  .meta({ id: 'NotAcceptableResponse' })

export type NotAcceptableResponse = z.infer<typeof notAcceptableResponseSchema>

export const jsonRpcMessageSchema = z
  .record(z.string(), z.unknown())
  .meta({ description: 'A JSON-RPC 2.0 message (MCP); see docs/mcp-server.md', id: 'JsonRpcMessage' })

export type JsonRpcMessage = z.infer<typeof jsonRpcMessageSchema>

export const jsonRpcErrorResponseSchema = z
  .object({
    error: z.object({ code: z.number().int(), message: z.string() }),
    id: z.string().nullable().meta({ description: 'Always null: the error answers no particular request' }),
    jsonrpc: z.literal('2.0'),
  })
  .meta({ description: 'A JSON-RPC 2.0 error answered outside any request', id: 'JsonRpcErrorResponse' })

export type JsonRpcErrorResponse = z.infer<typeof jsonRpcErrorResponseSchema>
