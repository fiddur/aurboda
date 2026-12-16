import { describe, expect, test } from 'vitest'

import type { Activity, RawRecord } from '../db/types.ts'

import {
  type Scrobble,
  SCROBBLE_EXTERNAL_ID_MAX,
  scrobbleExternalId,
  type ScrobbleStoreDeps,
  storeScrobbles,
} from './scrobbles.ts'

const recordingDeps = () => {
  const calls: string[] = []
  const activities: Activity[] = []
  const records: RawRecord[] = []
  const deps: ScrobbleStoreDeps = {
    insertActivities: async (user, batch) => {
      calls.push(`activities:${user}`)
      activities.push(...batch)
    },
    insertRawRecords: async (user, batch) => {
      calls.push(`raw:${user}`)
      records.push(...batch)
    },
  }
  return { activities, calls, deps, records }
}

const at = new Date('2026-12-10T20:15:00Z')

describe('scrobbleExternalId', () => {
  test('is the timestamp in milliseconds, the track and the artist', () => {
    expect(scrobbleExternalId({ artist: 'Artist', timestamp: at, track: 'Track' })).toBe(
      `${at.getTime()}-Track-Artist`,
    )
  })

  test('an id of exactly the column length is unchanged', () => {
    const prefix = `${at.getTime()}--Artist`
    const track = 'x'.repeat(SCROBBLE_EXTERNAL_ID_MAX - prefix.length)
    const id = scrobbleExternalId({ artist: 'Artist', timestamp: at, track })
    expect(id).toBe(`${at.getTime()}-${track}-Artist`)
    expect(id).toHaveLength(SCROBBLE_EXTERNAL_ID_MAX)
  })

  test('a longer id is cut to the column length, stable, and different for titles sharing their first 200 characters', () => {
    const start = 'y'.repeat(250)
    const long = { artist: 'Artist', timestamp: at, track: `${start} (part one)` }
    const other = { artist: 'Artist', timestamp: at, track: `${start} (part two)` }

    const id = scrobbleExternalId(long)
    expect(id).toHaveLength(SCROBBLE_EXTERNAL_ID_MAX)
    expect(id.startsWith(`${at.getTime()}-${'y'.repeat(100)}`)).toBe(true)
    expect(id).toMatch(/-[0-9a-f]{64}$/)
    expect(scrobbleExternalId({ ...long })).toBe(id)
    expect(scrobbleExternalId(other)).not.toBe(id)
    expect(scrobbleExternalId({ ...long, track: `${long.track}z` })).toHaveLength(SCROBBLE_EXTERNAL_ID_MAX)
  })
})

describe('storeScrobbles', () => {
  test('stores nothing for no scrobbles', async () => {
    const { calls, deps } = recordingDeps()
    expect(await storeScrobbles(deps, 'alice', [])).toEqual({ stored: 0 })
    expect(calls).toEqual([])
  })

  test('writes the activities before the raw records', async () => {
    const { calls, deps } = recordingDeps()
    await storeScrobbles(deps, 'alice', [{ artist: 'A', timestamp: at, track: 'T' }])
    expect(calls).toEqual(['activities:alice', 'raw:alice'])
  })

  test('stores a pulled scrobble as the Last.fm sync always has', async () => {
    const { activities, deps, records } = recordingDeps()
    const scrobble: Scrobble = {
      album: 'Album',
      albumMbid: 'release-1',
      artist: 'Artist',
      artistMbid: 'artist-1',
      mbid: 'recording-1',
      timestamp: at,
      track: 'Track',
    }

    expect(await storeScrobbles(deps, 'alice', [scrobble])).toEqual({ stored: 1 })

    expect(activities).toEqual([
      {
        activity_type: 'music_scrobble',
        data: { album: 'Album', artist: 'Artist', track: 'Track' },
        external_id: `${at.getTime()}-Track-Artist`,
        source: 'lastfm',
        start_time: at,
      },
    ])
    expect(records).toEqual([
      {
        data: {
          album: 'Album',
          albumMbid: 'release-1',
          artist: 'Artist',
          artistMbid: 'artist-1',
          mbid: 'recording-1',
          track: 'Track',
        },
        external_id: `${at.getTime()}-Track-Artist`,
        record_type: 'scrobble',
        recorded_at: at,
        source: 'lastfm',
      },
    ])
  })

  test('keeps how a pushed scrobble arrived and which app sent it', async () => {
    const { activities, deps, records } = recordingDeps()
    await storeScrobbles(deps, 'alice', [
      {
        artist: 'Artist',
        client: 'Web Scrobbler',
        received_via: 'listenbrainz',
        timestamp: at,
        track: 'Track',
      },
    ])

    expect(activities[0]?.data).toEqual({ artist: 'Artist', track: 'Track' })
    expect(records[0]?.data).toMatchObject({
      artist: 'Artist',
      client: 'Web Scrobbler',
      received_via: 'listenbrainz',
      track: 'Track',
    })
  })
})
