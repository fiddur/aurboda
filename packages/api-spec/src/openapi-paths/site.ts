import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import { quantChallengeThreadSchema, quantErrorSchema } from '../schemas/challenges-quantpub.ts'
import { wellKnownAurbodaSchema, wellKnownQuantpubSchema } from '../schemas/challenges.ts'
import {
  activityStreamsTombstoneSchema,
  assetLinksStatementSchema,
  jsonRpcErrorResponseSchema,
  jsonRpcMessageSchema,
  notAcceptableResponseSchema,
  oauthAppTokenBodySchema,
  oauthAppTokenResponseSchema,
  oauthAuthorizationServerMetadataSchema,
  oauthAuthorizeQuerySchema,
  oauthClientRegistrationBodySchema,
  oauthClientRegistrationResponseSchema,
  oauthErrorSchema,
  oauthProtectedResourceMetadataSchema,
  oauthRevokeBodySchema,
  oauthRevokeResponseSchema,
  oauthTokenBodySchema,
  oauthTokenResponseSchema,
  plainErrorSchema,
  quantpubContextDocumentSchema,
} from '../schemas/site.ts'
import { errorResponse, SITE_ROOT_SERVERS, siteRootServers } from './responses.ts'

const binary = z.string().meta({ format: 'binary' })
const html = { 'text/html': { schema: z.string() } }

const usernamePath = z.object({ username: z.string().meta({ description: 'Username' }) })
const slugPath = usernamePath.extend({
  slug: z.string().meta({ description: 'Slug of a shared dashboard, challenge or shared exercise' }),
})
const challengePath = usernamePath.extend({
  slug: z.string().meta({ description: 'Challenge slug' }),
})
const postPath = usernamePath.extend({ postId: z.string().uuid().meta({ description: 'Feed post ID' }) })

const sharePage = (description: string): ZodOpenApiResponseObject => ({
  content: html,
  description,
})

const ogImage = (what: string): ZodOpenApiResponseObject => ({
  content: { 'image/png': { schema: binary } },
  description: `The 1200×630 card of ${what}`,
})

const ogDefaultRedirect: ZodOpenApiResponseObject = {
  description: 'Not public, unknown or failed to render: a redirect to the site’s default card',
}

const plainError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: plainErrorSchema } },
  description,
})

const oauthError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: oauthErrorSchema } },
  description,
})

const activityPub = (schemaDescription: string): ZodOpenApiResponseObject => ({
  content: {
    'application/activity+json': {
      schema: z.record(z.string(), z.unknown()).meta({ description: schemaDescription }),
    },
  },
  description: schemaDescription,
})

const sseRefused = (summary: string) => ({
  description: `${summary}. The MCP endpoint is stateless: it keeps no sessions and opens no server-initiated stream, so this always answers 405.`,
  responses: { 405: plainError('Always: the endpoint is stateless') },
  summary,
  tags: ['MCP'],
  'x-audience': 'user',
})

export const paths: ZodOpenApiPathsObject = {
  '/.well-known/assetlinks.json': {
    get: {
      description:
        'Digital Asset Links: lets the Android app use this domain’s passkeys. Lists the official app’s signing key and any configured in `ANDROID_APP_FINGERPRINTS`; empty when there are none. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: z.array(assetLinksStatementSchema) } },
          description: 'The statements',
        },
      },
      summary: 'Get the Android asset links',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/.well-known/aurboda': {
    get: {
      description:
        'Aurboda federation discovery: lets another instance check that this host runs Aurboda and find its API base, for challenges and shared dashboards. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: wellKnownAurbodaSchema } },
          description: 'The discovery document',
        },
      },
      summary: 'Discover this Aurboda instance',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/.well-known/oauth-authorization-server': {
    get: {
      description:
        'OAuth 2.0 authorization server metadata (RFC 8414) for MCP clients: the authorize, token and registration endpoints, PKCE S256 and public clients only. `scopes_supported` and `revocation_endpoint` are for apps registered through `POST /v1/apps`. See docs/mcp-server.md. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: oauthAuthorizationServerMetadataSchema } },
          description: 'The metadata',
        },
      },
      summary: 'Get the OAuth authorization server metadata',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/.well-known/oauth-protected-resource': {
    get: {
      description:
        'OAuth 2.0 protected resource metadata (RFC 9728) for the MCP endpoint, naming this host as its authorization server. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: oauthProtectedResourceMetadataSchema } },
          description: 'The metadata',
        },
      },
      summary: 'Get the protected resource metadata',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/.well-known/oauth-protected-resource/mcp': {
    get: {
      description:
        'The protected resource metadata of `/mcp` at the path-suffixed address RFC 9728 derives from the resource URL; the same document as `/.well-known/oauth-protected-resource`. An unauthenticated `POST /mcp` points here. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: oauthProtectedResourceMetadataSchema } },
          description: 'The metadata',
        },
      },
      summary: 'Get the MCP endpoint’s resource metadata',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/.well-known/quantpub': {
    get: {
      description:
        'QuantPub discovery (FEP §4): lets any QuantPub peer check that this host speaks the spec, which version, and where its structured post and series API lives. No authentication.',
      responses: {
        200: {
          content: { 'application/json': { schema: wellKnownQuantpubSchema } },
          description: 'The discovery document',
        },
      },
      summary: 'Discover QuantPub support',
      tags: ['Feed'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/authorize': {
    get: {
      description:
        'The OAuth 2.1 authorization endpoint for MCP clients and apps (authorization code with PKCE). It signs no one in: it redirects to the web app’s `/oauth/authorize` page carrying the OAuth parameters (`scope` among them, for an app), where the user signs in the way they normally do (passkey, password or a linked provider) and allows the client, which `POST /oauth/authorizations` completes. No authentication.',
      requestParams: { query: oauthAuthorizeQuerySchema },
      responses: {
        302: { description: 'A redirect to the web app’s `/oauth/authorize` sign-in and consent page' },
        400: {
          content: { 'text/plain': { schema: z.string() } },
          description: 'A required parameter is missing',
        },
      },
      summary: 'Start an OAuth authorization',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/mcp': {
    delete: sseRefused('End an MCP session (not supported)'),
    get: sseRefused('Open an MCP notification stream (not supported)'),
    post: {
      description:
        'The MCP server over streamable HTTP: one JSON-RPC 2.0 message (or batch) per request, answered on an event stream. Stateless: no session, no server-initiated stream. Authenticate with an OAuth access token from `/token`, an API token from `POST /auth/tokens`, or an Aurboda token from `POST /login`. An API token with scopes is shown the tools they open and is refused the others, and so is the OAuth token of a client connected with Read only, which may only read. The tools and the protocol are described in docs/mcp-server.md.',
      requestBody: { content: { 'application/json': { schema: jsonRpcMessageSchema } } },
      responses: {
        200: {
          content: { 'text/event-stream': {} },
          description: 'The JSON-RPC responses, as server-sent events',
        },
        202: { description: 'Accepted: the request held only notifications or responses' },
        400: {
          content: { 'application/json': { schema: jsonRpcErrorResponseSchema } },
          description: 'Not JSON, or not a valid JSON-RPC message',
        },
        401: {
          content: { 'application/json': { schema: plainErrorSchema } },
          description:
            'No valid token, or an API token that has expired; `WWW-Authenticate` points to `/.well-known/oauth-protected-resource/mcp`',
        },
        403: {
          content: { 'application/json': { schema: plainErrorSchema } },
          description: 'The API token is limited to one data source, which `/mcp` is not',
        },
        406: {
          content: { 'application/json': { schema: jsonRpcErrorResponseSchema } },
          description: '`Accept` does not list both `application/json` and `text/event-stream`',
        },
        413: {
          content: { 'application/json': { schema: jsonRpcErrorResponseSchema } },
          description: 'The body exceeds 4 MB, or holds more than the server takes in one request',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Send an MCP request',
      tags: ['MCP'],
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/ns/quantpub': {
    get: {
      description:
        'The QuantPub JSON-LD `@context` document (FEP §1): the canonical form of the `quant:` term definitions every delivered object also carries inline. No authentication.',
      responses: {
        200: {
          content: { 'application/ld+json': { schema: quantpubContextDocumentSchema } },
          description: 'The context document',
        },
      },
      summary: 'Get the QuantPub JSON-LD context',
      tags: ['Feed'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/oauth/revoke': {
    post: {
      description:
        'An app revokes a token of its own (RFC 7009), as when the user signs out of it. A token that is unknown, already revoked or another client’s is left alone and answers the same 200. No authentication but the client’s own secret. Rate limited.',
      requestBody: {
        content: {
          'application/json': { schema: oauthRevokeBodySchema },
          'application/x-www-form-urlencoded': { schema: oauthRevokeBodySchema },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: oauthRevokeResponseSchema } },
          description: 'The token does not work, or was not the app’s',
        },
        400: oauthError('`invalid_request`: a parameter is missing'),
        401: oauthError('`invalid_client`: no such app, or a wrong secret'),
        429: errorResponse('Too many requests'),
      },
      summary: "Revoke an app's token",
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: siteRootServers(),
  },
  '/oauth/token': {
    post: {
      description:
        'The token endpoint of apps registered through `POST /v1/apps`: exchange an authorization code, with the client secret and the PKCE verifier, for an access token. The token has the scopes the user allowed, does not expire and has no refresh token: it lasts until the app or the user revokes it. See docs/mastodon-api.md. Rate limited.',
      requestBody: {
        content: {
          'application/json': { schema: oauthAppTokenBodySchema },
          'application/x-www-form-urlencoded': { schema: oauthAppTokenBodySchema },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: oauthAppTokenResponseSchema } },
          description: 'The access token',
        },
        400: oauthError(
          '`invalid_request` (a parameter missing), `unsupported_grant_type` (also `client_credentials` from a registered app), or `invalid_grant` (a bad, expired or used code, or a failed PKCE check)',
        ),
        401: oauthError('`invalid_client`: no such app, or a wrong secret'),
        429: errorResponse('Too many requests'),
      },
      summary: "Get an app's access token",
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: siteRootServers(),
  },
  '/register': {
    post: {
      description:
        'OAuth dynamic client registration (RFC 7591). Every client registers as a public client: the answer is always `token_endpoint_auth_method: none` and carries no secret. The name is at most 200 characters, with 1 to 10 redirect URIs of at most 2,000 characters each, in a body of at most 16 kB. A client nobody signs in with is removed after 7 days. Rate limited.',
      requestBody: { content: { 'application/json': { schema: oauthClientRegistrationBodySchema } } },
      responses: {
        201: {
          content: { 'application/json': { schema: oauthClientRegistrationResponseSchema } },
          description: 'The registered client',
        },
        400: oauthError(
          '`invalid_client_metadata`: a name or redirect URI that is missing, too long or refused, too many redirect URIs, or registration failed',
        ),
        413: errorResponse('The body is over 16 kB'),
        429: errorResponse('Too many requests'),
      },
      summary: 'Register an OAuth client',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/token': {
    post: {
      description:
        'The OAuth token endpoint: exchange an authorization code (with its PKCE verifier) or a refresh token for an access token, valid an hour, and a new refresh token, valid 30 days. The access token authenticates `/mcp`, for what the user chose when they connected the client; a refresh keeps that, and the answer does not name it. A code of an app (registered through `POST /v1/apps`) takes its `client_secret` too and answers what `/oauth/token` does. Rate limited.',
      requestBody: { content: { 'application/x-www-form-urlencoded': { schema: oauthTokenBodySchema } } },
      responses: {
        200: {
          content: {
            'application/json': { schema: z.union([oauthTokenResponseSchema, oauthAppTokenResponseSchema]) },
          },
          description: "The tokens, or an app's one access token",
        },
        400: oauthError(
          '`invalid_request` (a parameter missing or given twice), `unsupported_grant_type`, or `invalid_grant` (a bad, expired or used code or refresh token, or a failed PKCE check)',
        ),
        401: oauthError("`invalid_client`: an app's code without the app's right secret"),
        429: errorResponse('Too many requests'),
        500: oauthError('`server_error`: the server failed; the code or refresh token may still be good'),
      },
      summary: 'Get an OAuth access token',
      tags: ['Auth'],
      'x-audience': 'login',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/robots.txt': {
    get: {
      description:
        "The robots exclusion file: an allow list of the pages robots may fetch, ending in `Disallow: /`, so it names no signed-in page, and a `Sitemap:` line naming `/sitemap.xml`. AI crawlers get a group of their own that holds the site's information pages only where those are indexable (`INDEX_INFO_PAGES`), and each user page an owner opened with their `search_indexing` switches as an exact allow, newest first, at most 5,000. No authentication.",
      responses: {
        200: { content: { 'text/plain': { schema: z.string() } }, description: 'The robots.txt' },
      },
      summary: 'Get robots.txt',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/sitemap.xml': {
    get: {
      description:
        "The sitemap of the pages search engines may index: the information pages where the site's are indexable (`INDEX_INFO_PAGES`), then each public page an owner opened with their `search_indexing` switches, newest first by `lastmod`, at most 50,000 URLs. Gathered at most every ten minutes. Answers 503 while no list has been gathered yet. No authentication.",
      responses: {
        200: { content: { 'application/xml': { schema: z.string() } }, description: 'The sitemap' },
        503: {
          content: { 'text/plain': { schema: z.string() } },
          description: 'The list is not available yet',
        },
      },
      summary: 'Get the sitemap',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}': {
    get: {
      description:
        'A public profile page: the web app’s HTML shell, its head carrying Open Graph, Twitter and oEmbed discovery meta for crawlers. `noindex` unless the owner turned on the `profile` switch of `search_indexing`, which also adds the canonical link. An unknown user answers 404 with the shell and the generic site meta. No authentication.',
      requestParams: { path: usernamePath },
      responses: {
        200: sharePage('The page'),
        404: sharePage('No such user: the shell with the generic site meta'),
      },
      summary: 'Get a profile page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/articles': {
    get: {
      description:
        "A user's blog page: the web app's HTML shell with meta and the Atom feed's discovery link in its head. `noindex` unless the owner turned on the `articles` switch of `search_indexing`, which also adds the canonical link. An unknown user answers 404 with the shell and the generic site meta. No authentication.",
      requestParams: { path: usernamePath },
      responses: {
        200: sharePage('The page'),
        404: sharePage('No such user: the shell with the generic site meta'),
      },
      summary: 'Get a blog page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/avatar.png': {
    get: {
      description:
        "A user's avatar: the uploaded picture, or a generated identicon when there is none or the user is unknown, so it always answers an image. Whatever the `.png` in the path says, an uploaded avatar is served as stored, WebP, with `Content-Type: image/webp`; only the identicon is a PNG. No authentication.",
      requestParams: { path: usernamePath },
      responses: {
        200: {
          content: { 'image/png': { schema: binary }, 'image/webp': { schema: binary } },
          description: 'The avatar: an uploaded one as stored (WebP), an identicon as PNG',
        },
      },
      summary: 'Get an avatar',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/opengraph-image.png': {
    get: {
      description: "A public profile's Open Graph card. No authentication.",
      requestParams: { path: usernamePath },
      responses: { 200: ogImage('the profile'), 302: ogDefaultRedirect },
      summary: 'Get a profile card',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/posts/{postId}': {
    get: {
      description:
        "A post's permalink page: the web app's HTML shell with the post's meta in its head when it is public; otherwise the generic site meta. `noindex` unless the post is public and the owner turned on its switch of `search_indexing` (`articles` for an article, `posts` for any other post), which also adds the canonical link. A post that is not public or does not exist answers 200 alike, so a follower can open theirs and the status tells nothing; an unknown user or a malformed id answers 404. No authentication.",
      requestParams: { path: postPath },
      responses: {
        200: sharePage('The page'),
        404: sharePage('No such user, or a malformed id: the shell with the generic site meta'),
      },
      summary: 'Get a post page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/posts/{postId}/opengraph-image.png': {
    get: {
      description:
        "A public post's Open Graph card, with its chart where it has one (a challenge's standings, an exercise's trend). No authentication.",
      requestParams: { path: postPath },
      responses: { 200: ogImage('the post'), 302: ogDefaultRedirect },
      summary: 'Get a post card',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/{slug}': {
    get: {
      description:
        "A shared dashboard, challenge or shared exercise page: the web app's HTML shell with the resource's Open Graph and oEmbed discovery meta when it is public. `noindex` unless the resource is public and the owner turned on its switch of `search_indexing` (`dashboards`, `challenges` or `exercises`), which also adds the canonical link. Unlisted, private and unknown resources get the generic site meta with 200 alike, so nothing private reaches a crawler and the owner of a private dashboard can open it; an unknown user answers 404 with that meta. No authentication.",
      requestParams: { path: slugPath },
      responses: {
        200: sharePage('The page'),
        404: sharePage('No such user: the shell with the generic site meta'),
      },
      summary: 'Get a share page',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/{slug}/banner.webp': {
    get: {
      description:
        "A challenge's banner, for public and unlisted challenges alike. Cached for a year when the request's `v` matches the banner's version (as in `banner_url`). No authentication.",
      requestParams: {
        path: challengePath,
        query: z.object({
          v: z.string().optional().meta({ description: 'Banner version, from `banner_url`' }),
        }),
      },
      responses: {
        200: { content: { 'image/webp': { schema: binary } }, description: 'The banner' },
        404: errorResponse('No such challenge, or it has no banner'),
      },
      summary: 'Get a challenge banner',
      tags: ['Challenges'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/u/{username}/{slug}/opengraph-image.png': {
    get: {
      description:
        "A public shared dashboard's, challenge's or shared exercise's Open Graph card. No authentication.",
      requestParams: { path: slugPath },
      responses: { 200: ogImage('the resource'), 302: ogDefaultRedirect },
      summary: 'Get a share card',
      tags: ['Feed'],
      'x-audience': 'public',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/users/{username}': {
    get: {
      description:
        'The ActivityPub actor, negotiated on `Accept`: the actor document for an ActivityPub type, an absent header or a wildcard, and a redirect to the profile page for a browser. No authentication.',
      requestParams: { path: usernamePath },
      responses: {
        200: activityPub('The ActivityPub actor document'),
        302: { description: 'A browser: redirect to the profile page `/u/{username}`' },
        404: { description: 'No such user' },
        406: {
          content: { 'application/json': { schema: notAcceptableResponseSchema } },
          description: '`Accept` names neither an ActivityPub type nor HTML',
        },
      },
      summary: 'Get an ActivityPub actor',
      tags: ['Feed'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/users/{username}/challenges/{slug}': {
    get: {
      description:
        "A hosted challenge's ActivityPub id, negotiated on `Accept`: its `Event` for ActivityPub, and a redirect to the challenge page for a browser. No authentication.",
      requestParams: { path: challengePath },
      responses: {
        200: activityPub('The challenge as an ActivityPub `Event`'),
        302: { description: 'A browser: redirect to the challenge page `/u/{username}/{slug}`' },
        404: { description: 'No such user or challenge' },
      },
      summary: 'Get a challenge as ActivityPub',
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/users/{username}/challenges/{slug}/thread': {
    get: {
      description:
        "A hosted challenge's comment thread for a member's server, fetched with an HTTP-signed GET: what the signing actor may see. Unsigned, it is what a visitor sees. Under `/users/`, outside the API base, so the URL the member's server signs is the one this server sees. QuantPub Challenges; see docs/fep/quantpub-challenges.md.",
      requestParams: { path: challengePath },
      responses: {
        200: {
          content: { 'application/json': { schema: quantChallengeThreadSchema } },
          description: 'The thread',
        },
        404: {
          content: { 'application/json': { schema: quantErrorSchema } },
          description: 'No such challenge',
        },
      },
      summary: "Get a challenge's thread for a member's server",
      tags: ['Challenges'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
  '/users/{username}/feed/{postId}': {
    get: {
      description:
        "A post's ActivityPub id, negotiated on `Accept`: its `Note` for ActivityPub, a `Tombstone` (410) once a shared post is deleted, and for a browser a redirect to the permalink page. Only `public` and `unlisted` posts resolve: a followers-only post is delivered with its Note inline. No authentication.",
      requestParams: { path: postPath },
      responses: {
        200: activityPub('The post as an ActivityPub `Note`'),
        302: { description: 'A browser: redirect to the permalink page `/u/{username}/posts/{postId}`' },
        404: { description: 'No such post, or not visible to the requester' },
        410: {
          content: { 'application/activity+json': { schema: activityStreamsTombstoneSchema } },
          description: 'The post was shared and has been deleted',
        },
      },
      summary: 'Get a post as ActivityPub',
      tags: ['Feed'],
      'x-audience': 'federation',
    },
    servers: SITE_ROOT_SERVERS,
  },
}
