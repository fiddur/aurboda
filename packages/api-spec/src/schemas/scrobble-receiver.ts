import { z } from 'zod'

export const LISTENBRAINZ_MAX_IMPORT_LISTENS = 1000
export const AUDIOSCROBBLER_MAX_BATCH = 50

export const listenBrainzAdditionalInfoSchema = z
  .object({
    artist_mbids: z.array(z.string()).optional().meta({ description: 'MusicBrainz ids of the artists' }),
    media_player: z.string().optional().meta({ description: 'The player the track was played in' }),
    recording_mbid: z.string().optional().meta({ description: 'MusicBrainz id of the recording' }),
    release_mbid: z.string().optional().meta({ description: 'MusicBrainz id of the release (album)' }),
    submission_client: z.string().optional().meta({ description: 'The app that sent the listen' }),
  })
  .passthrough()
  .meta({
    description: 'Extra data about a listen; clients send many more keys, which are accepted and ignored',
    id: 'ListenBrainzAdditionalInfo',
  })

export const listenBrainzTrackMetadataSchema = z
  .object({
    additional_info: listenBrainzAdditionalInfoSchema.optional(),
    artist_name: z.string().trim().min(1).meta({ description: 'The artist' }),
    release_name: z.string().optional().meta({ description: 'The album' }),
    track_name: z.string().trim().min(1).meta({ description: 'The track' }),
  })
  .passthrough()
  .meta({ id: 'ListenBrainzTrackMetadata' })

export const listenBrainzListenSchema = z
  .object({
    listened_at: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'When the listen began, in Unix seconds; required unless `playing_now`' }),
    track_metadata: listenBrainzTrackMetadataSchema,
  })
  .passthrough()
  .meta({ id: 'ListenBrainzListen' })

export type ListenBrainzListen = z.infer<typeof listenBrainzListenSchema>

export const listenBrainzListenTypes = ['single', 'playing_now', 'import'] as const

export const listenBrainzSubmitListensBodySchema = z
  .object({
    listen_type: z.enum(listenBrainzListenTypes).meta({
      description:
        '`single`: exactly one listen; `import`: up to 1000; `playing_now`: one listen without `listened_at`, accepted and not stored',
    }),
    payload: z.array(listenBrainzListenSchema).min(1).meta({ description: 'The listens' }),
  })
  .meta({
    description: 'A ListenBrainz `submit-listens` body, as ListenBrainz clients send it',
    id: 'ListenBrainzSubmitListensBody',
  })

export type ListenBrainzSubmitListensBody = z.infer<typeof listenBrainzSubmitListensBodySchema>

export const listenBrainzStatusResponseSchema = z
  .object({ status: z.literal('ok') })
  .meta({ description: 'ListenBrainz: the listens were accepted', id: 'ListenBrainzStatusResponse' })

export type ListenBrainzStatusResponse = z.infer<typeof listenBrainzStatusResponseSchema>

export const listenBrainzErrorSchema = z
  .object({
    code: z.number().int().meta({ description: 'The HTTP status' }),
    error: z.string().meta({ description: 'What is wrong' }),
  })
  .meta({ description: "ListenBrainz's error shape", id: 'ListenBrainzError' })

export type ListenBrainzError = z.infer<typeof listenBrainzErrorSchema>

export const listenBrainzValidateTokenResponseSchema = z
  .object({
    code: z.literal(200),
    message: z.string().meta({ description: '"Token valid.", "Token invalid." or why the token is refused' }),
    user_name: z.string().optional().meta({ description: "The token owner's Aurboda username, when valid" }),
    valid: z.boolean(),
  })
  .meta({
    description: 'ListenBrainz `validate-token` answer; ListenBrainz answers 200 for an invalid token too',
    id: 'ListenBrainzValidateTokenResponse',
  })

export type ListenBrainzValidateTokenResponse = z.infer<typeof listenBrainzValidateTokenResponseSchema>

const unixSecondsParam = (description: string) =>
  z
    .string()
    .optional()
    .meta({ description: `${description}, in Unix seconds (a non-negative integer)` })

export const listenBrainzListensQuerySchema = z
  .object({
    count: z
      .string()
      .optional()
      .meta({ description: 'How many listens to answer: default 25, held to 1…1000' }),
    max_ts: unixSecondsParam('Only listens before this time'),
    min_ts: unixSecondsParam('Only listens after this time; alone, the ones right after it'),
  })
  .meta({ description: 'ListenBrainz `listens` query parameters', id: 'ListenBrainzListensQuery' })

export type ListenBrainzListensQuery = z.infer<typeof listenBrainzListensQuerySchema>

export const listenBrainzStoredListenSchema = z
  .object({
    inserted_at: z.number().int().meta({ description: 'When Aurboda stored the listen, in Unix seconds' }),
    listened_at: z.number().int().meta({ description: 'When the listen began, in Unix seconds' }),
    track_metadata: listenBrainzTrackMetadataSchema,
    user_name: z.string().meta({ description: "The token owner's Aurboda username" }),
  })
  .meta({ description: 'A stored scrobble, as ListenBrainz lists a listen', id: 'ListenBrainzStoredListen' })

export type ListenBrainzStoredListen = z.infer<typeof listenBrainzStoredListenSchema>

export const listenBrainzListensResponseSchema = z
  .object({
    payload: z.object({
      count: z.number().int().meta({ description: 'How many listens this answer holds' }),
      latest_listen_ts: z
        .number()
        .int()
        .meta({ description: "The user's newest listen of all, in Unix seconds; 0 when there are none" }),
      listens: z.array(listenBrainzStoredListenSchema).meta({ description: 'The listens, newest first' }),
      oldest_listen_ts: z
        .number()
        .int()
        .meta({ description: "The user's oldest listen of all, in Unix seconds; 0 when there are none" }),
      user_id: z.string().meta({ description: "The token owner's Aurboda username" }),
    }),
  })
  .meta({ description: 'ListenBrainz `listens` answer', id: 'ListenBrainzListensResponse' })

export type ListenBrainzListensResponse = z.infer<typeof listenBrainzListensResponseSchema>

export const listenBrainzPlayingNowResponseSchema = z
  .object({
    payload: z.object({
      count: z.number().int().meta({ description: 'Always 0: now-playing is not stored' }),
      listens: z.array(listenBrainzListenSchema).meta({ description: 'Always empty' }),
      playing_now: z.boolean().meta({ description: 'Always true: this answers what is playing now' }),
      user_id: z.string().meta({ description: "The token owner's Aurboda username" }),
    }),
  })
  .meta({ description: 'ListenBrainz `playing-now` answer', id: 'ListenBrainzPlayingNowResponse' })

export type ListenBrainzPlayingNowResponse = z.infer<typeof listenBrainzPlayingNowResponseSchema>

export const listenBrainzListenCountResponseSchema = z
  .object({
    payload: z.object({ count: z.number().int().meta({ description: 'How many scrobbles the user has' }) }),
  })
  .meta({ description: 'ListenBrainz `listen-count` answer', id: 'ListenBrainzListenCountResponse' })

export type ListenBrainzListenCountResponse = z.infer<typeof listenBrainzListenCountResponseSchema>

export const audioscrobblerRequestSchema = z
  .object({
    api_key: z.string().optional().meta({ description: "The app's own Last.fm API key; not checked" }),
    api_sig: z.string().optional().meta({ description: "The app's request signature; not checked" }),
    format: z.string().optional().meta({ description: '`json` for JSON, otherwise XML' }),
    method: z.string().meta({
      description: '`auth.getMobileSession`, `track.scrobble` or `track.updateNowPlaying` (case-insensitive)',
    }),
    password: z.string().optional().meta({ description: '`auth.getMobileSession`: an Aurboda API token' }),
    sk: z
      .string()
      .optional()
      .meta({ description: 'The session key: the API token `auth.getMobileSession` answered' }),
    username: z.string().optional().meta({ description: '`auth.getMobileSession`: any username; ignored' }),
  })
  .passthrough()
  .meta({
    description:
      'Last.fm 2.0 API parameters, form-encoded (or in the query). `track.scrobble` takes `artist[i]`, `track[i]`, `timestamp[i]` (Unix seconds) and optional `album[i]`, `albumArtist[i]`, `mbid[i]`, `duration[i]` for i = 0…49; `track.updateNowPlaying` takes `artist`, `track` and optional `album`.',
    id: 'AudioscrobblerRequest',
  })

const correctedText = z.object({ '#text': z.string(), corrected: z.string() })

export const audioscrobblerSessionResponseSchema = z
  .object({
    session: z.object({
      key: z.string().meta({ description: 'The session key: the API token itself' }),
      name: z.string().meta({ description: "The token owner's Aurboda username" }),
      subscriber: z.number().int(),
    }),
  })
  .meta({ description: 'Last.fm `auth.getMobileSession` answer (format=json)', id: 'AudioscrobblerSession' })

export type AudioscrobblerSessionResponse = z.infer<typeof audioscrobblerSessionResponseSchema>

const audioscrobblerIgnoredMessage = z.object({ '#text': z.string(), code: z.string() })

export const audioscrobblerScrobbleResultSchema = z
  .object({
    album: correctedText,
    albumArtist: correctedText,
    artist: correctedText,
    ignoredMessage: audioscrobblerIgnoredMessage,
    timestamp: z.string(),
    track: correctedText,
  })
  .meta({ id: 'AudioscrobblerScrobbleResult' })

export type AudioscrobblerScrobbleResult = z.infer<typeof audioscrobblerScrobbleResultSchema>

export const audioscrobblerScrobblesResponseSchema = z
  .object({
    scrobbles: z.object({
      '@attr': z.object({ accepted: z.number().int(), ignored: z.number().int() }),
      scrobble: z.union([audioscrobblerScrobbleResultSchema, z.array(audioscrobblerScrobbleResultSchema)]),
    }),
  })
  .meta({
    description: 'Last.fm `track.scrobble` answer (format=json); `scrobble` is an object when there is one',
    id: 'AudioscrobblerScrobbles',
  })

export type AudioscrobblerScrobblesResponse = z.infer<typeof audioscrobblerScrobblesResponseSchema>

export const audioscrobblerNowPlayingResponseSchema = z
  .object({
    nowplaying: z.object({
      album: correctedText,
      albumArtist: correctedText,
      artist: correctedText,
      ignoredMessage: audioscrobblerIgnoredMessage,
      track: correctedText,
    }),
  })
  .meta({
    description: 'Last.fm `track.updateNowPlaying` answer (format=json)',
    id: 'AudioscrobblerNowPlaying',
  })

export type AudioscrobblerNowPlayingResponse = z.infer<typeof audioscrobblerNowPlayingResponseSchema>

export const audioscrobblerErrorSchema = z
  .object({
    error: z.number().int().meta({ description: 'Last.fm error code' }),
    message: z.string(),
  })
  .meta({ description: "Last.fm's error shape (format=json)", id: 'AudioscrobblerError' })

export type AudioscrobblerError = z.infer<typeof audioscrobblerErrorSchema>
