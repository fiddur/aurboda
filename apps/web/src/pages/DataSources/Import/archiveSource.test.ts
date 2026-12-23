import { type ArchiveImportSourceInfo, archiveImportSourceInfo } from '@aurboda/api-spec'
import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { describe, expect, test } from 'vitest'

import { archiveFormat, type ArchiveSource, openArchive, type ReadOptions, zipArchive } from './archiveSource'
import { gzipBytes } from './runArchiveImport'
import { tarOf } from './testTar'

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const info: ArchiveImportSourceInfo = {
  archive_name: 'Test export',
  how_to_export: [],
  id: 'garmin',
  index_paths: ['^Takeout/archive_browser\\.html$'],
  item_paths: ['^Takeout/Fit/All Data/[^/]+\\.json$', '^Takeout/Fit/Activities/[^/]+\\.tcx$'],
  name: 'Test',
  nested_zip_paths: [],
  split_csv_paths: [],
  split_json_paths: ['^Takeout/Fit/All Data/'],
  split_xml_paths: [],
}

const takeout = () =>
  tarOf({
    './Takeout/archive_browser.html': '<html/>',
    'Takeout/Fit/Activities/1.tcx': '<tcx/>',
    'Takeout/Fit/All Data/steps.json': '{"Data Points":[]}',
    'Takeout/Photos/big.jpg': 'jpg'.repeat(2000),
    'Takeout/Fit/All Data/hr.json': '{"Data Points":[1]}',
    'Takeout/Fit/Activities/2.tcx': '<tcx>2</tcx>',
  })

const readAll = async (archive: ArchiveSource, wanted: string[], options?: ReadOptions) => {
  const read: [string, string][] = []
  await archive.readItems(
    new Set(wanted),
    async (file) => {
      read.push([file.path, decode(await file.read())])
    },
    options,
  )
  return read
}

const zipOf = async (files: Record<string, string | Blob>): Promise<Blob> => {
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  for (const [path, content] of Object.entries(files)) {
    await writer.add(path, typeof content === 'string' ? new TextReader(content) : new BlobReader(content))
  }
  return writer.close()
}

describe('archiveFormat', () => {
  test('tells a ZIP, a gzip and a tar by their first bytes', () => {
    const head = (bytes: number[], at = 0) => {
      const block = new Uint8Array(512)
      block.set(bytes, at)
      return block
    }

    expect(archiveFormat(head([0x50, 0x4b, 0x03, 0x04]))).toBe('zip')
    expect(archiveFormat(head([0x50, 0x4b, 0x05, 0x06]))).toBe('zip')
    expect(archiveFormat(head([0x1f, 0x8b, 0x08]))).toBe('gzip')
    expect(archiveFormat(tarOf({ 'a.txt': 'a' }).subarray(0, 512))).toBe('tar')
    expect(archiveFormat(head([0x7b, 0x22]))).toBeNull()
    expect(archiveFormat(new Uint8Array(0))).toBeNull()
  })
})

describe('openArchive', () => {
  test.each([
    ['.tgz', async (tar: Uint8Array) => gzipBytes(tar)],
    ['.tar', async (tar: Uint8Array) => tar],
  ])('lists a %s in one pass, keeping the index files, and says how much of it is read', async (_, pack) => {
    const bytes = await pack(takeout())
    const progress: [number, number][] = []

    const archive = await openArchive(new File([bytes as Uint8Array<ArrayBuffer>], 'takeout'))
    const listing = await archive.list(info, { onProgress: (read, size) => progress.push([read, size]) })

    expect(listing.index.map((file) => file.path)).toEqual(['Takeout/archive_browser.html'])
    expect(decode(await listing.index[0].read())).toBe('<html/>')
    expect(listing.items).toEqual([
      { path: 'Takeout/Fit/Activities/1.tcx', size: 6 },
      { path: 'Takeout/Fit/All Data/steps.json', size: 18 },
      { path: 'Takeout/Fit/All Data/hr.json', size: 19 },
      { path: 'Takeout/Fit/Activities/2.tcx', size: 12 },
    ])
    expect(progress.at(-1)).toEqual([bytes.length, bytes.length])
  })

  test('reads the wanted items of a .tgz in a second pass, in archive order, one at a time', async () => {
    const archive = await openArchive(new Blob([(await gzipBytes(takeout())) as Uint8Array<ArrayBuffer>]))
    await archive.list(info)
    let active = 0
    let maxActive = 0
    const read: string[] = []

    await archive.readItems(
      new Set(['Takeout/Fit/All Data/hr.json', 'Takeout/Fit/Activities/1.tcx']),
      async (file) => {
        maxActive = Math.max(maxActive, ++active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        read.push(`${file.path}: ${decode(await file.read())}`)
        active--
      },
    )

    expect(read).toEqual([
      'Takeout/Fit/Activities/1.tcx: <tcx/>',
      'Takeout/Fit/All Data/hr.json: {"Data Points":[1]}',
    ])
    expect(maxActive).toBe(1)
  })

  test('aborting stops reading the archive', async () => {
    const archive = await openArchive(new Blob([(await gzipBytes(takeout())) as Uint8Array<ArrayBuffer>]))
    const controller = new AbortController()
    controller.abort()

    await expect(archive.list(info, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(
      readAll(archive, ['Takeout/Fit/All Data/hr.json'], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  test('checks whether a ZIP can be read by its first listed item, and has no such check for a tar', async () => {
    const checked: string[] = []
    const entry = (path: string) => ({
      check: async () => {
        checked.push(path)
        throw new Error('Wrong password')
      },
      directory: false,
      open: async () => ({ entries: async () => [] }),
      path,
      read: async () => new Uint8Array(),
      size: 0,
    })
    const paths = ['readme.txt', 'Takeout/Fit/Activities/1.tcx', 'Takeout/Fit/Activities/2.tcx']
    const zip = zipArchive({ entries: async () => paths.map(entry) })
    await zip.list(info)

    await expect(zip.checkReadable?.()).rejects.toThrow('Wrong password')
    expect(checked).toEqual(['Takeout/Fit/Activities/1.tcx'])
    expect(
      (await openArchive(new Blob([takeout() as Uint8Array<ArrayBuffer>]))).checkReadable,
    ).toBeUndefined()
  })

  test('refuses a file that is neither a ZIP nor a tar', async () => {
    await expect(openArchive(new Blob(['{"Data Points": []}']))).rejects.toThrow(
      'Not a ZIP or a .tgz archive',
    )
  })

  test('reads a ZIP in place, its items in the order of the item pattern each matches first', async () => {
    const uploads = 'DI_CONNECT/DI-Connect-Uploaded-Files'
    const zip = await zipOf({
      'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-01-01_2026-04-10.json': '[1]',
      'DI_CONNECT/DI-Connect-Fitness/someone_0_summarizedActivities.json': '[]',
      'DI_CONNECT/DI-Connect-Wellness/2026-01-01_2026-04-10_1_sleepData.json': '[2]',
      [`${uploads}/UploadedFiles_0-_Part1.zip`]: await zipOf({
        'someone_1.fit': 'fit',
        'someone_2.tcx': 'tcx',
      }),
    })
    const archive = await openArchive(zip)

    const listing = await archive.list(archiveImportSourceInfo('garmin'))
    const read = await readAll(
      archive,
      listing.items.map((item) => item.path),
    )

    expect(listing.index.map((file) => file.path)).toEqual([
      'DI_CONNECT/DI-Connect-Fitness/someone_0_summarizedActivities.json',
    ])
    expect(listing.items.map((item) => item.path)).toEqual([
      'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-01-01_2026-04-10.json',
      'DI_CONNECT/DI-Connect-Wellness/2026-01-01_2026-04-10_1_sleepData.json',
      `${uploads}/UploadedFiles_0-_Part1.zip/someone_1.fit`,
      `${uploads}/UploadedFiles_0-_Part1.zip/someone_2.tcx`,
    ])
    expect(read).toEqual([
      [`${uploads}/UploadedFiles_0-_Part1.zip/someone_1.fit`, 'fit'],
      [`${uploads}/UploadedFiles_0-_Part1.zip/someone_2.tcx`, 'tcx'],
      ['DI_CONNECT/DI-Connect-Wellness/2026-01-01_2026-04-10_1_sleepData.json', '[2]'],
      ['DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-01-01_2026-04-10.json', '[1]'],
    ])
  })
})
