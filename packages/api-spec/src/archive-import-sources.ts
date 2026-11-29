// Which files of a data export each import source reads. The web page uses it to pick the files to send,
// the backend to classify what it receives, and `GET /archive-imports/sources` serves it to other clients.

import type { ArchiveImportSource, ArchiveImportSourceInfo } from './schemas/archive-imports.ts'

export const archiveImportSources: ArchiveImportSourceInfo[] = [
  {
    archive_name: 'Strava account archive',
    how_to_export: [
      'On strava.com, open Settings, then My Account.',
      'Under "Download or Delete Your Account", choose Get Started, then Request Your Archive.',
      'Strava emails you a link to a ZIP file, usually within a few hours. Download it.',
      'Choose the ZIP file here. It is read in your browser: only the activity list and the activity files are sent.',
    ],
    id: 'strava',
    index_paths: ['^(?:[^/]+/)?activities\\.csv$'],
    item_paths: ['^(?:[^/]+/)?activities/[^/]+\\.(?:fit|gpx|tcx|bin)(?:\\.gz)?$'],
    name: 'Strava',
    nested_zip_paths: [],
  },
]

export const archiveImportSourceInfo = (id: ArchiveImportSource): ArchiveImportSourceInfo => {
  const info = archiveImportSources.find((source) => source.id === id)
  if (!info) throw new Error(`Unknown archive import source: ${id}`)
  return info
}

const matchesAny = (patterns: string[], path: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, 'i').test(path))

export type ArchivePathKind = 'index' | 'item'

export const classifyArchivePath = (info: ArchiveImportSourceInfo, path: string): ArchivePathKind | null => {
  if (matchesAny(info.index_paths, path)) return 'index'
  if (matchesAny(info.item_paths, path)) return 'item'
  return null
}
