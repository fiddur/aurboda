import {
  type MediaArtistKindsResponse,
  type MediaPlay,
  type MediaPlayQuery,
  mediaPlayQuerySchema,
  type MediaPlayResponse,
  type MediaPlaysQuery,
  mediaPlaysQuerySchema,
  type MediaPlaysResponse,
  type MediaSummaryQuery,
  mediaSummaryQuerySchema,
  type MediaSummaryResponse,
  type SetMediaArtistKindBody,
  setMediaArtistKindBodySchema,
  type SetMediaArtistKindResponse,
  type TopMediaQuery,
  topMediaQuerySchema,
  type TopMediaResponse,
} from '@aurboda/api-spec'

import type { MediaPlaysSelection } from '../services/media-plays.ts'

import {
  getMediaPlaysWithKinds,
  getMediaPlayWithKind,
  listMediaArtistKinds,
  updateMediaArtistKind,
} from '../services/media-artist-kinds.ts'
import { getMediaSummary, getTopMedia, mediaSummaryOptionsFromQuery } from '../services/queries/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export interface MediaRouterDeps {
  getSummary: typeof getMediaSummary
  listArtistKinds: typeof listMediaArtistKinds
  setArtistKind: typeof updateMediaArtistKind
}

export const createMediaRouter = (
  authMiddleware: AnyMiddleware,
  getPlays: (
    user: string,
    window: { start: Date; end: Date },
    selection: MediaPlaysSelection,
  ) => Promise<MediaPlay[]> = getMediaPlaysWithKinds,
  getPlay: (user: string, id: string) => Promise<MediaPlay | null> = getMediaPlayWithKind,
  getTop: typeof getTopMedia = getTopMedia,
  deps: MediaRouterDeps = {
    getSummary: getMediaSummary,
    listArtistKinds: listMediaArtistKinds,
    setArtistKind: updateMediaArtistKind,
  },
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, MediaSummaryResponse, unknown, MediaSummaryQuery>(
    '/summary',
    authMiddleware,
    validateQuery(mediaSummaryQuerySchema),
    async (req, res) => {
      const summary = await deps.getSummary(req.user!, mediaSummaryOptionsFromQuery(req.query))
      res.json({ data: summary, success: true })
    },
  )

  router.get<Record<string, never>, MediaArtistKindsResponse>(
    '/artist-kinds',
    authMiddleware,
    async (req, res) => {
      res.json({ data: await deps.listArtistKinds(req.user!), success: true })
    },
  )

  router.put<Record<string, never>, SetMediaArtistKindResponse, SetMediaArtistKindBody>(
    '/artist-kinds',
    authMiddleware,
    validateBody(setMediaArtistKindBodySchema),
    async (req, res) => {
      const setting = await deps.setArtistKind(req.user!, req.body.artist, req.body.kind)
      res.json({ data: setting, success: true })
    },
  )

  router.get<Record<string, never>, TopMediaResponse, unknown, TopMediaQuery>(
    '/plays/top',
    authMiddleware,
    validateQuery(topMediaQuerySchema),
    async (req, res) => {
      const { by, end, limit, source, start } = req.query
      const top = await getTop(req.user!, { end: new Date(end), start: new Date(start) }, by, limit, source)
      res.json({ data: top, success: true })
    },
  )

  router.get<Record<string, never>, MediaPlaysResponse, unknown, MediaPlaysQuery>(
    '/plays',
    authMiddleware,
    validateQuery(mediaPlaysQuerySchema),
    async (req, res) => {
      const { artist, end, limit, order, start } = req.query
      const plays = await getPlays(
        req.user!,
        { end: new Date(end), start: new Date(start) },
        { artist, limit, order },
      )
      res.json({ data: plays, success: true })
    },
  )

  router.get<Record<string, never>, MediaPlayResponse, unknown, MediaPlayQuery>(
    '/play',
    authMiddleware,
    validateQuery(mediaPlayQuerySchema),
    async (req, res) => {
      const play = await getPlay(req.user!, req.query.id)
      if (!play) {
        res.status(404).json({ error: 'Media play not found', success: false })
        return
      }
      res.json({ data: play, success: true })
    },
  )

  return router
}
