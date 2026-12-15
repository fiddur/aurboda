import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'
import { isLovedTracksFile, LASTFM_IMPORT_BATCH, parseLastfmScrobblesCsv } from './lastfm.ts'

const USER = 'alice'
const FILE = 'scrobbles-alice-1797343200.csv'
const HEADER = '"uts","utc_time","artist","artist_mbid","album","album_mbid","track","track_mbid"'

const quoted = (cells: string[]) => cells.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(',')

const csv = (...rows: string[][]) => [HEADER, ...rows.map(quoted)].join('\r\n') + '\r\n'

const ROWS = [
  ['1797343200', '15 Dec 2026, 14:00', 'Nils Frahm', 'a-mbid', 'Spaces', 'al-mbid', 'Says', 't-mbid'],
  ['1797343500', '15 Dec 2026, 14:05', 'Ólafur Arnalds', '', '', '', 'Saman "live"', ''],
  ['', '', 'No Time', '', '', '', 'Track', ''],
  ['1797343800', '15 Dec 2026, 14:10', '', '', '', '', 'No Artist', ''],
]

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'lastfm', fake.deps)
  const send = async (path: string, content: string) =>
    unwrap(await importArchiveFile(USER, run.id, { content_base64: base64(content), path }, fake.deps))
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  const item = (key: string) => fake.items(run.id).find((i) => i.key === key)
  return { check, complete, fake, item, run, send }
}

describe('parseLastfmScrobblesCsv', () => {
  test('maps each row by its header names, leaving out empty fields', () => {
    const parsed = parseLastfmScrobblesCsv(csv(...ROWS))
    expect(parsed.left_out).toBe(2)
    expect(parsed.scrobbles).toEqual([
      {
        album: 'Spaces',
        albumMbid: 'al-mbid',
        artist: 'Nils Frahm',
        artistMbid: 'a-mbid',
        mbid: 't-mbid',
        timestamp: new Date('2026-12-15T14:00:00Z'),
        track: 'Says',
      },
      { artist: 'Ólafur Arnalds', timestamp: new Date('2026-12-15T14:05:00Z'), track: 'Saman "live"' },
    ])
  })

  test('reads the columns in any order, a byte order mark, LF line ends and a newline inside quotes', () => {
    const text = '﻿track,artist,uts\n"Two\nLines","A, B",1797343200\n\n'
    expect(parseLastfmScrobblesCsv(text)).toEqual({
      header: ['track', 'artist', 'uts'],
      left_out: 0,
      scrobbles: [{ artist: 'A, B', timestamp: new Date('2026-12-15T14:00:00Z'), track: 'Two\nLines' }],
    })
  })

  test('leaves out a row whose uts is not a whole number of seconds above zero that a date can hold', () => {
    const parsed = parseLastfmScrobblesCsv(
      csv(
        ['0', '', 'A', '', '', '', 'T', ''],
        ['-5', '', 'A', '', '', '', 'T', ''],
        ['12.5', '', 'A', '', '', '', 'T', ''],
        ['soon', '', 'A', '', '', '', 'T', ''],
        ['   ', '', 'A', '', '', '', 'T', ''],
        ['9000000000000', '', 'A', '', '', '', 'T', ''],
      ),
    )
    expect(parsed).toMatchObject({ left_out: 6, scrobbles: [] })
  })

  test('has no scrobbles without the uts, artist and track columns', () => {
    expect(parseLastfmScrobblesCsv('date,artist,title\n2026-12-15,A,T\n')).toEqual({
      header: ['date', 'artist', 'title'],
      left_out: 0,
      scrobbles: null,
    })
  })
})

describe('isLovedTracksFile', () => {
  test('tells the loved tracks export by its name, wherever it is and in any part', () => {
    expect(isLovedTracksFile('lovedtracks-alice-1797343200.csv')).toBe(true)
    expect(isLovedTracksFile('export.zip/LovedTracks-alice-1.csv#00002')).toBe(true)
    expect(isLovedTracksFile(FILE)).toBe(false)
    expect(isLovedTracksFile('lovedtracks/scrobbles-alice-1.csv')).toBe(false)
  })
})

describe('Last.fm import', () => {
  test('asks for every CSV file and completes without an index', async () => {
    const { check, complete } = await start()
    expect(await check([FILE, `${FILE}#00001`, 'notes.txt'])).toEqual({ needed: [FILE, `${FILE}#00001`] })
    expect(await complete()).toMatchObject({ counts: { indexed: 0 }, status: 'completed' })
  })

  test('stores each row as a scrobble, as the pull does, and runs the rules over their span', async () => {
    const { fake, item, send } = await start()

    expect(await send(FILE, csv(...ROWS))).toMatchObject({
      message: '2 scrobbles imported, 0 already in Aurboda; 2 rows without a time, artist or track left out',
      outcome: 'imported',
    })
    expect(item(FILE)).toMatchObject({ outcome: 'imported' })
    expect(fake.activities).toEqual([
      {
        activity_type: 'music_scrobble',
        data: { album: 'Spaces', artist: 'Nils Frahm', track: 'Says' },
        external_id: '1797343200000-Says-Nils Frahm',
        source: 'lastfm',
        start_time: new Date('2026-12-15T14:00:00Z'),
      },
      {
        activity_type: 'music_scrobble',
        data: { artist: 'Ólafur Arnalds', track: 'Saman "live"' },
        external_id: '1797343500000-Saman "live"-Ólafur Arnalds',
        source: 'lastfm',
        start_time: new Date('2026-12-15T14:05:00Z'),
      },
    ])
    expect(fake.rawRecords.map((r) => [r.record_type, r.external_id, r.data])).toEqual([
      [
        'scrobble',
        '1797343200000-Says-Nils Frahm',
        {
          album: 'Spaces',
          albumMbid: 'al-mbid',
          artist: 'Nils Frahm',
          artistMbid: 'a-mbid',
          mbid: 't-mbid',
          track: 'Says',
        },
      ],
      [
        'scrobble',
        '1797343500000-Saman "live"-Ólafur Arnalds',
        {
          album: undefined,
          albumMbid: undefined,
          artist: 'Ólafur Arnalds',
          artistMbid: undefined,
          mbid: undefined,
          track: 'Saman "live"',
        },
      ],
    ])
    expect(fake.mutated).toEqual([
      {
        end: new Date('2026-12-15T14:05:00Z'),
        start: new Date('2026-12-15T14:00:00Z'),
        type: '*',
        user: USER,
      },
    ])
  })

  test('stores nothing a second time: not in the same run, nor in a later one, nor a play already there', async () => {
    const fake = fakeArchiveImport()
    fake.rawRecords.push({
      data: { artist: 'Nils Frahm', received_via: 'listenbrainz', track: 'Says' },
      external_id: '1797343200000-Says-Nils Frahm',
      record_type: 'scrobble',
      recorded_at: new Date('2026-12-15T14:00:00Z'),
      source: 'lastfm',
    })
    const first = await start(fake)

    expect(await first.send(FILE, csv(...ROWS.slice(0, 2)))).toMatchObject({
      message: '1 scrobbles imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.rawRecords[0].data).toMatchObject({ received_via: 'listenbrainz' })
    expect(await first.send(FILE, csv(...ROWS.slice(0, 2)))).toMatchObject({ outcome: 'imported' })
    expect(fake.scrobbleWrites).toHaveLength(1)

    const second = await start(fake)
    fake.mutated.length = 0
    expect(await second.send(FILE, csv(...ROWS.slice(0, 2)))).toMatchObject({
      message: '0 scrobbles imported, 2 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.scrobbleWrites).toHaveLength(1)
    expect(fake.mutated).toEqual([])
  })

  test('stores a row repeated in the file once', async () => {
    const { fake, send } = await start()
    expect(await send(FILE, csv(ROWS[0], ROWS[0]))).toMatchObject({
      message: '1 scrobbles imported, 0 already in Aurboda',
    })
    expect(fake.activities).toHaveLength(1)
  })

  test(`stores at most ${LASTFM_IMPORT_BATCH} scrobbles per call`, async () => {
    const { fake, send } = await start()
    const rows = Array.from({ length: LASTFM_IMPORT_BATCH + 2 }, (_, i) => [
      String(1_700_000_000 + i * 180),
      '',
      'Artist',
      '',
      '',
      '',
      `Track ${i}`,
      '',
    ])
    expect(await send(FILE, csv(...rows))).toMatchObject({
      message: `${LASTFM_IMPORT_BATCH + 2} scrobbles imported, 0 already in Aurboda`,
    })
    expect(fake.scrobbleWrites.map((batch) => batch.length)).toEqual([LASTFM_IMPORT_BATCH, 2])
    expect(fake.mutated).toEqual([
      {
        end: new Date((1_700_000_000 + (LASTFM_IMPORT_BATCH + 1) * 180) * 1000),
        start: new Date(1_700_000_000 * 1000),
        type: '*',
        user: USER,
      },
    ])
  })

  test('takes each part of a file sent in parts as an item of its own', async () => {
    const { fake, item, send } = await start()
    await send(`${FILE}#00001`, csv(ROWS[0]))
    await send(`${FILE}#00002`, csv(ROWS[1]))
    expect(item(`${FILE}#00001`)).toMatchObject({ outcome: 'imported' })
    expect(item(`${FILE}#00002`)).toMatchObject({ outcome: 'imported' })
    expect(fake.activities).toHaveLength(2)
  })

  test('skips the loved tracks export', async () => {
    const { fake, send } = await start()
    expect(await send('lovedtracks-alice-1797343200.csv', csv(ROWS[0]))).toMatchObject({
      message: 'Loved tracks are not plays; export Scrobbles instead',
      outcome: 'skipped',
    })
    expect(fake.activities).toEqual([])
  })

  test('skips a file without the columns it needs, naming those it has', async () => {
    const { send } = await start()
    expect(await send('other.csv', 'date,artist,title\n2026-12-15,A,T\n')).toMatchObject({
      message:
        'Not a Last.fm scrobbles export: it needs the columns uts, artist, track; the header is date,artist,title',
      outcome: 'skipped',
    })
  })

  test('skips a file with no scrobble in it', async () => {
    const { send } = await start()
    expect(await send(FILE, `${HEADER}\r\n`)).toMatchObject({ message: 'No scrobbles', outcome: 'skipped' })
    expect(await send('b.csv', csv(ROWS[2]))).toMatchObject({
      message: 'No scrobbles; 1 rows without a time, artist or track left out',
      outcome: 'skipped',
    })
  })
})
