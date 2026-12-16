import { type MediaKind, mediaArtistKey, mediaKindSchema } from '@aurboda/api-spec'

import { query } from './connection.ts'

export interface MediaArtistKindRow {
  artist: string
  artist_key: string
  kind: MediaKind
  updated_at: Date
}

const isMediaKind = (value: unknown): value is MediaKind =>
  (mediaKindSchema.options as readonly unknown[]).includes(value)

const toRow = (r: Record<string, unknown>): MediaArtistKindRow | null =>
  isMediaKind(r.kind)
    ? {
        artist: r.artist as string,
        artist_key: r.artist_key as string,
        kind: r.kind,
        updated_at: r.updated_at as Date,
      }
    : null

/** Every kind the user set, ordered by artist (folded). */
export const getMediaArtistKinds = async (user: string): Promise<MediaArtistKindRow[]> => {
  const result = await query(
    user,
    `SELECT artist_key, artist, kind, updated_at FROM media_artist_kinds ORDER BY artist_key, artist`,
  )
  return result.rows.flatMap((r) => toRow(r) ?? [])
}

/** Sets the kind of an artist, under its folded trimmed name; the name is kept as given (trimmed). */
export const setMediaArtistKind = async (
  user: string,
  artist: string,
  kind: MediaKind,
): Promise<MediaArtistKindRow> => {
  const name = artist.trim()
  const key = mediaArtistKey(name)
  if (key === '') throw new Error('An artist with a blank name cannot have a kind')
  const result = await query(
    user,
    `INSERT INTO media_artist_kinds (artist_key, artist, kind, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (artist_key) DO UPDATE SET artist = EXCLUDED.artist, kind = EXCLUDED.kind, updated_at = NOW()
     RETURNING artist_key, artist, kind, updated_at`,
    [key, name, kind],
  )
  return toRow(result.rows[0]) as MediaArtistKindRow
}

/** Removes the kind of an artist; whether there was one. */
export const clearMediaArtistKind = async (user: string, artist: string): Promise<boolean> => {
  const result = await query(user, `DELETE FROM media_artist_kinds WHERE artist_key = $1`, [
    mediaArtistKey(artist),
  ])
  return (result.rowCount ?? 0) > 0
}
