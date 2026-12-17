import type { MediaArtistKind, MediaArtistKindSetting, MediaKind, MediaPlay } from '@aurboda/api-spec'

import {
  clearMediaArtistKind,
  getMediaArtistKinds,
  getMediaPlayById,
  getMediaPlays,
  setMediaArtistKind,
} from '../db/index.ts'
import {
  effectiveMediaKind,
  type MediaPlaysSelection,
  newestMediaPlays,
  selectMediaPlays,
  withEffectiveKinds,
} from './media-plays.ts'

export interface MediaArtistKindDeps {
  clearMediaArtistKind: typeof clearMediaArtistKind
  getMediaArtistKinds: typeof getMediaArtistKinds
  getMediaPlayById: typeof getMediaPlayById
  getMediaPlays: typeof getMediaPlays
  setMediaArtistKind: typeof setMediaArtistKind
}

export const loadArtistKinds = async (
  user: string,
  deps: Pick<MediaArtistKindDeps, 'getMediaArtistKinds'> = { getMediaArtistKinds },
): Promise<Map<string, MediaKind>> =>
  new Map((await deps.getMediaArtistKinds(user)).map((row) => [row.artist_key, row.kind]))

/** `getMediaPlays` narrowed by `selection`, with each play's kind as the user's artist kinds make it. */
export const getMediaPlaysWithKinds = async (
  user: string,
  window: { start: Date; end: Date },
  selection: MediaPlaysSelection = {},
  deps: Pick<MediaArtistKindDeps, 'getMediaArtistKinds' | 'getMediaPlays'> = {
    getMediaArtistKinds,
    getMediaPlays,
  },
): Promise<MediaPlay[]> => {
  const { artist, limit, order } = selection
  const [plays, kinds] = await Promise.all([
    order === 'desc' && limit !== undefined
      ? newestMediaPlays((span) => deps.getMediaPlays(user, span), window, { artist, limit })
      : deps.getMediaPlays(user, window).then((all) => selectMediaPlays(all, selection)),
    loadArtistKinds(user, deps),
  ])
  return withEffectiveKinds(plays, kinds)
}

export const getMediaPlayWithKind = async (
  user: string,
  id: string,
  deps: Pick<MediaArtistKindDeps, 'getMediaArtistKinds' | 'getMediaPlayById'> = {
    getMediaArtistKinds,
    getMediaPlayById,
  },
): Promise<MediaPlay | null> => {
  const play = await deps.getMediaPlayById(user, id)
  return play ? { ...play, kind: effectiveMediaKind(play, await loadArtistKinds(user, deps)) } : null
}

export const listMediaArtistKinds = async (
  user: string,
  deps: Pick<MediaArtistKindDeps, 'getMediaArtistKinds'> = { getMediaArtistKinds },
): Promise<MediaArtistKind[]> =>
  (await deps.getMediaArtistKinds(user)).map(({ artist, kind, updated_at }) => ({
    artist,
    kind,
    updated_at: updated_at.toISOString(),
  }))

/** Sets the artist's kind; null removes it, back to the derived default. */
export const updateMediaArtistKind = async (
  user: string,
  artist: string,
  kind: MediaKind | null,
  deps: Pick<MediaArtistKindDeps, 'clearMediaArtistKind' | 'setMediaArtistKind'> = {
    clearMediaArtistKind,
    setMediaArtistKind,
  },
): Promise<MediaArtistKindSetting> => {
  if (kind === null) {
    await deps.clearMediaArtistKind(user, artist)
    return { artist: artist.trim(), kind: null }
  }
  const row = await deps.setMediaArtistKind(user, artist, kind)
  return { artist: row.artist, kind: row.kind }
}
