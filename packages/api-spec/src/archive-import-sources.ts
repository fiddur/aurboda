// Which files of a data export each import source reads. The web page uses it to pick the files to send,
// the backend to classify what it receives, and `GET /archive-imports/sources` serves it to other clients.

import type { ArchiveImportSource, ArchiveImportSourceInfo } from './schemas/archive-imports.ts'

const GOOGLE_HEALTH_ACTIVITY = '(?:^|/)Google Health/Physical Activity_GoogleData'
const GOOGLE_FIT_DATA = '(?:^|/)Fit/All Data'
/** Leaves out what macOS adds to a ZIP: `__MACOSX/` and `._<name>` files, which hold no activity. */
const NOT_MAC_METADATA = '^(?!(?:.*/)?__MACOSX/)(?!(?:.*/)?\\._)'
/** `export.xml`, named in the phone's language, at the root or in one folder; not the clinical `export_cda.xml`. */
const APPLE_HEALTH_XML = '^(?:[^/]+/)?(?![^/]*_cda\\.xml$)[^/]+\\.xml$'
const LASTFM_CSV = `${NOT_MAC_METADATA}.*\\.csv$`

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
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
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
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
  },
  {
    archive_name: 'Google Takeout export',
    how_to_export: [
      'Open takeout.google.com and sign in.',
      'Choose "Deselect all", then select Fit and Google Health.',
      'Choose "Next step". As file type pick .tgz (recommended: one file, up to 50 GB); .zip works too.',
      'Choose "Create export". Google emails you when it is ready, often within hours. Download it.',
      'Choose the file here. It is read in your browser: only the health files are sent.',
    ],
    id: 'google',
    index_paths: [
      '(?:^|/)Google Health/Health Fitness Data_GoogleData/User(?:Sleeps|SleepStages|SleepScores|Exercises)_[^/]*\\.csv$',
    ],
    item_paths: [
      `${GOOGLE_HEALTH_ACTIVITY}/Heart Rate/heart_rate_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Steps/steps_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Distance/distance_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Floors/floors_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Gps Location/gps_location_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Daily Resting Heart Rate/[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Heart Rate Variability/heart_rate_variability_[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Daily Respiratory Rate/[^/]*\\.csv$`,
      `${GOOGLE_HEALTH_ACTIVITY}/Weight/[^/]*\\.csv$`,
      '(?:^|/)Fit/All Sessions/[^/]*\\.json$',
      `${GOOGLE_FIT_DATA}/raw_com\\.google\\.heart_rate\\.bpm_[^/]*\\.json$`,
      `${GOOGLE_FIT_DATA}/raw_com\\.google\\.location\\.sample_[^/]*\\.json$`,
      `${GOOGLE_FIT_DATA}/derived_com\\.google\\.location\\.sample_com\\.google\\.android\\.apps\\.fitness_app_location\\.json$`,
      `${GOOGLE_FIT_DATA}/derived_com\\.google\\.step_count\\.delta_com\\.google\\.android\\.gms_merge_step_deltas\\.json$`,
      `${GOOGLE_FIT_DATA}/derived_com\\.google\\.distance\\.delta_com\\.google\\.android\\.gms_merge_distance_delta\\.json$`,
      `${GOOGLE_FIT_DATA}/raw_com\\.google\\.weight_[^/]*\\.json$`,
    ],
    name: 'Google (Fit and Health)',
    nested_zip_paths: [],
    split_csv_paths: [],
    split_json_paths: [`${GOOGLE_FIT_DATA}/[^/]*\\.json$`],
    split_xml_paths: [],
  },
  {
    archive_name: 'Polar Flow data export',
    how_to_export: [
      'Sign in at account.polar.com.',
      'Open "Download your data" (in the menu, or further down the page) and choose Download.',
      'Polar emails you when the ZIP file is ready, which can take a while. Download it within two weeks.',
      'Choose the ZIP file here. It is read in your browser: only the training sessions, daily activity, sleep, weights and fitness tests are sent.',
    ],
    id: 'polar',
    index_paths: ['(?:^|/)sleep_result_[^/]*\\.json$'],
    item_paths: [
      '(?:^|/)training-session_[^/]*\\.json$',
      '(?:^|/)activity-\\d{4}-\\d{2}-\\d{2}-[^/]*\\.json$',
      '(?:^|/)calendar-items-[^/]*\\.json$',
      '(?:^|/)fitness-test-results-[^/]*\\.json$',
    ],
    name: 'Polar Flow',
    nested_zip_paths: [],
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
  },
  {
    archive_name: 'Apple Health export',
    how_to_export: [
      'On the iPhone, open the Health app and tap your picture or initials at the top right.',
      'Tap "Export All Health Data", then Export. Preparing it can take a while.',
      'Get the file, export.zip, to this computer (AirDrop, Files or iCloud Drive), or open this page on the iPhone.',
      'Choose export.zip here. It is read in your browser: only the health records, workouts and workout routes are sent, in parts. You can leave out the data of apps and devices that also reach Aurboda another way.',
    ],
    id: 'apple_health',
    index_paths: [],
    item_paths: [APPLE_HEALTH_XML, '^(?:[^/]+/)?workout-routes/[^/]+\\.gpx$'],
    name: 'Apple Health',
    nested_zip_paths: [],
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [APPLE_HEALTH_XML],
  },
  {
    archive_name: 'Oura data export',
    how_to_export: [
      'Sign in to the Oura membership hub (membership.ouraring.com) in a browser. No Oura membership is needed.',
      'Open the data export and request your data.',
      'Oura emails you when the export is ready. Download it.',
      'Choose the ZIP file here, or the JSON and CSV files in it. They are read in your browser: only the JSON and CSV files are sent.',
    ],
    id: 'oura',
    index_paths: [],
    item_paths: [`${NOT_MAC_METADATA}.*\\.(?:json|csv)$`],
    loose_files: true,
    name: 'Oura',
    nested_zip_paths: [`${NOT_MAC_METADATA}.*\\.zip$`],
    split_csv_paths: [],
    split_json_paths: [`${NOT_MAC_METADATA}.*\\.json$`],
    split_xml_paths: [],
  },
  {
    archive_name: 'Withings data export',
    how_to_export: [
      'In the Withings app (Health Mate), open Settings and choose "Download your data".',
      'Withings prepares a ZIP file of CSV files. Download it when it is ready.',
      'Choose the ZIP file here. It is read in your browser: only the body measurements, blood pressure, temperature, SpO2, sleep, daily steps and distance and heart rate files are sent.',
    ],
    id: 'withings',
    index_paths: [],
    item_paths: [
      '(?:^|/)weight\\.csv$',
      '(?:^|/)bp\\.csv$',
      '(?:^|/)(?:body_)?temperature\\.csv$',
      '(?:^|/)[^/]*spo2[^/]*\\.csv$',
      '(?:^|/)sleep\\.csv$',
      '(?:^|/)aggregates_(?:steps|distance)\\.csv$',
      '(?:^|/)raw_[^/]*_hr\\.csv$',
    ],
    name: 'Withings',
    nested_zip_paths: [],
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
  },
  {
    archive_name: 'Zero data export',
    how_to_export: [
      'Ask Zero for your data: in the app, contact support or use the privacy or data request option.',
      'Zero emails you a link to a ZIP file. Download it.',
      'The ZIP is encrypted: enter the password Zero gave you for it, then choose the ZIP file here, unopened. It is read and decrypted in your browser: only firestore.json, which holds your fasts, is sent, and the password is not.',
    ],
    id: 'zero',
    index_paths: [],
    item_paths: [`${NOT_MAC_METADATA}(?:.*/)?firestore\\.json$`],
    name: 'Zero',
    nested_zip_paths: [],
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
    zip_password: true,
  },
  {
    archive_name: 'FIT, GPX or TCX files',
    how_to_export: [
      'Get the activity files from the device or app: FIT, GPX or TCX, gzipped (.fit.gz, .gpx.gz, .tcx.gz) or not. Suunto, Coros, Wahoo, Zwift and bike computers write them, and most apps export them per activity.',
      'Choose the files here, as many as you like, or ZIP files of them. They are read in your browser: only the activity files are sent.',
    ],
    id: 'activity_files',
    index_paths: [],
    item_paths: [`${NOT_MAC_METADATA}.*\\.(?:fit|gpx|tcx)(?:\\.gz)?$`],
    loose_files: true,
    name: 'Activity files',
    nested_zip_paths: [`${NOT_MAC_METADATA}.*\\.zip$`],
    split_csv_paths: [],
    split_json_paths: [],
    split_xml_paths: [],
  },
  {
    archive_name: 'Last.fm scrobbles CSV',
    how_to_export: [
      'Open lastfm.ghan.nl/export (or the older mainstream.ghan.nl/export.html) in a browser.',
      'Enter your Last.fm username, choose Scrobbles (not Loved tracks) and CSV, and download the file.',
      'Choose the CSV file here, or a ZIP of it. It is read in your browser and sent in parts if it is large.',
      'A later export can be imported again: scrobbles already in Aurboda are not stored twice.',
    ],
    id: 'lastfm',
    index_paths: [],
    item_paths: [LASTFM_CSV],
    loose_files: true,
    name: 'Last.fm',
    nested_zip_paths: [`${NOT_MAC_METADATA}.*\\.zip$`],
    split_csv_paths: [LASTFM_CSV],
    split_json_paths: [],
    split_xml_paths: [],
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

export const isSplitXmlPath = (info: ArchiveImportSourceInfo, path: string): boolean =>
  matchesAny(info.split_xml_paths, archivePartBasePath(path))

export const isSplitCsvPath = (info: ArchiveImportSourceInfo, path: string): boolean =>
  matchesAny(info.split_csv_paths, archivePartBasePath(path))

/** The path of part `k` (from 1) of a file sent in parts as XML or CSV: `<path>#<k>`, the number zero-padded to five digits. */
export const paddedPartPath = (path: string, k: number): string => `${path}#${String(k).padStart(5, '0')}`
