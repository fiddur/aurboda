import type { MediaPlay } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { MediaArtistKindRow } from '../db/media-artist-kinds.ts'

import { getMediaPlaysWithKinds } from './media-artist-kinds.ts'
import { playsInWindow, scrobbleRecordToPlay } from './media-plays.ts'

const scrobble = (id: string, at: string, artist: string): MediaPlay =>
  scrobbleRecordToPlay(id, new Date(at), { album: '', artist, track: id })

const plays = [
  scrobble('old', '2020-05-01T10:00:00.000Z', 'Radiolab'),
  scrobble('other', '2026-12-10T10:00:00.000Z', 'Bach'),
  scrobble('recent', '2026-12-15T10:00:00.000Z', 'Radiolab'),
]

const window = { end: new Date('2026-12-18T00:00:00.000Z'), start: new Date('1970-01-01T00:00:00.000Z') }

const deps = () => {
  const reads: { start: string; end: string }[] = []
  return {
    getMediaArtistKinds: async (): Promise<MediaArtistKindRow[]> => [
      { artist: 'Radiolab', artist_key: 'radiolab', kind: 'spoken', updated_at: new Date() },
    ],
    getMediaPlays: async (_user: string, span: { start: Date; end: Date }) => {
      reads.push({ end: span.end.toISOString(), start: span.start.toISOString() })
      return playsInWindow([], plays, span)
    },
    reads,
  }
}

describe('getMediaPlaysWithKinds', () => {
  test('the newest plays of an artist read back from the end only as far as needed', async () => {
    const d = deps()
    const newest = await getMediaPlaysWithKinds(
      'u',
      window,
      { artist: 'radiolab', limit: 1, order: 'desc' },
      d,
    )

    expect(newest.map(({ id, kind }) => ({ id, kind }))).toEqual([{ id: 'recent', kind: 'spoken' }])
    expect(d.reads).toHaveLength(1)
  })

  test('without a newest-first limit the whole window is read once', async () => {
    const d = deps()
    const all = await getMediaPlaysWithKinds('u', window, { artist: 'Radiolab' }, d)

    expect(all.map((play) => play.id)).toEqual(['old', 'recent'])
    expect(d.reads).toEqual([{ end: window.end.toISOString(), start: window.start.toISOString() }])
  })
})
