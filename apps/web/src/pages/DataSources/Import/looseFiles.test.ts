import { archiveImportSourceInfo } from '@aurboda/api-spec'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, test } from 'vitest'

import { looseFileChoice, looseFilesArchive, uniqueNames } from './looseFiles'

const info = archiveImportSourceInfo('activity_files')
const oura = archiveImportSourceInfo('oura')

const zipOf = async (files: Record<string, string>): Promise<Blob> => {
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  for (const [path, content] of Object.entries(files)) await writer.add(path, new TextReader(content))
  return writer.close()
}

const file = (name: string, content: string | Blob) => new File([content], name)

describe('uniqueNames', () => {
  test('numbers a name taken already, keeping its extension', () => {
    expect(uniqueNames(['a.fit', 'b.gpx', 'a.fit', '(2) a.fit', 'a.fit'])).toEqual([
      'a.fit',
      'b.gpx',
      '(2) a.fit',
      '(2) (2) a.fit',
      '(3) a.fit',
    ])
  })
})

describe('looseFilesArchive', () => {
  test('lists loose activity files and those in ZIPs, and reads the wanted ones', async () => {
    const rides = await zipOf({
      '2024/ride.gpx.gz': 'gpx',
      '__MACOSX/2024/._ride.gpx.gz': 'mac',
      'readme.txt': 'text',
    })
    const archive = looseFilesArchive([
      file('run.fit', 'fit'),
      file('rides.zip', rides),
      file('notes.txt', 'notes'),
      file('run.fit', 'other fit'),
    ])

    const listing = await archive.list(info)

    expect(archive.checkReadable).toBeUndefined()
    expect(listing.index).toEqual([])
    expect(listing.items.map((item) => item.path)).toEqual([
      'run.fit',
      'rides.zip/2024/ride.gpx.gz',
      '(2) run.fit',
    ])

    const read: [string, string][] = []
    await archive.readItems(new Set(['(2) run.fit', 'rides.zip/2024/ride.gpx.gz']), async (item) => {
      read.push([item.path, new TextDecoder().decode(await item.read())])
    })
    expect(read).toEqual([
      ['rides.zip/2024/ride.gpx.gz', 'gpx'],
      ['(2) run.fit', 'other fit'],
    ])
  })
})

describe('the Oura export', () => {
  test('is read as a ZIP or as its JSON and CSV files', async () => {
    const zip = await zipOf({
      'oura/dailysleep.csv': 'id;day;score',
      'oura/sleepmodel.json': '{"data": []}',
      'oura/readme.txt': 'text',
    })
    const archive = looseFilesArchive([
      file('oura-export.zip', zip),
      file('dailyreadiness.csv', 'id;day;score'),
      file('notes.txt', 'notes'),
    ])

    const listing = await archive.list(oura)

    expect(listing.index).toEqual([])
    expect(listing.items.map((item) => item.path)).toEqual([
      'oura-export.zip/oura/dailysleep.csv',
      'oura-export.zip/oura/sleepmodel.json',
      'dailyreadiness.csv',
    ])
  })

  test('is offered by the file chooser, as are activity files', () => {
    expect(looseFileChoice('oura').accept.split(',')).toEqual(
      expect.arrayContaining(['.zip', '.json', '.csv']),
    )
    expect(looseFileChoice('oura').text).toContain('.json and .csv')
    expect(looseFileChoice('activity_files').accept.split(',')).toEqual(
      expect.arrayContaining(['.fit', '.gpx', '.tcx', '.gz', '.zip']),
    )
  })
})
