import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { CONFIRMATION_MINUTES, CONFIRMATION_WAIT_DAYS } from '../confirm.ts'
import {
  authTokenResponseSchema,
  sessionInfoResponseSchema,
  sessionTokenResponseSchema,
  signupBodySchema,
  signupResponseSchema,
} from '../schemas/admin.ts'
import {
  apiTokenResponseSchema,
  apiTokensResponseSchema,
  createApiTokenBodySchema,
  createApiTokenResponseSchema,
  updateApiTokenBodySchema,
} from '../schemas/api-tokens.ts'
import { baseResponseSchemaMeta } from '../schemas/common.ts'
import { confirmationResponseSchema } from '../schemas/confirmation.ts'
import {
  loginNextBodySchema,
  loginNextResponseSchema,
  oidcDiscoverBodySchema,
  oidcDiscoverResponseSchema,
} from '../schemas/oidc.ts'
import {
  connectedAppsResponseSchema,
  mastodonAppBodySchema,
  mastodonAppResponseSchema,
  oauthAuthorizationBodySchema,
  oauthAuthorizationResponseSchema,
  oauthClientInfoResponseSchema,
  plainErrorSchema,
} from '../schemas/site.ts'
import {
  authActionResponseSchema,
  completeOAuthBodySchema,
  connectGarminPersonalKeyBodySchema,
  garminLoginBodySchema,
  garminLoginResponseSchema,
  garminMfaBodySchema,
  oauthConnectUrlResponseSchema,
  withingsPushSubscribeResponseSchema,
} from '../schemas/sync.ts'
import { errorResponse } from './responses.ts'

const oauthCallbackQuerySchema = z.object({
  code: z.string().optional().meta({ description: 'The authorization code the provider returned' }),
  error: z
    .string()
    .optional()
    .meta({ description: 'Set by the provider when the user declined or it failed' }),
  state: z.string().optional().meta({ description: 'The state the sign-in was started with' }),
})

const authActionSuccess = (description: string) => ({
  content: { 'application/json': { schema: authActionResponseSchema } },
  description,
})

interface OAuthProvider {
  name: string
  slug: string
}

const connectOperation = ({ name }: OAuthProvider): ZodOpenApiOperationObject => ({
  description: `Start connecting ${name}: answers the URL of ${name}'s consent screen to send the browser to. ${name} then redirects to the callback, which hands the code to the ${name} page to finish with the complete endpoint.`,
  responses: {
    200: {
      content: { 'application/json': { schema: oauthConnectUrlResponseSchema } },
      description: 'The consent URL',
    },
    400: errorResponse(`${name} sign-in is not configured on this server`),
    401: errorResponse('Not authenticated'),
  },
  security: [{ bearerAuth: [] }],
  summary: `Start connecting ${name}`,
  tags: ['Sync'],
})

const callbackOperation = ({ name, slug }: OAuthProvider): ZodOpenApiOperationObject => ({
  description: `The redirect URI registered with ${name}. It links nothing, since ${name}'s redirect carries no Aurboda login: it checks the state and redirects to the ${name} page, \`/data-sources/${slug}?${slug}_code=…&${slug}_state=…\` for the signed-in page to finish with the complete endpoint, or \`/data-sources/${slug}?error=<code>\` with \`auth_failed\`, \`not_configured\` or \`invalid_state\`.`,
  requestParams: { query: oauthCallbackQuerySchema },
  responses: { 302: { description: `Redirect to the ${name} page` } },
  summary: `${name} redirect target`,
  tags: ['Sync'],
  'x-audience': 'login',
})

const completeOperation = ({ name }: OAuthProvider): ZodOpenApiOperationObject => ({
  description: `Finish a ${name} sign-in with the code and state the callback handed to the page. Refused unless the signed-in user is the user that started it.`,
  requestBody: { content: { 'application/json': { schema: completeOAuthBodySchema } } },
  responses: {
    200: authActionSuccess(`${name} connected`),
    400: errorResponse(
      `Invalid body, an expired or tampered state, ${name} not configured, or ${name} did not complete the connection`,
    ),
    403: errorResponse('The sign-in was started from another Aurboda account'),
  },
  security: [{ bearerAuth: [] }],
  summary: `Finish connecting ${name}`,
  tags: ['Sync'],
})

const disconnectOperation = (summary: string, description: string): ZodOpenApiOperationObject => ({
  description,
  responses: {
    200: authActionSuccess('Disconnected'),
    500: errorResponse('Disconnecting failed'),
  },
  security: [{ bearerAuth: [] }],
  summary,
  tags: ['Sync'],
})

const oura: OAuthProvider = { name: 'Oura', slug: 'oura' }
const strava: OAuthProvider = { name: 'Strava', slug: 'strava' }
const gravl: OAuthProvider = { name: 'Gravl', slug: 'gravl' }
const garmin: OAuthProvider = { name: 'Garmin', slug: 'garmin' }
const dropbox: OAuthProvider = { name: 'Dropbox', slug: 'dropbox' }
const withings: OAuthProvider = { name: 'Withings', slug: 'withings' }
const wahoo: OAuthProvider = { name: 'Wahoo', slug: 'wahoo' }

export const paths: ZodOpenApiPathsObject = {
  '/auth/login/next': {
    post: {
      description:
        'The first step of signing in, for the one field that takes a username or an email. An email is only looked up for a sign-in provider on its domain (as `POST /auth/oidc/discover` does) and never matched to an account: `provider` with that provider and the email as `login_hint`, or `no_provider`. A username answers `password` with the enabled providers linked to the account, or `provider` with those when the account has no password its user knows. An unknown username answers exactly as an account with only a password does. With password sign-in turned off on the server, a username with enabled linked providers answers `provider` with them, and every other username answers `password` while any account still has only a password, else `no_password`, so the answer never tells who still relies on a password. Public; sign-in has no MCP twin.',
      requestBody: { content: { 'application/json': { schema: loginNextBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: loginNextResponseSchema } },
          description: 'How the sign-in goes on',
        },
        400: errorResponse('Nothing typed, or too long'),
        429: errorResponse('Too many requests from this address'),
      },
      summary: 'Choose the next sign-in step',
      tags: ['Auth'],
      'x-audience': 'login',
    },
  },
  '/auth/oidc/discover': {
    post: {
      description:
        "Find the sign-in provider for an email: WebFinger at the email's domain, then that domain's own OpenID Connect discovery document. A provider the admin configured for the issuer found is answered as is; otherwise Aurboda registers with the issuer by itself (dynamic client registration) and answers that. Start the sign-in with the provider's id and the email as login_hint. Public.",
      requestBody: { content: { 'application/json': { schema: oidcDiscoverBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: oidcDiscoverResponseSchema } },
          description: 'found is true with the provider, or false when none was found',
        },
        400: errorResponse('Not an email address'),
        403: errorResponse('Finding providers from the email is turned off on this server'),
        429: errorResponse('Too many lookups from this address or for this domain'),
      },
      summary: 'Find the sign-in provider for an email',
      tags: ['Auth'],
      'x-audience': 'login',
    },
  },
  '/auth/dropbox/complete': { post: completeOperation(dropbox) },
  '/auth/dropbox/connect': { get: connectOperation(dropbox) },
  '/auth/dropbox/disconnect': {
    post: disconnectOperation(
      'Disconnect Dropbox',
      'Disconnect Dropbox: revoke the grant at Dropbox (best effort), delete it, and forget the folder listing position and the Dropbox sync state. Activities already imported stay.',
    ),
  },
  '/auth/dropboxcb': { get: callbackOperation(dropbox) },
  '/auth/wahoo/complete': { post: completeOperation(wahoo) },
  '/auth/wahoo/connect': { get: connectOperation(wahoo) },
  '/auth/wahoo/disconnect': {
    post: disconnectOperation(
      'Disconnect Wahoo',
      "Disconnect Wahoo: revoke the app's access at Wahoo (best effort), delete the grant, and forget the Wahoo sync state. Activities already imported stay, and so does the record of which workouts were imported, so connecting again does not import them twice.",
    ),
  },
  '/auth/wahoocb': { get: callbackOperation(wahoo) },
  '/auth/garmin/disconnect': {
    post: disconnectOperation(
      'Disconnect the Garmin login',
      'Remove the Garmin Connect session tokens stored by the Garmin login (email and password). Reconnecting needs the credentials again. Connect with Garmin and a Personal API key are not affected.',
    ),
  },
  '/auth/garmin/login': {
    post: {
      description:
        'Connect Garmin with the Garmin Connect email and password. The credentials are used once and never stored; only the session tokens are kept. When the account has MFA, the answer has `mfa_required: true` and the code Garmin sends is given to `POST /auth/garmin/mfa`.',
      requestBody: { content: { 'application/json': { schema: garminLoginBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: garminLoginResponseSchema } },
          description: 'Logged in, or an MFA code is required',
        },
        400: errorResponse('Email and password are required'),
        401: errorResponse('Garmin refused the login'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Log in to Garmin Connect',
      tags: ['Sync'],
    },
  },
  '/auth/garmin/mfa': {
    post: {
      description: 'Finish a Garmin Connect login that answered `mfa_required` with the code Garmin sent.',
      requestBody: { content: { 'application/json': { schema: garminMfaBodySchema } } },
      responses: {
        200: authActionSuccess('Logged in'),
        400: errorResponse('MFA code is required'),
        401: errorResponse('Garmin refused the code'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Verify a Garmin MFA code',
      tags: ['Sync'],
    },
  },
  '/auth/garmin/oauth/complete': { post: completeOperation(garmin) },
  '/auth/garmin/oauth/connect': { get: connectOperation(garmin) },
  '/auth/garmin/oauth/disconnect': {
    post: disconnectOperation(
      'Disconnect Connect with Garmin',
      'Disconnect Connect with Garmin (the Garmin Connect Developer Program): deregister with Garmin, delete the grant and the Garmin user id mapping, and clear the push sync state.',
    ),
  },
  '/auth/garmin/personal-key': {
    post: {
      description:
        "Connect Garmin with a Personal API key from Garmin's official Personal API, with the date it expires. Admins can turn this off for the server.",
      requestBody: { content: { 'application/json': { schema: connectGarminPersonalKeyBodySchema } } },
      responses: {
        200: authActionSuccess('Key connected'),
        400: errorResponse('Invalid body, or the expiry date has already passed'),
        401: errorResponse('Garmin refused the key'),
        403: errorResponse('Connecting a Garmin Personal API key is turned off on this server'),
        502: errorResponse('Another Garmin failure'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Connect a Garmin Personal API key',
      tags: ['Sync'],
    },
  },
  '/auth/garmin/personal-key/disconnect': {
    post: disconnectOperation(
      'Disconnect the Garmin Personal API key',
      'Delete the stored Garmin Personal API key and mark its expiry reminders read. Revoke the key in Garmin Connect too if it is no longer used.',
    ),
  },
  '/auth/garmincb': { get: callbackOperation(garmin) },
  '/auth/gravl/complete': { post: completeOperation(gravl) },
  '/auth/gravl/connect': { get: connectOperation(gravl) },
  '/auth/gravl/disconnect': {
    post: disconnectOperation(
      'Disconnect Gravl',
      'Disconnect Gravl: revoke the grant at Gravl (best effort) and clear it here. A personal token in the settings is not affected.',
    ),
  },
  '/auth/gravlcb': { get: callbackOperation(gravl) },
  '/auth/oura/complete': { post: completeOperation(oura) },
  '/auth/oura/connect': { get: connectOperation(oura) },
  '/auth/oura/disconnect': {
    post: disconnectOperation(
      'Disconnect Oura',
      'Disconnect Oura: revoke the grant at Oura (best effort), delete it, reset the Oura sync state and remove the Oura user mapping.',
    ),
  },
  '/auth/ouracb': { get: callbackOperation(oura) },
  '/auth/session': {
    get: {
      description:
        'The account the bearer token signs in to, and whether it is an admin. The Android app checks a token an embedded page hands it with this before keeping it.',
      responses: {
        200: {
          content: { 'application/json': { schema: sessionInfoResponseSchema } },
          description: 'The signed-in account',
        },
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Who is signed in',
      tags: ['Auth'],
    },
  },
  '/auth/confirmation': {
    get: {
      description: `Until when this session counts as confirmed, and the ways the account has to confirm it. Every sign-in confirms the session it starts for ${CONFIRMATION_MINUTES} minutes: with a password, a passkey or a sign-in provider, by signing up, with a recovery link, and by changing or removing the password. Renewing a session, signing out everywhere, and removing the password while the admin has password sign-in off hand on what is left, with the same end. A token from \`GET /auth/token\` is not confirmed. \`wait_until\` tells of a wait that \`POST /auth/confirmation/wait\` started. No MCP twin: it is about the caller's own session.`,
      responses: {
        200: {
          content: { 'application/json': { schema: confirmationResponseSchema } },
          description: 'The end of the confirmation, and the ways to confirm',
        },
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'See whether my session is confirmed',
      tags: ['Auth'],
    },
  },
  '/auth/confirmation/wait': {
    post: {
      description: `For someone who is signed in but cannot confirm: after ${CONFIRMATION_WAIT_DAYS} days this session counts as confirmed for as many days. The account is told in the app, as push, and by email at a confirmed address. A wait that runs, or a session that is confirmed, is answered as it is. Signing in to the account ends it; renewing the session and signing out everywhere carry it over. Allowed for a read-only account. No MCP twin: it is about the caller's own session.`,
      responses: {
        200: {
          content: { 'application/json': { schema: confirmationResponseSchema } },
          description: 'The end of the wait, and the ways to confirm',
        },
        401: errorResponse('Not authenticated'),
        429: errorResponse('Too many waits started for this account in the last hour'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Start the wait for a session that cannot confirm',
      tags: ['Auth'],
    },
  },
  '/auth/session/renew': {
    post: {
      description:
        "Swap the session token for a renewable one, issued now. A renewable token stops working 30 days after it was issued, so a client that calls this must store the new token and call it again while in use (the web app and the Android app do so daily). Takes a renewable token that is still valid, or the token of a sign-in, which has no maximum age: a client that cannot store a new token keeps using that one. The old token is not ended: that takes `POST /auth/sessions/revoke-all`. Allowed for a read-only account. No MCP twin: it is about the caller's own session.",
      responses: {
        200: {
          content: { 'application/json': { schema: sessionTokenResponseSchema } },
          description: 'The renewable token',
        },
        401: errorResponse('Not authenticated, or the renewable token expired'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Renew my session',
      tags: ['Auth'],
    },
  },
  '/auth/sessions/revoke-all': {
    post: {
      description:
        "Sign out everywhere: end every other session token of the signed-in account (other browsers, the Android app, `GET /auth/token` tokens). API tokens, MCP sign-ins and Health Bridge devices keep working. The answer's token is the new session, a renewable one: the client replaces the token it holds with it. Allowed for a read-only account. No MCP twin: it is session-only.",
      responses: {
        200: {
          content: { 'application/json': { schema: sessionTokenResponseSchema } },
          description: 'The other sessions are ended; the answer carries the new session token',
        },
        401: errorResponse('Not authenticated'),
        409: errorResponse(
          "The account has no account record to store the change on (ask the server's admin)",
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sign out everywhere',
      tags: ['Auth'],
    },
  },
  '/auth/strava/complete': { post: completeOperation(strava) },
  '/auth/strava/connect': { get: connectOperation(strava) },
  '/auth/strava/disconnect': {
    post: disconnectOperation(
      'Disconnect Strava',
      'Disconnect Strava: clear the stored token and remove the Strava athlete mapping.',
    ),
  },
  '/auth/stravacb': { get: callbackOperation(strava) },
  '/auth/token': {
    get: {
      deprecated: true,
      description:
        'Create a fresh session token for the signed-in user. It cannot be named, listed or revoked: use `POST /auth/tokens` for a named API token that can.',
      responses: {
        200: {
          content: { 'application/json': { schema: authTokenResponseSchema } },
          description: 'A fresh token',
        },
        401: errorResponse('Not signed in, or the session was ended while the request ran'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create a session token (deprecated)',
      tags: ['Auth'],
    },
  },
  '/auth/tokens': {
    get: {
      description:
        "List the signed-in user's named API tokens, newest first, with what each may do, its expiry and what it has been used for. Expired ones are listed too, with `expired: true`, until 30 days after they expired; then they are deleted. The secrets are never listed.",
      responses: {
        200: {
          content: { 'application/json': { schema: apiTokensResponseSchema } },
          description: 'The tokens',
        },
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List API tokens',
      tags: ['Auth'],
    },
    post: {
      description:
        'Create a named API token. It reads and writes the account’s data, but cannot change how the account is signed in to, export the whole database, delete the account or change the server’s settings (the operations that need a signed-in session say so): use it as a Bearer token for the API and `/mcp`, as the password in HTTP Basic auth for `POST /ownTracks`, or in a scrobbler app as the ListenBrainz token (`/listenbrainz`) or the Last.fm/GNU FM password (`/audioscrobbler/2.0/`). The secret is in the response only; only its hash is stored. It is not a login method: `POST /login` does not take it. `scopes` limits it: to `read`, to changing chosen areas (`write:<area>`), to the whole account without running the server (`account`), to running the server (`admin`, which only an admin can give) or to one data source, and everything else refuses it with 403. `account` and the scope of a data source are given alone; the others can be combined. After `expires_at` it is refused everywhere, with 401 (403 on the Last.fm endpoint); it stays listed for 30 days, in which it can be given a new expiry, and is then deleted.',
      requestBody: { content: { 'application/json': { schema: createApiTokenBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: createApiTokenResponseSchema } },
          description: 'The created token, with its secret',
        },
        400: errorResponse(
          'Invalid name, scopes or expiry, `admin` asked for by someone who is no admin, or the user already has the maximum number of tokens',
        ),
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create an API token',
      tags: ['Auth'],
    },
  },
  '/auth/tokens/{id}': {
    delete: {
      description:
        "Revoke one of the signed-in user's API tokens. It stops working at once and cannot be restored.",
      requestParams: { path: z.object({ id: z.string().meta({ description: 'The token id' }) }) },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Revoked',
        },
        401: errorResponse('Not authenticated'),
        404: errorResponse('No such token for this user'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Revoke an API token',
      tags: ['Auth'],
    },
    patch: {
      description:
        "Change the name, the scopes or the expiry of one of the signed-in user's API tokens. The secret stays the same, and the change applies to the next request made with it. A field left out is unchanged; `scopes` replaces what the token had, by the same rules as `POST /auth/tokens`; `scopes: null` gives full access and `expires_at: null` removes the expiry. A new expiry makes an expired token work again, until it is deleted 30 days after it expired.",
      requestBody: { content: { 'application/json': { schema: updateApiTokenBodySchema } } },
      requestParams: { path: z.object({ id: z.string().meta({ description: 'The token id' }) }) },
      responses: {
        200: {
          content: { 'application/json': { schema: apiTokenResponseSchema } },
          description: 'The token as it is now',
        },
        400: errorResponse(
          'Nothing to change, an invalid name, scopes or expiry, or `admin` asked for by someone who is no admin',
        ),
        401: errorResponse('Not authenticated'),
        404: errorResponse('No such token for this user'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Change an API token',
      tags: ['Auth'],
    },
  },
  '/auth/withings/complete': { post: completeOperation(withings) },
  '/auth/withings/connect': { get: connectOperation(withings) },
  '/auth/withings/disconnect': {
    post: disconnectOperation(
      'Disconnect Withings',
      'Disconnect Withings: revoke the data notifications (best effort), remove the Withings user mapping and delete the grant. Measurements already synced are kept.',
    ),
  },
  '/auth/withings/subscribe': {
    post: {
      description:
        'Ask Withings again to notify this server of new measurements (weight and body composition, temperature, blood pressure and heart rate, and profile changes). Withings checks the notify URL first, so this fails while it cannot reach the server. The answer carries the new push status; a refusal is reported in it, not as an error. The same as the run_source_task MCP tool with task subscribe_withings_push.',
      responses: {
        200: {
          content: { 'application/json': { schema: withingsPushSubscribeResponseSchema } },
          description: 'The push subscription status after trying',
        },
        400: errorResponse('Withings is not connected'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Retry the Withings push subscription',
      tags: ['Sync'],
    },
  },
  '/auth/withingscb': { get: callbackOperation(withings) },
  '/oauth/authorizations': {
    post: {
      description:
        'The signed-in user allows an MCP client or an app, from the web app’s consent page that `/authorize` redirects to. Issues an authorization code (valid 10 minutes) for the user and answers the `redirect_url` to send the browser to: the client’s `redirect_uri` carrying `code` and, when given, `state`. An app gets the scopes in `scope`, or all it registered when there is none; an MCP client gets what `access` says, whatever `scope` says: the whole account, or only reading it. Another choice for a client that is connected already replaces the first once the client exchanges its code. Allowed for a read-only account, since connecting a client stores none of its data.',
      requestBody: { content: { 'application/json': { schema: oauthAuthorizationBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: oauthAuthorizationResponseSchema } },
          description: 'Allowed: where to send the browser',
        },
        400: errorResponse(
          'Invalid body, an unknown client, a redirect URI the client did not register, a scope the app did not register, `access` for an app, or a PKCE method other than S256',
        ),
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Allow an MCP client or an app',
      tags: ['Auth'],
    },
  },
  '/oauth/connections': {
    get: {
      description:
        'The apps and MCP clients connected to the account: each client that holds a live token for it, newest first, with what it may do.',
      responses: {
        200: {
          content: { 'application/json': { schema: connectedAppsResponseSchema } },
          description: 'The connected apps',
        },
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List connected apps',
      tags: ['Auth'],
    },
  },
  '/oauth/connections/{client_id}': {
    delete: {
      description:
        'Disconnect an app or MCP client: every token it holds for the account stops working at once. It has to ask again to connect. What it already published or stored stays. Allowed for a read-only account.',
      requestParams: {
        path: z.object({
          client_id: z.string().meta({ description: 'Client ID, from `GET /oauth/connections`' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Disconnected',
        },
        401: errorResponse('Not authenticated'),
        404: errorResponse('No such app is connected'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Disconnect an app',
      tags: ['Auth'],
    },
  },
  '/oauth/clients/{client_id}': {
    get: {
      description:
        'A registered OAuth client, for the consent page to show: its name and redirect URIs, and for an app (registered through `POST /v1/apps`) its website and scopes. An MCP client (registered through `/register`) has no scopes; `last_access` is what the user gave it the last time.',
      requestParams: {
        path: z.object({
          client_id: z.string().meta({ description: 'Client ID from registration' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: oauthClientInfoResponseSchema } },
          description: 'The client',
        },
        401: errorResponse('Not authenticated'),
        404: errorResponse('No client with that ID'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get an OAuth client',
      tags: ['Auth'],
    },
  },
  '/v1/apps': {
    post: {
      description:
        'Register an app, the way Mastodon clients do. The app gets a client ID and a secret, asks people to connect at `/authorize` (PKCE S256 required) and exchanges the code at `/oauth/token`. Its tokens open only what their scopes name, never `/mcp` or the rest of this API. See docs/mastodon-api.md. No authentication. Rate limited.',
      requestBody: {
        content: {
          'application/json': { schema: mastodonAppBodySchema },
          'application/x-www-form-urlencoded': { schema: mastodonAppBodySchema },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: mastodonAppResponseSchema } },
          description: 'The registered app, with its secret',
        },
        422: {
          content: { 'application/json': { schema: plainErrorSchema } },
          description: 'No name, no usable redirect URI, too many or too long ones, or an unknown scope',
        },
        429: errorResponse('Too many requests'),
      },
      summary: 'Register an app',
      tags: ['Auth'],
      'x-audience': 'login',
    },
  },
  '/signup': {
    post: {
      description:
        "Create an account with a username and password, and an invitation when the server's signup mode is invite_only. Answers a token, signed in. The first account on a server becomes its admin. Refused while the admin has turned password sign-in off: sign up with a passkey or a sign-in provider then.",
      requestBody: { content: { 'application/json': { schema: signupBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: signupResponseSchema } },
          description: 'Signed up',
        },
        400: errorResponse('Invalid body, or a username that breaks the rule or is reserved'),
        403: errorResponse(
          'Signup is closed, the invitation is missing or invalid, or password sign-up is turned off on this server',
        ),
        409: errorResponse('Username already exists'),
        429: errorResponse('Too many signups; Retry-After says when to try again'),
      },
      summary: 'Sign up',
      tags: ['Auth'],
      'x-audience': 'login',
    },
  },
}
