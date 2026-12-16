import { setMediaArtistKindBodySchema } from '@aurboda/api-spec'

import { listMediaArtistKinds, updateMediaArtistKind } from '../services/media-artist-kinds.ts'
import { jsonResponse, type McpServer } from './helpers.ts'

export const registerMediaArtistKindTools = (
  server: McpServer,
  user: string,
  service = { list: listMediaArtistKinds, set: updateMediaArtistKind },
) => {
  server.tool(
    'list_media_artist_kinds',
    'List the kinds (music, spoken, video) the user set for media artists, ordered by artist. A play of an artist without one is music when it is a Last.fm scrobble or an MPRIS play with an artist and an album, else unsorted.',
    {},
    async () => jsonResponse({ data: await service.list(user), success: true }),
  )

  server.tool(
    'set_media_artist_kind',
    'Set the kind of every play of an artist: music, spoken (podcasts, audiobooks, talks) or video. The artist is matched case- and accent-insensitively; kind null removes the setting, back to the default. Change it only when the user asks.',
    { ...setMediaArtistKindBodySchema.shape },
    async ({ artist, kind }) => jsonResponse({ data: await service.set(user, artist, kind), success: true }),
  )
}
