import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { defaultScrobbleStoreDeps, storeScrobbles } from '../scrobbles.ts'
import {
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const FILE = 'scrobbles-alice-1797343800.csv'

const CSV = [
  '"uts","utc_time","artist","artist_mbid","album","album_mbid","track","track_mbid"',
  '"1797343200","15 Dec 2026, 14:00","Nils Frahm","a-mbid","Spaces","al-mbid","Says","t-mbid"',
  '"1797343500","15 Dec 2026, 14:05","Ólafur Arnalds","","","","Saman",""',
  '"1797343800","15 Dec 2026, 14:10","Pushed Artist","","","","Pushed Track",""',
  '',
].join('\r\n')

const activities = async () =>
  (
    await getTestDbClient().query<{ external_id: string; data: Record<string, unknown> }>(
      `SELECT external_id, data FROM activities
       WHERE activity_type = 'music_scrobble' AND source = 'lastfm' AND deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows

const rawRecords = async () =>
  (
    await getTestDbClient().query<{ external_id: string; data: Record<string, unknown> }>(
      `SELECT external_id, data FROM raw_records
       WHERE source = 'lastfm' AND record_type = 'scrobble' ORDER BY recorded_at`,
    )
  ).rows

describe('Last.fm scrobbles import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const startRun = async () => {
    const run = await startArchiveImport(user, 'lastfm', deps)
    const send = async (path: string, content: string) => {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(content).toString('base64'), path },
          deps,
        ),
      )
      return { message: result.message, outcome: result.outcome }
    }
    const complete = async () => unwrap(await completeArchiveImport(user, run.id, deps))
    return { complete, send }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await storeScrobbles(defaultScrobbleStoreDeps, user, [
      {
        artist: 'Pushed Artist',
        client: 'Navidrome',
        received_via: 'listenbrainz',
        timestamp: new Date('2026-12-15T14:10:00Z'),
        track: 'Pushed Track',
      },
    ])
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('stores each row as the pull does, keeps a pushed play as it is, and adds nothing a second time', async () => {
    const first = await startRun()
    expect(await first.send(FILE, CSV)).toEqual({
      message: '2 scrobbles imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(await first.complete()).toMatchObject({ counts: { imported: 1 }, status: 'completed' })

    expect(await activities()).toEqual([
      {
        data: { album: 'Spaces', artist: 'Nils Frahm', track: 'Says' },
        external_id: '1797343200000-Says-Nils Frahm',
      },
      {
        data: { artist: 'Ólafur Arnalds', track: 'Saman' },
        external_id: '1797343500000-Saman-Ólafur Arnalds',
      },
      {
        data: { artist: 'Pushed Artist', track: 'Pushed Track' },
        external_id: '1797343800000-Pushed Track-Pushed Artist',
      },
    ])
    expect(await rawRecords()).toEqual([
      {
        data: {
          album: 'Spaces',
          albumMbid: 'al-mbid',
          artist: 'Nils Frahm',
          artistMbid: 'a-mbid',
          mbid: 't-mbid',
          track: 'Says',
        },
        external_id: '1797343200000-Says-Nils Frahm',
      },
      {
        data: { artist: 'Ólafur Arnalds', track: 'Saman' },
        external_id: '1797343500000-Saman-Ólafur Arnalds',
      },
      {
        data: {
          artist: 'Pushed Artist',
          client: 'Navidrome',
          received_via: 'listenbrainz',
          track: 'Pushed Track',
        },
        external_id: '1797343800000-Pushed Track-Pushed Artist',
      },
    ])

    const second = await startRun()
    expect(await second.send(FILE, CSV)).toEqual({
      message: '0 scrobbles imported, 3 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await activities()).toHaveLength(3)
    expect(await rawRecords()).toHaveLength(3)
  })
})
