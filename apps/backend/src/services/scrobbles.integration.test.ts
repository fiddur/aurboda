import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { defaultScrobbleStoreDeps, SCROBBLE_EXTERNAL_ID_MAX, storeScrobbles } from './scrobbles.ts'

const CONTAINER_TIMEOUT = 120_000

describe('storeScrobbles', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a play both pushed and pulled is one raw record and one activity', async () => {
    const user = getTestUser()
    const timestamp = new Date('2026-12-10T20:15:00Z')
    const play = { album: 'Album', artist: 'Artist', timestamp, track: 'Track' }

    await storeScrobbles(defaultScrobbleStoreDeps, user, [
      { ...play, client: 'Web Scrobbler', received_via: 'listenbrainz' },
    ])
    await storeScrobbles(defaultScrobbleStoreDeps, user, [play])

    const raw = await query<{ external_id: string }>(
      user,
      `SELECT external_id FROM raw_records WHERE source = 'lastfm' AND record_type = 'scrobble'`,
    )
    const activities = await query<{ external_id: string; data: Record<string, unknown> }>(
      user,
      `SELECT external_id, data FROM activities WHERE activity_type = 'music_scrobble' AND deleted_at IS NULL`,
    )

    expect(raw.rows).toEqual([{ external_id: `${timestamp.getTime()}-Track-Artist` }])
    expect(activities.rows).toEqual([
      {
        data: { album: 'Album', artist: 'Artist', track: 'Track' },
        external_id: `${timestamp.getTime()}-Track-Artist`,
      },
    ])
  })

  test('a later copy of a play merges into the stored raw record and never empties a field (#2401, #2395)', async () => {
    const user = getTestUser()
    const timestamp = new Date('2026-12-10T20:15:00Z')
    const play = { artist: 'Portishead', timestamp, track: 'Roads' }

    await storeScrobbles(defaultScrobbleStoreDeps, user, [
      { ...play, album: 'Dummy', client: 'Web Scrobbler', mbid: 'b1a9c0e9', received_via: 'listenbrainz' },
    ])
    await storeScrobbles(defaultScrobbleStoreDeps, user, [{ ...play, received_via: 'audioscrobbler' }])
    await storeScrobbles(defaultScrobbleStoreDeps, user, [{ ...play, album: '' }])

    const raw = await query<{ data: Record<string, unknown> }>(user, `SELECT data FROM raw_records`)
    expect(raw.rows).toEqual([
      {
        data: {
          album: 'Dummy',
          artist: 'Portishead',
          client: 'Web Scrobbler',
          mbid: 'b1a9c0e9',
          received_via: 'audioscrobbler',
          track: 'Roads',
        },
      },
    ])
  })

  test('copies of one play in a batch merge too', async () => {
    const user = getTestUser()
    const play = { artist: 'Artist', timestamp: new Date('2026-12-10T20:15:00Z'), track: 'Track' }

    await storeScrobbles(defaultScrobbleStoreDeps, user, [
      { ...play, album: 'Album' },
      { ...play, client: 'Navidrome', received_via: 'listenbrainz' },
    ])

    const raw = await query<{ data: Record<string, unknown> }>(user, `SELECT data FROM raw_records`)
    expect(raw.rows[0]?.data).toEqual({
      album: 'Album',
      artist: 'Artist',
      client: 'Navidrome',
      received_via: 'listenbrainz',
      track: 'Track',
    })
  })

  test('keeps how a pushed play arrived', async () => {
    const user = getTestUser()
    await storeScrobbles(defaultScrobbleStoreDeps, user, [
      {
        artist: 'Artist',
        client: 'Navidrome',
        received_via: 'listenbrainz',
        timestamp: new Date('2026-12-10T20:15:00Z'),
        track: 'Track',
      },
    ])

    const raw = await query<{ data: Record<string, unknown> }>(user, `SELECT data FROM raw_records`)
    expect(raw.rows[0]?.data).toMatchObject({ client: 'Navidrome', received_via: 'listenbrainz' })
  })

  test('a play whose track is too long for the id column stores, once however often it is stored', async () => {
    const user = getTestUser()
    const play = { artist: 'Artist', timestamp: new Date('2026-12-10T20:15:00Z'), track: 't'.repeat(300) }

    await storeScrobbles(defaultScrobbleStoreDeps, user, [play])
    await storeScrobbles(defaultScrobbleStoreDeps, user, [play])

    const raw = await query<{ external_id: string }>(
      user,
      `SELECT external_id FROM raw_records WHERE source = 'lastfm' AND record_type = 'scrobble'`,
    )
    const activities = await query<{ external_id: string; data: Record<string, unknown> }>(
      user,
      `SELECT external_id, data FROM activities WHERE activity_type = 'music_scrobble' AND deleted_at IS NULL`,
    )
    expect(raw.rows).toHaveLength(1)
    expect(raw.rows[0].external_id).toHaveLength(SCROBBLE_EXTERNAL_ID_MAX)
    expect(activities.rows).toEqual([
      { data: { artist: 'Artist', track: 't'.repeat(300) }, external_id: raw.rows[0].external_id },
    ])
  })
})
