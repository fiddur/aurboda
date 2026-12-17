import { mediaKindSchema } from '@aurboda/api-spec'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import { clearMediaArtistKind, getMediaArtistKinds, setMediaArtistKind } from './media-artist-kinds.ts'

const CONTAINER_TIMEOUT = 120_000

describe('media artist kinds (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('sets a kind under the trimmed name', async () => {
    const user = getTestUser()
    const row = await setMediaArtistKind(user, '  Björk ', 'music')

    expect(row).toMatchObject({ artist: 'Björk', artist_key: 'bjork', kind: 'music' })
    expect(row.updated_at).toBeInstanceOf(Date)
    expect(await getMediaArtistKinds(user)).toEqual([row])
  })

  test('overwrites the setting of the same folded name, keeping the new spelling', async () => {
    const user = getTestUser()
    await setMediaArtistKind(user, 'Björk', 'music')
    await setMediaArtistKind(user, 'BJORK', 'video')

    const kinds = await getMediaArtistKinds(user)
    expect(kinds.map(({ artist, kind }) => ({ artist, kind }))).toEqual([{ artist: 'BJORK', kind: 'video' }])
  })

  test('clears a setting by any spelling of the name', async () => {
    const user = getTestUser()
    await setMediaArtistKind(user, 'Björk', 'spoken')

    expect(await clearMediaArtistKind(user, ' bjork ')).toBe(true)
    expect(await clearMediaArtistKind(user, 'Björk')).toBe(false)
    expect(await getMediaArtistKinds(user)).toEqual([])
  })

  test('lists the settings ordered by folded artist', async () => {
    const user = getTestUser()
    await setMediaArtistKind(user, 'zappa', 'music')
    await setMediaArtistKind(user, 'Ärligt talat', 'spoken')
    await setMediaArtistKind(user, 'Beatles', 'music')

    expect((await getMediaArtistKinds(user)).map((k) => k.artist)).toEqual([
      'Ärligt talat',
      'Beatles',
      'zappa',
    ])
  })

  test('refuses a blank artist', async () => {
    await expect(setMediaArtistKind(getTestUser(), '   ', 'music')).rejects.toThrow()
  })

  test('stores every kind the api-spec defines', async () => {
    const user = getTestUser()
    for (const kind of mediaKindSchema.options) await setMediaArtistKind(user, `artist ${kind}`, kind)

    expect((await getMediaArtistKinds(user)).map((k) => k.kind).toSorted()).toEqual(
      [...mediaKindSchema.options].toSorted(),
    )
  })

  test('refuses a kind the api-spec does not define', async () => {
    await expect(
      query(
        getTestUser(),
        `INSERT INTO media_artist_kinds (artist_key, artist, kind) VALUES ('bjork', 'Björk', 'podcast')`,
      ),
    ).rejects.toThrow(/media_artist_kinds_kind_check/)
  })
})
