/** Media plays: MPRIS pushes unified with non-duplicate Last.fm scrobbles, computed at read time. */
import { z } from 'zod'

import { searchFold } from '../search-fold.ts'
import {
  baseResponseSchema,
  createDataResponseSchema,
  dateOnlySchema,
  iso8601DateTimeSchema,
} from './common.ts'

export const mediaPlaySourceSchema = z
  .enum(['mpris', 'lastfm'])
  .meta({ id: 'MediaPlaySource', description: 'Where the play came from' })

export type MediaPlaySource = z.infer<typeof mediaPlaySourceSchema>

export const mediaKindSchema = z.enum(['music', 'spoken', 'video']).meta({
  description:
    'Kind of media: music, spoken (podcasts, audiobooks, talks) or video. Set per artist, else derived at read time',
  id: 'MediaKind',
})

export type MediaKind = z.infer<typeof mediaKindSchema>

export const mediaKindFilterSchema = z.enum(['music', 'spoken', 'video', 'unsorted']).meta({
  description: 'A kind a media summary can be narrowed to; unsorted is the plays with no kind',
  id: 'MediaKindFilter',
})

export type MediaKindFilter = z.infer<typeof mediaKindFilterSchema>

export const mediaPlaySchema = z
  .object({
    album: z.string(),
    artist: z.string(),
    device: z.string(),
    ended_at: iso8601DateTimeSchema.nullable().meta({ description: 'End of the play (null for Last.fm)' }),
    id: z.string().meta({ description: 'Client play id (mpris) or scrobble external id (lastfm)' }),
    kind: mediaKindSchema.nullable().meta({
      description:
        "The artist's kind when one is set; otherwise music for Last.fm plays and for MPRIS plays with an artist and an album; null (unknown) for other MPRIS plays",
    }),
    max_position_secs: z.number().nullable(),
    played_ratio: z
      .number()
      .nullable()
      .meta({ description: 'played_secs / track_secs, null when either is unknown' }),
    played_secs: z.number().nullable().meta({ description: 'Seconds actually played (null for Last.fm)' }),
    player: z.string(),
    seek_count: z.number().int().nullable(),
    source: mediaPlaySourceSchema,
    started_at: iso8601DateTimeSchema,
    title: z.string(),
    track_secs: z.number().nullable().meta({ description: 'Track length in seconds, null when unknown' }),
    url: z.string(),
  })
  .meta({ id: 'MediaPlay', description: 'A media play (video, music, spoken) from MPRIS or Last.fm' })

export type MediaPlay = z.infer<typeof mediaPlaySchema>

export const MEDIA_ARTIST_MAX_LENGTH = 500

/** The key an artist's kind is stored under, so `Bjork` and `Björk` share one. */
export const mediaArtistKey = (artist: string): string => searchFold(artist.trim())

export const mediaPlaysQuerySchema = z
  .object({
    artist: z.string().max(MEDIA_ARTIST_MAX_LENGTH).optional().meta({
      description:
        "Only this artist's plays, the name compared case- and accent-insensitively; a name that is blank once folded matches nothing",
    }),
    end: iso8601DateTimeSchema.meta({ description: 'End of the window (exclusive)' }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .meta({ description: 'Only the first limit plays in the order asked for; all when absent' }),
    order: z
      .enum(['asc', 'desc'])
      .default('asc')
      .meta({ description: 'By started_at: asc (oldest first, the default) or desc (newest first)' }),
    start: iso8601DateTimeSchema.meta({ description: 'Start of the window (inclusive)' }),
  })
  .meta({ id: 'MediaPlaysQuery' })

export type MediaPlaysQuery = z.infer<typeof mediaPlaysQuerySchema>

export const mediaPlayQuerySchema = z
  .object({
    id: z.string().min(1).meta({ description: 'Play id; may contain "/" and other reserved characters' }),
  })
  .meta({ id: 'MediaPlayQuery' })

export type MediaPlayQuery = z.infer<typeof mediaPlayQuerySchema>

export const queryMediaPlaysToolSchema = z
  .object({
    ...mediaPlaysQuerySchema.shape,
    end: mediaPlaysQuerySchema.shape.end.optional().meta({
      description: 'End of the window (exclusive); needed without id',
    }),
    id: mediaPlayQuerySchema.shape.id.optional().meta({
      description:
        'Only this play (an MPRIS play id or a Last.fm scrobble external id). Takes nothing else with it',
    }),
    order: mediaPlaysQuerySchema.shape.order.unwrap().optional().meta({
      description: 'By started_at: asc (oldest first, the default) or desc (newest first)',
    }),
    start: mediaPlaysQuerySchema.shape.start.optional().meta({
      description: 'Start of the window (inclusive); needed without id',
    }),
  })
  .meta({ description: 'Input for reading media plays over MCP', id: 'QueryMediaPlaysToolInput' })

export const mediaPlaysResponseSchema = baseResponseSchema
  .extend({
    data: z
      .array(mediaPlaySchema)
      .optional()
      .meta({ description: 'Plays in the window, sorted by started_at in the order asked for' }),
  })
  .meta({ id: 'MediaPlaysResponse' })

export type MediaPlaysResponse = z.infer<typeof mediaPlaysResponseSchema>

export const mediaPlayResponseSchema = createDataResponseSchema(mediaPlaySchema).meta({
  id: 'MediaPlayResponse',
})

export type MediaPlayResponse = z.infer<typeof mediaPlayResponseSchema>

export const topMediaBySchema = z
  .enum(['artist', 'album', 'track'])
  .meta({ id: 'TopMediaBy', description: 'What plays are grouped by' })

export type TopMediaBy = z.infer<typeof topMediaBySchema>

export const topMediaQuerySchema = z
  .object({
    by: topMediaBySchema,
    end: iso8601DateTimeSchema.meta({ description: 'End of the window (exclusive)' }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .meta({ description: 'Maximum number of entries to return (default 10)' }),
    source: mediaPlaySourceSchema.optional().meta({
      description:
        'Only plays from this source: lastfm counts every Last.fm scrobble, mpris only the MPRIS logger; both when absent (an MPRIS play wins over its duplicate scrobble)',
    }),
    start: iso8601DateTimeSchema.meta({ description: 'Start of the window (inclusive)' }),
  })
  .meta({ id: 'TopMediaQuery' })

export type TopMediaQuery = z.infer<typeof topMediaQuerySchema>

export const topMediaItemSchema = z
  .object({
    name: z.string().meta({
      description: 'The artist; "artist — album" for albums; "artist — title" for tracks',
    }),
    plays: z.number().int().meta({ description: 'Plays in the window' }),
  })
  .meta({ id: 'TopMediaItem' })

export type TopMediaItem = z.infer<typeof topMediaItemSchema>

export const topMediaSchema = z
  .object({
    distinct: z
      .number()
      .int()
      .meta({ description: 'Distinct artists, albums or tracks played in the window' }),
    items: z.array(topMediaItemSchema).meta({ description: 'The most played, most plays first' }),
    total_plays: z.number().int().meta({ description: 'All plays in the window' }),
  })
  .meta({
    description:
      'Plays in a window grouped by artist, album or track: the total, the distinct count and the most played. Plays without the grouping key count towards the total only',
    id: 'TopMedia',
  })

export type TopMedia = z.infer<typeof topMediaSchema>

export const topMediaResponseSchema = createDataResponseSchema(topMediaSchema).meta({
  id: 'TopMediaResponse',
})

export type TopMediaResponse = z.infer<typeof topMediaResponseSchema>

const mediaKindFilterValues = mediaKindFilterSchema.options as readonly string[]

const splitList = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

/** The `kinds` parameter of a media summary: all four when absent or empty, null when one is not a kind. */
export const parseMediaKindsParam = (raw: string | undefined): MediaKindFilter[] | null => {
  const kinds = splitList(raw)
  if (kinds.some((kind) => !mediaKindFilterValues.includes(kind))) return null
  return kinds.length > 0 ? [...new Set(kinds as MediaKindFilter[])] : [...mediaKindFilterSchema.options]
}

export const mediaSummaryBucketSchema = z
  .enum(['day', 'week', 'month', 'year'])
  .meta({ description: 'Size of the buckets of plays over time', id: 'MediaSummaryBucket' })

export type MediaSummaryBucket = z.infer<typeof mediaSummaryBucketSchema>

export const mediaSummaryQuerySchema = z
  .object({
    artist: z.string().max(MEDIA_ARTIST_MAX_LENGTH).optional().meta({
      description:
        "Only this artist's plays, the name compared case- and accent-insensitively; a name that is blank once folded matches nothing",
    }),
    bucket: mediaSummaryBucketSchema.optional().meta({
      description:
        'Size of the buckets; when absent chosen from the local days of the first and last play counted (from the window when there is none): up to 31 days day, up to 183 days week, up to 5 years month, else year',
    }),
    end: iso8601DateTimeSchema.meta({ description: 'End of the window (exclusive)' }),
    kinds: z.string().optional().meta({
      description:
        'Comma-separated kinds to count (music, spoken, video, unsorted); all when absent. kind_counts is never narrowed by it',
      example: 'music,unsorted',
    }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(10)
      .meta({ description: 'Length of each of the top lists (default 10, at most 1000)' }),
    start: iso8601DateTimeSchema.meta({ description: 'Start of the window (inclusive)' }),
  })
  .check((ctx) => {
    const query = ctx.value
    if (parseMediaKindsParam(query.kinds) === null) {
      ctx.issues.push({
        code: 'custom',
        input: query.kinds,
        message: 'Not a list of media kinds (music, spoken, video, unsorted; comma-separated)',
        path: ['kinds'],
      })
    }
    if (Date.parse(query.end) <= Date.parse(query.start)) {
      ctx.issues.push({ code: 'custom', input: query.end, message: 'end must be after start', path: ['end'] })
    }
  })
  .meta({ id: 'MediaSummaryQuery' })

export type MediaSummaryQuery = z.infer<typeof mediaSummaryQuerySchema>

export const mediaSummaryViews = ['summary', 'top'] as const

/** `limit` admits what the summary does; `top` takes fewer, which its own schema checks. */
export const getMediaSummaryToolSchema = z
  .object({
    ...mediaSummaryQuerySchema.shape,
    artist: mediaSummaryQuerySchema.shape.artist.meta({
      description:
        "Only for summary: only this artist's plays, the name compared case- and accent-insensitively; a name that is blank once folded matches nothing",
    }),
    bucket: mediaSummaryBucketSchema.optional().meta({
      description:
        'Only for summary: size of the buckets; when absent chosen from the local days of the first and last play counted (from the window when there is none): up to 31 days day, up to 183 days week, up to 5 years month, else year',
    }),
    by: topMediaBySchema.optional().meta({
      description: 'Only for top, which needs it: what plays are grouped by',
    }),
    kinds: mediaSummaryQuerySchema.shape.kinds.meta({
      description:
        'Only for summary: comma-separated kinds to count (music, spoken, video, unsorted); all when absent. kind_counts is never narrowed by it',
      example: 'music,unsorted',
    }),
    limit: mediaSummaryQuerySchema.shape.limit.unwrap().optional().meta({
      description:
        'How many entries: the length of each top list of the summary (default 10, at most 1000), or of top (default 10, at most 50)',
    }),
    source: mediaPlaySourceSchema.optional().meta({
      description:
        'Only for top: only plays from this source. lastfm counts every Last.fm scrobble, mpris only the MPRIS logger; both when absent (an MPRIS play wins over its duplicate scrobble)',
    }),
    view: z.enum(mediaSummaryViews).optional().meta({
      description:
        'summary (default): totals, buckets and top lists; top: the most played artists, albums or tracks',
    }),
  })
  .meta({ description: 'Input for summarizing media plays over MCP', id: 'GetMediaSummaryToolInput' })

const playsCountSchema = z.number().int()

export const mediaKindCountsSchema = z
  .object({
    music: playsCountSchema,
    spoken: playsCountSchema,
    unsorted: playsCountSchema.meta({ description: 'Plays with no kind' }),
    video: playsCountSchema,
  })
  .meta({
    description: 'Plays in the window per kind, for the artist filter but not narrowed by kinds',
    id: 'MediaKindCounts',
  })

export type MediaKindCounts = z.infer<typeof mediaKindCountsSchema>

export const mediaSummaryBucketPlaysSchema = z
  .object({
    plays: playsCountSchema,
    start: dateOnlySchema.meta({ description: 'Local date the bucket starts (a Monday for weeks)' }),
  })
  .meta({ id: 'MediaSummaryBucketPlays' })

export type MediaSummaryBucketPlays = z.infer<typeof mediaSummaryBucketPlaysSchema>

const lastPlayedSchema = iso8601DateTimeSchema.meta({ description: 'Start of the latest counted play' })

export const mediaTopArtistSchema = z
  .object({
    artist: z.string(),
    kind: mediaKindSchema
      .nullable()
      .meta({ description: "The artist's kind: the kind of most of their plays" }),
    last_played: lastPlayedSchema,
    plays: playsCountSchema,
    tracks: playsCountSchema.meta({ description: 'Distinct track titles played' }),
  })
  .meta({ id: 'MediaTopArtist' })

export type MediaTopArtist = z.infer<typeof mediaTopArtistSchema>

export const mediaTopAlbumSchema = z
  .object({
    album: z.string(),
    artist: z.string().meta({ description: 'Empty when the plays have no artist' }),
    last_played: lastPlayedSchema,
    plays: playsCountSchema,
    tracks: playsCountSchema.meta({ description: 'Distinct track titles played' }),
  })
  .meta({ id: 'MediaTopAlbum' })

export type MediaTopAlbum = z.infer<typeof mediaTopAlbumSchema>

export const mediaTopTrackSchema = z
  .object({
    artist: z.string().meta({ description: 'Empty when the plays have no artist' }),
    last_played: lastPlayedSchema,
    plays: playsCountSchema,
    title: z.string(),
  })
  .meta({ id: 'MediaTopTrack' })

export type MediaTopTrack = z.infer<typeof mediaTopTrackSchema>

export const mediaSummarySchema = z
  .object({
    albums: playsCountSchema.meta({ description: 'Distinct albums among the counted plays' }),
    artists: playsCountSchema.meta({ description: 'Distinct artists among the counted plays' }),
    bucket: mediaSummaryBucketSchema,
    buckets: z.array(mediaSummaryBucketPlaysSchema).meta({
      description:
        'Plays per bucket, from the first bucket with a play to the last, empty buckets included; empty when there are no plays',
    }),
    days_with_plays: playsCountSchema.meta({
      description: "Distinct local dates (the user's time zone) with a play",
    }),
    first_played: iso8601DateTimeSchema
      .nullable()
      .meta({ description: 'Start of the earliest counted play' }),
    kind_counts: mediaKindCountsSchema,
    last_played: iso8601DateTimeSchema.nullable().meta({ description: 'Start of the latest counted play' }),
    previous_total_plays: playsCountSchema.meta({
      description: 'The same count for the window of equal length just before start',
    }),
    top_albums: z.array(mediaTopAlbumSchema),
    top_artists: z.array(mediaTopArtistSchema),
    top_tracks: z.array(mediaTopTrackSchema),
    total_plays: playsCountSchema.meta({
      description: 'Plays starting in the window, of the kinds and artist asked for',
    }),
    tracks: playsCountSchema.meta({ description: 'Distinct tracks among the counted plays' }),
  })
  .meta({
    description:
      'Media plays starting in a window: totals, plays per kind, plays over time and the most played artists, albums and tracks (most plays first)',
    id: 'MediaSummary',
  })

export type MediaSummary = z.infer<typeof mediaSummarySchema>

export const mediaSummaryResponseSchema = createDataResponseSchema(mediaSummarySchema).meta({
  id: 'MediaSummaryResponse',
})

export type MediaSummaryResponse = z.infer<typeof mediaSummaryResponseSchema>

export const mediaArtistKindSchema = z
  .object({
    artist: z.string().meta({ description: 'The artist as last given' }),
    kind: mediaKindSchema,
    updated_at: iso8601DateTimeSchema,
  })
  .meta({ description: 'The kind set for an artist', id: 'MediaArtistKind' })

export type MediaArtistKind = z.infer<typeof mediaArtistKindSchema>

export const mediaArtistKindsResponseSchema = baseResponseSchema
  .extend({
    data: z
      .array(mediaArtistKindSchema)
      .optional()
      .meta({ description: 'Every kind set, ordered by artist' }),
  })
  .meta({ id: 'MediaArtistKindsResponse' })

export type MediaArtistKindsResponse = z.infer<typeof mediaArtistKindsResponseSchema>

export const setMediaArtistKindBodySchema = z
  .object({
    artist: z
      .string()
      .min(1)
      .max(MEDIA_ARTIST_MAX_LENGTH)
      .refine((artist) => mediaArtistKey(artist) !== '', 'artist must not be blank')
      .meta({ description: 'The artist, compared case- and accent-insensitively' }),
    kind: mediaKindSchema
      .nullable()
      .meta({ description: "The artist's kind; null removes it (back to the default)" }),
  })
  .meta({ id: 'SetMediaArtistKindBody' })

export type SetMediaArtistKindBody = z.infer<typeof setMediaArtistKindBodySchema>

export const mediaArtistKindSettingSchema = z
  .object({
    artist: z.string(),
    kind: mediaKindSchema.nullable().meta({ description: 'null when the setting was removed' }),
  })
  .meta({ id: 'MediaArtistKindSetting' })

export type MediaArtistKindSetting = z.infer<typeof mediaArtistKindSettingSchema>

export const setMediaArtistKindResponseSchema = createDataResponseSchema(mediaArtistKindSettingSchema).meta({
  id: 'SetMediaArtistKindResponse',
})

export type SetMediaArtistKindResponse = z.infer<typeof setMediaArtistKindResponseSchema>
