import type { ArchiveImportSourceInfo } from '@aurboda/api-spec'

import { archiveImportSourceInfo } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { listArchiveEntries, type ZipEntryLike, type ZipLike } from './archiveEntries'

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
    }
    const zip = fakeZip({
      'export.zip': fakeZip({ 'index.csv': 'i', 'items/1.json': '{}', 'other.txt': '' }),
      'index.csv': 'top level, not read',
    })

    const found = await listArchiveEntries(zip, info)

    expect(found.index.map((file) => file.path)).toEqual(['export.zip/index.csv'])
    expect(found.items.map((file) => file.path)).toEqual(['export.zip/items/1.json'])
  })
})
