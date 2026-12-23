import type { ArchiveImportSource } from '@aurboda/api-spec'

import type { ZipLike } from './archiveEntries'

import { type ArchiveSource, zipArchive } from './archiveSource'
import { zipFromBlob } from './zipReader'

/** A name taken already gets a number in front, keeping its extension: a second `a.fit` is `(2) a.fit`. */
export const uniqueNames = (names: string[]): string[] => {
  const used = new Set<string>()
  return names.map((name) => {
    let candidate = name
    for (let n = 2; used.has(candidate); n++) candidate = `(${n}) ${name}`
    used.add(candidate)
    return candidate
  })
}

/**
 * Files chosen one by one, as the entries of one ZIP: each at its name, a ZIP among them opened where the source's
 * `nested_zip_paths` say, its files at `<ZIP name>/<path>`.
 */
export const looseFilesZip = (files: File[], openZip: (file: Blob) => ZipLike = zipFromBlob): ZipLike => {
  const paths = uniqueNames(files.map((file) => file.name))
  return {
    entries: async () =>
      files.map((file, i) => ({
        directory: false,
        open: async () => openZip(file),
        path: paths[i],
        read: async () => new Uint8Array(await file.arrayBuffer()),
        size: file.size,
      })),
  }
}

/** Files chosen one by one, read as the archive of a source that takes `loose_files`. */
export const looseFilesArchive = (files: File[]): ArchiveSource => {
  const { list, readItems } = zipArchive(looseFilesZip(files))
  return { list, readItems }
}

export interface LooseFileChoice {
  /** The file chooser's `accept`. */
  accept: string
  text: string
}

const LOOSE_FILE_CHOICES: Partial<Record<ArchiveImportSource, LooseFileChoice>> = {
  activity_files: {
    accept: ['.fit', '.gpx', '.tcx', '.gz', '.zip', 'application/zip', 'application/gzip'].join(','),
    text: 'Choose the files (.fit, .gpx, .tcx, gzipped or not) or ZIPs of them, or drop them here.',
  },
  lastfm: {
    accept: ['.csv', '.zip', 'text/csv', 'application/zip'].join(','),
    text: 'Choose the scrobbles CSV, or a ZIP of it, or drop it here.',
  },
  oura: {
    accept: ['.zip', '.json', '.csv', 'application/zip', 'application/json', 'text/csv'].join(','),
    text: 'Choose the export (.zip), or the .json and .csv files in it, or drop them here.',
  },
}

/** What a file chooser offers for a source that takes loose files. */
export const looseFileChoice = (source: ArchiveImportSource): LooseFileChoice =>
  LOOSE_FILE_CHOICES[source] ?? { accept: '', text: 'Choose the files or ZIPs of them, or drop them here.' }
