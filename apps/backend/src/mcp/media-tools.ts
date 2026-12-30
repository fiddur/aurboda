import {
  getMediaSummaryToolSchema,
  mediaPlaysQuerySchema,
  mediaSummaryQuerySchema,
  queryMediaPlaysToolSchema,
  topMediaQuerySchema,
  tzSchema,
} from '@aurboda/api-spec'

import { getMediaPlaysWithKinds, getMediaPlayWithKind } from '../services/media-artist-kinds.ts'
import { getMediaSummary, getTopMedia, mediaSummaryOptionsFromQuery } from '../services/queries/index.ts'
import {
  errorResponse,
  type McpServer,
  parameterError,
  schemaMessage,
  tzJsonResponse,
  untakenParameters,
} from './helpers.ts'

export const registerMediaTools = (server: McpServer, user: string) => {
  server.tool(
    'query_media_plays',
    `Query media plays (videos, music, podcasts and other spoken media) for a time range, or get one by \`id\`: plays pushed by an MPRIS logger plus Last.fm scrobbles that are not duplicates of one.
Each play has url, title, artist, album, player, device, started_at/ended_at, played_secs, track_secs (null when unknown), played_ratio and kind: the artist's kind when one is set with set_media_artist_kind, otherwise music for Last.fm plays and MPRIS plays with an artist and an album, else null (classify such plays with a deduction rule's media condition, e.g. by url_host).`,
    { ...queryMediaPlaysToolSchema.shape, tz: tzSchema },
    async ({ id, tz, ...given }) => {
      if (id !== undefined) {
        const untaken = untakenParameters('id', given, [])
        if (untaken) return errorResponse(untaken)
        const play = await getMediaPlayWithKind(user, id)
        if (!play) return errorResponse('Media play not found')
        return tzJsonResponse({ data: play, success: true }, tz)
      }
      const problem = parameterError('A list of plays', given, {
        needs: ['start', 'end'],
        takes: ['artist', 'limit', 'order'],
      })
      if (problem) return errorResponse(problem)
      const { artist, end, limit, order, start } = mediaPlaysQuerySchema.parse(given)
      const plays = await getMediaPlaysWithKinds(
        user,
        { end: new Date(end), start: new Date(start) },
        { artist, limit, order },
      )
      return tzJsonResponse({ data: plays, success: true }, tz)
    },
  )

  const topMedia = async (given: Record<string, unknown>, tz: string) => {
    const query = topMediaQuerySchema.safeParse(given)
    if (!query.success) return errorResponse(schemaMessage(query.error))
    const { by, end, limit, source, start } = query.data
    const top = await getTopMedia(user, { end: new Date(end), start: new Date(start) }, by, limit, source)
    return tzJsonResponse({ data: top, success: true }, tz)
  }

  const mediaSummary = async (given: Record<string, unknown>, tz: string) => {
    const query = mediaSummaryQuerySchema.safeParse(given)
    if (!query.success) return errorResponse(schemaMessage(query.error))
    const summary = await getMediaSummary(user, mediaSummaryOptionsFromQuery(query.data))
    return tzJsonResponse({ data: summary, success: true }, tz)
  }

  server.tool(
    'get_media_summary',
    `Summary of the media plays starting in a time range, or only the most played artists, albums or tracks.
- summary (default): total_plays and previous_total_plays (the window of equal length before start), kind_counts (music, spoken, video, unsorted; not narrowed by kinds), days_with_plays (local dates), distinct artists/albums/tracks, first_played/last_played, plays per bucket (day, week, month or year, chosen from the days of the first and last play counted unless given; each bucket from the first play to the last, empty ones included) and the limit most played artists (with their kind), albums and tracks. kinds (comma-separated music, spoken, video, unsorted) narrows what is counted; artist narrows everything to one artist (case- and accent-insensitive; a name blank once folded matches nothing).
- top: music and other media plays grouped by artist, album ("artist — album") or track ("artist — title"): the total plays, the number of distinct artists/albums/tracks and the most played with their play counts. Plays without the grouping key (no album, say) count towards the total only. Pass source lastfm to count only Last.fm scrobbles (or mpris for only the MPRIS logger).`,
    { ...getMediaSummaryToolSchema.shape, tz: tzSchema },
    async ({ end, start, tz, view = 'summary', ...given }) => {
      const problem = parameterError(
        `view "${view}"`,
        given,
        view === 'top'
          ? { needs: ['by'], takes: ['limit', 'source'] }
          : { takes: ['artist', 'bucket', 'kinds', 'limit'] },
      )
      if (problem) return errorResponse(problem)
      const query = { ...given, end, start }
      return view === 'top' ? topMedia(query, tz) : mediaSummary(query, tz)
    },
  )
}
