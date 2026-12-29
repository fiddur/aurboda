import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  audioscrobblerErrorSchema,
  audioscrobblerNowPlayingResponseSchema,
  audioscrobblerRequestSchema,
  audioscrobblerScrobblesResponseSchema,
  audioscrobblerSessionResponseSchema,
  listenBrainzErrorSchema,
  listenBrainzListenCountResponseSchema,
  listenBrainzListensQuerySchema,
  listenBrainzListensResponseSchema,
  listenBrainzPlayingNowResponseSchema,
  listenBrainzStatusResponseSchema,
  listenBrainzSubmitListensBodySchema,
  listenBrainzValidateTokenResponseSchema,
} from '../schemas/scrobble-receiver.ts'

const DOCS = 'https://github.com/fiddur/aurboda/blob/main/docs/lastfm.md'

const stored =
  "Each play is stored exactly as the Last.fm pull stores it: a `raw_records` row (source `lastfm`, record type `scrobble`, with `received_via` and the sending app as `client`) and a `music_scrobble` activity, keyed by the play's time, track and artist, so a play that also arrives from the pull is stored once. Deduction and tag rules then run over the plays."

const lbNote = `A ListenBrainz-compatible endpoint for scrobbler apps (see ${DOCS}); it answers ListenBrainz's shapes, not Aurboda's \`{ success, … }\` envelope.`

const lbError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: listenBrainzErrorSchema } },
  description,
})

const asNote = `A Last.fm 2.0 (Audioscrobbler, as GNU FM and Libre.fm speak it) compatible endpoint for scrobbler apps (see ${DOCS}). Dispatches on \`method\`: \`auth.getMobileSession\` takes any \`username\` and an Aurboda API token as \`password\`, and answers a session whose key is that token (one limited to \`source:scrobbles\` is enough); \`track.scrobble\` (up to 50 plays) and \`track.updateNowPlaying\` (accepted, not stored) take it as \`sk\`. \`api_key\` and \`api_sig\` are accepted and not checked: each app signs with its own Last.fm secret. ${stored} A play without artist, track or timestamp, or more than a day in the future, is answered as ignored. Answers XML, or JSON with \`format=json\`, in Last.fm's shapes; errors are Last.fm's codes (3 unknown method, 4 bad token, 6 missing parameters, 9 bad session key, 16 temporary).`

const asError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: audioscrobblerErrorSchema }, 'text/xml': { schema: z.string() } },
  description,
})

/** Fresh objects per operation: shared ones become YAML aliases, which the Kotlin generator caps. */
const asResponses = () => ({
  200: {
    content: {
      'application/json': {
        schema: z.union([
          audioscrobblerSessionResponseSchema,
          audioscrobblerScrobblesResponseSchema,
          audioscrobblerNowPlayingResponseSchema,
        ]),
      },
      'text/xml': { schema: z.string().meta({ description: 'The same in `<lfm status="ok">` XML' }) },
    },
    description: 'The session, the scrobbles accepted and ignored, or the now-playing echo',
  },
  400: asError('An unknown method (3) or no or too many scrobbles (6)'),
  402: asError(
    'The account is read-only: its plan expired past the grace period, so nothing is stored until it is renewed (16)',
  ),
  403: asError(
    'The password (4) or session key (9) is not a live API token, has expired, or is limited to another data source; `message` says which',
  ),
  500: asError('Storing failed (16); the app sends the plays again'),
})

const lbUserName = () =>
  z.object({
    user_name: z
      .string()
      .meta({ description: "The token owner's Aurboda username, as `validate-token` answers it" }),
  })

const lbRead = `Authenticates with \`Authorization: Token <API token>\` (or \`Bearer\`); \`user_name\` must be the token's own user. Lists the stored scrobbles (\`raw_records\` with source \`lastfm\`, record type \`scrobble\`), however they arrived; media plays are not included. ${lbNote}`

/** Fresh objects per operation: shared ones become YAML aliases, which the Kotlin generator caps. */
const lbReadErrors = () => ({
  401: lbError('No Authorization header, not a live API token, or one that has expired'),
  403: lbError('The API token is limited to another data source'),
  404: lbError("`user_name` is not the token's user"),
  500: lbError('The scrobbles could not be read'),
})

export const paths: ZodOpenApiPathsObject = {
  '/audioscrobbler/2.0': {
    get: {
      description: `${asNote} Over GET the parameters are in the query.`,
      requestParams: { query: audioscrobblerRequestSchema },
      responses: asResponses(),
      summary: 'Last.fm 2.0 API call (query)',
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
    post: {
      description: `${asNote} Also served at \`/audioscrobbler/2.0/\`, the API root apps are given. At most 1 MB.`,
      requestBody: {
        content: { 'application/x-www-form-urlencoded': { schema: audioscrobblerRequestSchema } },
      },
      responses: { ...asResponses(), 413: asError('The body is over 1 MB (6)') },
      summary: 'Last.fm 2.0 API call',
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
  '/listenbrainz/1/submit-listens': {
    post: {
      description: `Submit listens. Authenticates with \`Authorization: Token <API token>\` (or \`Bearer\`). \`single\` and \`import\` (up to 1000) listens are stored; \`playing_now\` is accepted and not stored; a listen more than a day in the future is skipped. ${stored} At most 2 MB. ${lbNote}`,
      requestBody: { content: { 'application/json': { schema: listenBrainzSubmitListensBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: listenBrainzStatusResponseSchema } },
          description: 'Accepted',
        },
        400: lbError('The body is not JSON or not a valid submission'),
        401: lbError('No Authorization header, not a live API token, or one that has expired'),
        402: lbError(
          'The account is read-only: its plan expired past the grace period, so nothing is stored',
        ),
        403: lbError('The API token is limited to another data source'),
        413: lbError('The body is over 2 MB'),
        500: lbError('Storing failed; the app sends the listens again'),
      },
      summary: 'Submit ListenBrainz listens',
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
  '/listenbrainz/1/validate-token': {
    get: {
      description: `Check an API token, from \`Authorization: Token <API token>\` or the \`token\` query parameter. Answers 200 either way, as ListenBrainz does; for an expired token, or one limited to another data source, \`message\` says so. ${lbNote}`,
      requestParams: {
        query: z.object({
          token: z
            .string()
            .optional()
            .meta({ description: 'The API token, when not in the Authorization header' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: listenBrainzValidateTokenResponseSchema } },
          description: 'Whether the token is valid, and whose it is',
        },
      },
      summary: 'Validate a ListenBrainz token',
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
  '/listenbrainz/1/user/{user_name}/listens': {
    get: {
      description: `The user's listens, newest first: the newest \`count\` by default; before \`max_ts\`; or, with \`min_ts\` alone, the \`count\` right after it. Both bounds are exclusive. ${lbRead}`,
      requestParams: { path: lbUserName(), query: listenBrainzListensQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: listenBrainzListensResponseSchema } },
          description: 'The listens, with the times of the oldest and newest of all',
        },
        400: lbError('`count`, `max_ts` or `min_ts` is not a non-negative integer'),
        ...lbReadErrors(),
      },
      summary: "List a user's ListenBrainz listens",
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
  '/listenbrainz/1/user/{user_name}/playing-now': {
    get: {
      description: `What the user is playing now: always nothing, as now-playing is accepted and not stored. ${lbRead}`,
      requestParams: { path: lbUserName() },
      responses: {
        200: {
          content: { 'application/json': { schema: listenBrainzPlayingNowResponseSchema } },
          description: 'No listen',
        },
        ...lbReadErrors(),
      },
      summary: "A user's ListenBrainz now-playing",
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
  '/listenbrainz/1/user/{user_name}/listen-count': {
    get: {
      description: `How many scrobbles the user has. ${lbRead}`,
      requestParams: { path: lbUserName() },
      responses: {
        200: {
          content: { 'application/json': { schema: listenBrainzListenCountResponseSchema } },
          description: 'The count',
        },
        ...lbReadErrors(),
      },
      summary: "Count a user's ListenBrainz listens",
      tags: ['Scrobble receivers'],
      'x-audience': 'webhook',
    },
  },
}
