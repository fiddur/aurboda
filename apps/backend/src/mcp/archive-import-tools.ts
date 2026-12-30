/** Mirrors the REST `/archive-imports` capability. */
import {
  ARCHIVE_IMPORT_COMPLETE_BATCH,
  ARCHIVE_IMPORT_ITEMS_MAX_LIMIT,
  ARCHIVE_IMPORT_MAX_BASE64_LENGTH,
  ARCHIVE_IMPORTS_MAX_LIMIT,
  archiveImportItemsQuerySchema,
  archiveImportsQuerySchema,
  checkArchiveImportPathsBodySchema,
  importArchiveFileBodySchema,
  listArchiveImportsToolSchema,
  startArchiveImportBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { MAX_XML_PART_BYTES } from '../services/archive-imports/apple-health.ts'
import {
  type ArchiveImportDeps,
  type ArchiveImportResult,
  checkArchiveImportPaths,
  completeArchiveImport,
  getArchiveImport,
  importArchiveFile,
  listArchiveImportItems,
  listArchiveImports,
  listArchiveImportSources,
  startArchiveImport,
} from '../services/archive-imports/index.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'

const FLOW =
  'An import of a data export runs: start_archive_import, then import_archive_file for each index file, then check_archive_import_paths with the item paths of the archive, then import_archive_file for each path it says is needed, then complete_archive_import, again until the import status is completed.'

const idParam = { id: z.string().uuid().describe('The import ID, from start_archive_import') }

const answer = <T>(result: ArchiveImportResult<T>) =>
  result.ok ? jsonResponse({ data: result.value, success: true }) : errorResponse(result.error)

export const registerArchiveImportTools = (server: McpServer, user: string, deps: ArchiveImportDeps) => {
  server.tool(
    'list_archive_import_sources',
    `The services whose data export (archive) can be imported, with how to get the export and which files of it are read: index_paths and item_paths are regular expressions matched case-insensitively against the path inside the archive (with / as separator). ${FLOW}`,
    {},
    async () => jsonResponse({ data: listArchiveImportSources(), success: true }),
  )

  server.tool(
    'start_archive_import',
    `Start importing a data export, e.g. a Strava account archive unpacked on disk, FIT, GPX and TCX files from any device or app (source activity_files), the Apple Health export (source apple_health), the JSON and CSV files of the Oura data export (source oura), the CSV files of the Withings data export (source withings), or the scrobbles CSV of a Last.fm history export from mainstream.ghan.nl or lastfm.ghan.nl (source lastfm), or the firestore.json of the Zero fasting app's data export (source zero). Sources without index files (activity_files, apple_health, oura, withings, lastfm, zero) start with check_archive_import_paths, then send each file. An import of the same source still open is abandoned. ${FLOW} Activities already in Aurboda (from the API sync, or an earlier import) are left as they are, except that a Strava activity stored without the samples of its file, or whose route is only a coarse outline, gets them from its file, and one without a route gets it from an activity file.`,
    { ...startArchiveImportBodySchema.shape },
    async ({ source }) => jsonResponse({ data: await startArchiveImport(user, source, deps), success: true }),
  )

  server.tool(
    'check_archive_import_paths',
    'Which of these archive paths an open import still needs, at most 2000 per call: index files always, item files the source still needs (e.g. those its index lists that are not in Aurboda yet, and Strava activities in Aurboda without the samples of their file or whose route is only a coarse outline; others already there are recorded as duplicates). Paths the import does not read are left out. Send the index files first, then check.',
    { ...idParam, ...checkArchiveImportPathsBodySchema.shape },
    async ({ id, paths }) => answer(await checkArchiveImportPaths(user, id, paths, deps)),
  )

  server.tool(
    'import_archive_file',
    `Send one file of the archive to an open import: path as inside the archive, content_base64 its bytes in base64, optionally gzipped first (encoding gzip). At most ${ARCHIVE_IMPORT_MAX_BASE64_LENGTH} base64 characters, but an MCP request is capped at 4 MB, so over MCP gzip larger files and keep each request under that. A file of the source's split_json_paths, split_xml_paths or split_csv_paths may be sent in parts as <path>#<k>. A Last.fm scrobbles CSV too large for one request is sent that way: part k as <path>#<k> zero-padded to five digits, each the header line followed by whole rows in file order. Apple Health's export.xml (gigabytes) is sent that way: part k as export.xml#<k> zero-padded to five digits (export.xml#00001), each at most ${MAX_XML_PART_BYTES / 1024 / 1024} MB of whole Record, Workout and ActivitySummary elements, in document order, wrapped in <HealthData>…</HealthData>; its workout-routes/*.gpx go after every part has been answered, as they are matched to the workouts by time. Answers the file's outcome (indexed, imported, updated, duplicate, skipped or failed, with a message) and the import's counts after it. Sending a file again does not import it twice. A file that takes long answers that it is still being imported: send the same call again a few seconds later to get its outcome; it is not imported twice.`,
    { ...idParam, ...importArchiveFileBodySchema.shape },
    async ({ id, ...body }) => answer(await importArchiveFile(user, id, body, deps)),
  )

  server.tool(
    'complete_archive_import',
    `Finish an open import, settling the index entries no file settled (Strava imports them from its activity list alone). One call settles at most ${ARCHIVE_IMPORT_COMPLETE_BATCH}: while more remain the import stays open with counts.indexed above 0, so call again until status is completed. Answers the import with its counts.`,
    { ...idParam },
    async ({ id }) => answer(await completeArchiveImport(user, id, deps)),
  )

  const allImports = async (given: Record<string, unknown>) => {
    const query = archiveImportsQuerySchema.safeParse(given)
    if (!query.success) {
      return errorResponse(
        `limit is at most ${ARCHIVE_IMPORTS_MAX_LIMIT} for a list of imports, and ${ARCHIVE_IMPORT_ITEMS_MAX_LIMIT} for items.`,
      )
    }
    return jsonResponse({ data: await listArchiveImports(user, query.data, deps), success: true })
  }

  server.tool(
    'list_archive_imports',
    `List imports of data exports with their status and counts, or get one import by \`id\`, or its items and what became of each.
- Without id: every import, newest first; optionally of one source.
- id: that import, with its status, warnings and how many items have each outcome.
- id with items: true: its items (e.g. activities) and what became of each, most recently changed first; outcome filters, e.g. skipped or failed to see why.`,
    { ...listArchiveImportsToolSchema.shape },
    async ({ id, items, ...given }) => {
      if (id === undefined) {
        const problem = items
          ? 'items needs id.'
          : untakenParameters('A list of imports', given, ['limit', 'source'])
        return problem ? errorResponse(problem) : allImports(given)
      }
      const untaken = items
        ? untakenParameters('items', given, ['limit', 'outcome'])
        : untakenParameters('id without items', given, [])
      if (untaken) return errorResponse(untaken)
      if (!items) return answer(await getArchiveImport(user, id, deps))
      const query = archiveImportItemsQuerySchema.parse(given)
      return answer(await listArchiveImportItems(user, id, query, deps))
    },
  )
}
