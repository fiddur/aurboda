import type { ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSourceInfo } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { fileStream, listArchiveEntries, type ZipEntryLike, type ZipLike } from './archiveEntries'

const bytes = (text: string) => new TextEncoder().encode(text)

const fakeZip = (entries: Record<string, string | ZipLike | null>): ZipLike => ({
  entries: async () =>
    Object.entries(entries).map(
      ([path, content]): ZipEntryLike => ({
        directory: content === null,
        open: async () => {
          if (typeof content === 'object' && content !== null) return content
          throw new Error(`${path} is not a ZIP`)
        },
        path,
        read: async () => bytes(typeof content === 'string' ? content : ''),
        size: typeof content === 'string' ? content.length : 0,
      }),
    ),
})

describe('listArchiveEntries', () => {
  test('picks the index and item files of a Strava archive and skips the rest', async () => {
    const zip = fakeZip({
      'activities/': null,
      'activities.csv': 'Activity ID',
      'activities/1.fit.gz': 'fit',
      'activities/2.bin.gz': 'bin',
      'activities/3.jpg': 'jpg',
      'media/4.jpg': 'jpg',
      'profile.csv': 'x',
    })

    const found = await listArchiveEntries(zip, archiveImportSourceInfo('strava'))

    expect(found.index.map((file) => file.path)).toEqual(['activities.csv'])
    expect(found.items.map((file) => [file.path, file.size])).toEqual([
      ['activities/1.fit.gz', 3],
      ['activities/2.bin.gz', 3],
    ])
    expect(new TextDecoder().decode(await found.index[0].read())).toBe('Activity ID')
  })

  test('opens nested ZIPs the source names, prefixing their paths', async () => {
    const info: ArchiveImportSourceInfo = {
      archive_name: 'Test export',
      how_to_export: [],
      id: 'strava',
      index_paths: ['^export\\.zip/index\\.csv$'],
      item_paths: ['^export\\.zip/items/[^/]+\\.json$'],
      name: 'Test',
      nested_zip_paths: ['^export\\.zip$'],
      split_csv_paths: [],
      split_json_paths: [],
      split_xml_paths: [],
    }
    const zip = fakeZip({
      'export.zip': fakeZip({ 'index.csv': 'i', 'items/1.json': '{}', 'other.txt': '' }),
      'index.csv': 'top level, not read',
    })

    const found = await listArchiveEntries(zip, info)

    expect(found.index.map((file) => file.path)).toEqual(['export.zip/index.csv'])
    expect(found.items.map((file) => file.path)).toEqual(['export.zip/items/1.json'])
  })

  test('picks the activity list, the files in the uploaded-files ZIPs, sleep and daily summaries of a Garmin export', async () => {
    const uploads = 'DI_CONNECT/DI-Connect-Uploaded-Files'
    const zip = fakeZip({
      'DI_CONNECT/DI-Connect-Aggregator/HydrationLogFile_1.json': '[]',
      'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-01-01_2026-04-10.json': '[]',
      'DI_CONNECT/DI-Connect-Fitness/someone_0_summarizedActivities.json': '[]',
      'DI_CONNECT/DI-Connect-Fitness/someone_personalRecord.json': '[]',
      'DI_CONNECT/DI-Connect-Wellness/2026-01-01_2026-04-10_1_sleepData.json': '[]',
      [`${uploads}/UploadedFiles_0-_Part1.zip`]: fakeZip({
        'someone_12345678901.fit': 'fit',
        'someone_12345678902.tcx': 'tcx',
        'readme.txt': '',
      }),
    })

    const found = await listArchiveEntries(zip, archiveImportSourceInfo('garmin'))

    expect(found.index.map((file) => file.path)).toEqual([
      'DI_CONNECT/DI-Connect-Fitness/someone_0_summarizedActivities.json',
    ])
    expect(found.items.map((file) => file.path)).toEqual([
      'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-01-01_2026-04-10.json',
      'DI_CONNECT/DI-Connect-Wellness/2026-01-01_2026-04-10_1_sleepData.json',
      `${uploads}/UploadedFiles_0-_Part1.zip/someone_12345678901.fit`,
      `${uploads}/UploadedFiles_0-_Part1.zip/someone_12345678902.tcx`,
    ])
  })
})

describe('fileStream', () => {
  const text = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text()

  test('streams a file the archive can stream, and reads one it cannot whole', async () => {
    const read = async () => bytes('read whole')
    const streamed = () => new Blob(['streamed']).stream()

    expect(await text(fileStream({ path: 'a', read, size: 10, stream: streamed }))).toBe('streamed')
    expect(await text(fileStream({ path: 'a', read, size: 10 }))).toBe('read whole')
  })

  test('a read that fails errors the stream', async () => {
    const read = async (): Promise<Uint8Array> => {
      throw new Error('cannot read')
    }

    await expect(text(fileStream({ path: 'a', read, size: 1 }))).rejects.toThrow('cannot read')
  })
})
