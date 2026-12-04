/**
 * Documents the backend serves at the site root, outside the `/api` base: OAuth 2.1 for MCP
 * clients, discovery metadata, oEmbed and the ActivityPub answers that carry no `success` flag.
 */

import { z } from 'zod'

import { baseResponseSchema } from './common.ts'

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
    bearer_methods_supported: z
      .array(z.string())
      .meta({ description: 'How the token is presented: `header` (`Authorization: Bearer`)' }),
    resource: z.string().meta({ description: 'The MCP endpoint URL' }),
  })
  .meta({
    description: 'OAuth 2.0 protected resource metadata (RFC 9728) for the MCP endpoint',
    id: 'OAuthProtectedResourceMetadata',
  })

export type OAuthProtectedResourceMetadata = z.infer<typeof oauthProtectedResourceMetadataSchema>

export const oauthAuthorizationServerMetadataSchema = z
  .object({
    authorization_endpoint: z.string().meta({ description: 'The `/authorize` URL' }),
    code_challenge_methods_supported: z.array(z.string()).meta({ description: 'PKCE methods: `S256`' }),
    grant_types_supported: z
      .array(z.string())
      .meta({ description: '`authorization_code` and `refresh_token`' }),
    issuer: z.string().meta({ description: 'The site URL, which issues the tokens' }),
    registration_endpoint: z.string().meta({ description: 'The `/register` URL' }),
    response_types_supported: z.array(z.string()).meta({ description: '`code`' }),
    token_endpoint: z.string().meta({ description: 'The `/token` URL' }),
    token_endpoint_auth_methods_supported: z
      .array(z.string())
      .meta({ description: '`none`: every client is public' }),
  })
  .meta({
    description: 'OAuth 2.0 authorization server metadata (RFC 8414)',
    id: 'OAuthAuthorizationServerMetadata',
  })

export type OAuthAuthorizationServerMetadata = z.infer<typeof oauthAuthorizationServerMetadataSchema>

export const oauthAuthorizeQuerySchema = z
  .object({
    client_id: z.string().meta({ description: 'Client ID from dynamic registration' }),
    code_challenge: z.string().meta({ description: 'PKCE code challenge' }),
    code_challenge_method: z.string().meta({ description: 'PKCE method; only `S256` is accepted' }),
    redirect_uri: z.string().meta({ description: 'One of the redirect URIs the client registered' }),
    state: z.string().optional().meta({ description: 'Opaque value returned unchanged on the redirect' }),
  })
  .meta({ id: 'OAuthAuthorizeQuery' })

export type OAuthAuthorizeQuery = z.infer<typeof oauthAuthorizeQuerySchema>

export const oauthAuthorizationBodySchema = oauthAuthorizeQuerySchema.meta({
  description:
    'The signed-in user allows an MCP client: the OAuth parameters of its authorization request, carried over from `/authorize`',
  id: 'OAuthAuthorizationBody',
})

export type OAuthAuthorizationBody = z.infer<typeof oauthAuthorizationBodySchema>

export const oauthClientInfoResponseSchema = baseResponseSchema
  .extend({
    client_id: z.string().optional().meta({ description: 'The client ID' }),
    client_name: z.string().optional().meta({
      description: 'The name the client registered itself with; chosen by the client, so show it as text',
    }),
    redirect_uris: z
      .array(z.string())
      .optional()
      .meta({ description: 'The redirect URIs the client registered' }),
  })
  .meta({
    description: 'A registered OAuth client, as the consent screen shows it; the fields are set on success',
    id: 'OAuthClientInfoResponse',
  })

export type OAuthClientInfoResponse = z.infer<typeof oauthClientInfoResponseSchema>

export const oauthAuthorizationResponseSchema = baseResponseSchema
  .extend({
    redirect_url: z.string().optional().meta({
      description:
        "On success: the client's `redirect_uri` carrying `code` and `state`, to send the browser to",
    }),
  })
  .meta({
    description: 'The answer to allowing an MCP client',
    id: 'OAuthAuthorizationResponse',
  })

export type OAuthAuthorizationResponse = z.infer<typeof oauthAuthorizationResponseSchema>

export const oauthTokenBodySchema = z
  .object({
    client_id: z.string().meta({ description: 'Client ID from dynamic registration' }),
    code: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the code from the redirect' }),
    code_verifier: z
      .string()
      .optional()
      .meta({ description: 'With `authorization_code`: the PKCE verifier' }),
    grant_type: z
      .enum(['authorization_code', 'refresh_token'])
      .meta({ description: 'Exchange a code, or refresh a token' }),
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
    token_type: z.literal('bearer').meta({ description: 'Always `bearer`' }),
  })
  .meta({ id: 'OAuthTokenResponse' })

export type OAuthTokenResponse = z.infer<typeof oauthTokenResponseSchema>

export const oauthErrorSchema = z
  .object({
    error: z.string().meta({ description: 'OAuth error code, e.g. `invalid_grant`' }),
    error_description: z.string().optional().meta({ description: 'What went wrong, for a person to read' }),
  })
  .meta({ description: 'An OAuth 2.0 error answer (RFC 6749 §5.2)', id: 'OAuthError' })

export type OAuthError = z.infer<typeof oauthErrorSchema>

export const oauthClientRegistrationBodySchema = z
  .object({
    client_name: z.string().min(1).meta({ description: 'The name the consent screen shows' }),
    redirect_uris: z
      .array(z.string())
      .min(1)
      .meta({ description: 'Where the authorization code may be sent; `/authorize` accepts only these' }),
  })
  .meta({
    description: 'Dynamic client registration request (RFC 7591); other metadata is ignored',
    id: 'OAuthClientRegistrationBody',
  })

export type OAuthClientRegistrationBody = z.infer<typeof oauthClientRegistrationBodySchema>

export const oauthClientRegistrationResponseSchema = z
  .object({
    client_id: z.string().meta({ description: 'The new client ID, prefixed `aur_`' }),
    client_name: z.string().meta({ description: 'The name registered' }),
    redirect_uris: z.array(z.string()).meta({ description: 'The redirect URIs registered' }),
    token_endpoint_auth_method: z
      .string()
      .meta({ description: 'Always `none`: clients are public and get no secret' }),
  })
  .meta({ id: 'OAuthClientRegistrationResponse' })

export type OAuthClientRegistrationResponse = z.infer<typeof oauthClientRegistrationResponseSchema>

export const oembedQuerySchema = z
  .object({
    format: z.string().optional().meta({ description: 'Only `json` (the default) is supported' }),
    url: z.string().meta({ description: 'A public profile or share page URL, `/u/{username}[/{slug}]`' }),
  })
  .meta({ id: 'OEmbedQuery' })

export type OEmbedQuery = z.infer<typeof oembedQuerySchema>

export const oembedLinkSchema = z
  .object({
    author_name: z.string().meta({ description: 'The username of the owner' }),
    author_url: z.string().meta({ description: "The owner's profile page" }),
    provider_name: z.string().meta({ description: 'Always `Aurboda`' }),
    provider_url: z.string().meta({ description: 'The site URL' }),
    thumbnail_height: z.number().int().meta({ description: 'Card height in pixels (630)' }),
    thumbnail_url: z.string().meta({ description: 'The Open Graph card of the resource' }),
    thumbnail_width: z.number().int().meta({ description: 'Card width in pixels (1200)' }),
    title: z.string().meta({ description: 'The name of the profile or shared resource' }),
    type: z.literal('link').meta({ description: 'Always `link`' }),
    version: z.literal('1.0').meta({ description: 'The oEmbed version' }),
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
    '@context': z.string().meta({ description: 'The ActivityStreams context' }),
    deleted: z.string().meta({ description: 'When the post was deleted (ISO 8601)' }),
    formerType: z.string().meta({ description: 'What the object was, `Note`' }),
    id: z.string().meta({ description: "The post's ActivityPub id" }),
    type: z.literal('Tombstone').meta({ description: 'Always `Tombstone`' }),
  })
  .meta({ description: 'An ActivityStreams `Tombstone` for a deleted post', id: 'ActivityStreamsTombstone' })

export type ActivityStreamsTombstone = z.infer<typeof activityStreamsTombstoneSchema>

export const notAcceptableResponseSchema = z
  .object({
    accepts: z.array(z.string()).meta({ description: 'The media types the resource can be served as' }),
    error: z.string().meta({ description: 'Why the request was refused' }),
  })
  .meta({ id: 'NotAcceptableResponse' })

export type NotAcceptableResponse = z.infer<typeof notAcceptableResponseSchema>

export const jsonRpcMessageSchema = z
  .record(z.string(), z.unknown())
  .meta({ description: 'A JSON-RPC 2.0 message (MCP); see docs/mcp-server.md', id: 'JsonRpcMessage' })

export type JsonRpcMessage = z.infer<typeof jsonRpcMessageSchema>

export const jsonRpcErrorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.number().int().meta({ description: 'JSON-RPC error code, e.g. -32700 (parse error)' }),
        message: z.string().meta({ description: 'What went wrong' }),
      })
      .meta({ description: 'The JSON-RPC error' }),
    id: z.string().nullable().meta({ description: 'Always null: the error answers no particular request' }),
    jsonrpc: z.literal('2.0').meta({ description: 'Always `2.0`' }),
  })
  .meta({ description: 'A JSON-RPC 2.0 error answered outside any request', id: 'JsonRpcErrorResponse' })

export type JsonRpcErrorResponse = z.infer<typeof jsonRpcErrorResponseSchema>
