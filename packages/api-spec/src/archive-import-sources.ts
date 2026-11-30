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
    split_json_paths: [],
  },
  {
    archive_name: 'Garmin Connect data export',
    how_to_export: [
      'On garmin.com, sign in, open Account, then Data Management.',
      'Choose Export Your Data, then Request Data Export.',
      'Garmin emails you a link to a ZIP file, usually within a few days. Download it.',
      'Choose the ZIP file here, unopened. It is read in your browser: only the activity list, the activity files, sleep and daily summaries are sent.',
    ],
    id: 'garmin',
    index_paths: ['(?:^|/)DI-Connect-Fitness/[^/]*summarizedActivities[^/]*\\.json$'],
    item_paths: [
      '(?:^|/)DI-Connect-Uploaded-Files/[^/]*\\.zip/.+\\.(?:fit|tcx|gpx)$',
      '(?:^|/)DI-Connect-Wellness/[^/]*sleepData[^/]*\\.json$',
      '(?:^|/)DI-Connect-Aggregator/UDSFile[^/]*\\.json$',
    ],
    name: 'Garmin Connect',
    nested_zip_paths: ['(?:^|/)DI-Connect-Uploaded-Files/[^/]*\\.zip$'],
    split_json_paths: [],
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

const PART_SUFFIX = /#\d+$/

/** The file a part was cut from: `<path>#<k>` → `<path>`; any other path as it is. */
export const archivePartBasePath = (path: string): string => path.replace(PART_SUFFIX, '')

/** The part number of `<path>#<k>`, or null for a whole file. */
export const archivePartNumber = (path: string): number | null => {
  const match = /#(\d+)$/.exec(path)
  return match ? Number(match[1]) : null
}

export const classifyArchivePath = (info: ArchiveImportSourceInfo, path: string): ArchivePathKind | null => {
  const base = archivePartBasePath(path)
  if (matchesAny(info.index_paths, base)) return 'index'
  if (matchesAny(info.item_paths, base)) return 'item'
  return null
}

/** Where an item path comes in the sending order: the index of the first item pattern it matches. */
export const archiveItemRank = (info: ArchiveImportSourceInfo, path: string): number => {
  const base = archivePartBasePath(path)
  const rank = info.item_paths.findIndex((pattern) => new RegExp(pattern, 'i').test(base))
  return rank < 0 ? info.item_paths.length : rank
}

export const isSplitJsonPath = (info: ArchiveImportSourceInfo, path: string): boolean =>
  matchesAny(info.split_json_paths, archivePartBasePath(path))
