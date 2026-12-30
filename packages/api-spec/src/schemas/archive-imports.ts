/**
 * Importing history from a data export (an "archive") of another service, read by the browser and parsed
 * by the server one file at a time.
 */

import { z } from 'zod'

import { createDataArrayResponseSchema, createDataResponseSchema, iso8601DateTimeSchema } from './common.ts'

/** The JSON body limit of the REST API is 10 MB; this leaves room for the rest of the request. */
export const ARCHIVE_IMPORT_MAX_BASE64_LENGTH = 9_500_000
export const ARCHIVE_IMPORT_MAX_PATHS = 2000
export const ARCHIVE_IMPORT_MAX_PATH_LENGTH = 1024
export const ARCHIVE_IMPORTS_DEFAULT_LIMIT = 20
export const ARCHIVE_IMPORTS_MAX_LIMIT = 50
export const ARCHIVE_IMPORT_ITEMS_DEFAULT_LIMIT = 200
export const ARCHIVE_IMPORT_ITEMS_MAX_LIMIT = 500
/** How many pending items one complete settles; the run stays open while more remain. */
export const ARCHIVE_IMPORT_COMPLETE_BATCH = 200

export const archiveImportSourceSchema = z
  .enum([
    'strava',
    'garmin',
    'google',
    'polar',
    'apple_health',
    'oura',
    'withings',
    'activity_files',
    'lastfm',
    'zero',
  ])
  .meta({
    description:
      "The service whose data export is imported; apple_health: the export of the Health app on an iPhone; oura: the JSON or CSV files of the Oura data export; withings: the CSV files of the Withings data export; activity_files: FIT, GPX and TCX files from any device or app; lastfm: the scrobbles CSV of a Last.fm history export (mainstream.ghan.nl or lastfm.ghan.nl); zero: firestore.json of the Zero fasting app's data export",
    id: 'ArchiveImportSource',
  })

export type ArchiveImportSource = z.infer<typeof archiveImportSourceSchema>

export const archiveImportRunStatusSchema = z.enum(['open', 'completed', 'abandoned']).meta({
  description:
    'open: files are still being sent, or complete has items left to settle. completed: finished with complete. abandoned: a newer import of the same source was started before this one completed',
  id: 'ArchiveImportRunStatus',
})

export type ArchiveImportRunStatus = z.infer<typeof archiveImportRunStatusSchema>

export const archiveImportOutcomeSchema = z
  .enum(['indexed', 'imported', 'updated', 'duplicate', 'skipped', 'failed'])
  .meta({
    description:
      'indexed: listed in the archive index, not imported yet. imported: stored now. updated: an activity already in Aurboda got data from the file, e.g. a full-resolution route. duplicate: already in Aurboda, left as it is. skipped: not imported, see the message. failed: could not be read, see the message',
    id: 'ArchiveImportOutcome',
  })

export type ArchiveImportOutcome = z.infer<typeof archiveImportOutcomeSchema>

export const archiveImportCountsSchema = z
  .object({
    duplicate: z.number().int(),
    failed: z.number().int(),
    imported: z.number().int(),
    indexed: z.number().int(),
    skipped: z.number().int(),
    updated: z.number().int(),
  })
  .meta({ description: 'How many items of an import have each outcome', id: 'ArchiveImportCounts' })

export type ArchiveImportCounts = z.infer<typeof archiveImportCountsSchema>

export const archiveImportRunSchema = z
  .object({
    completed_at: iso8601DateTimeSchema.optional(),
    counts: archiveImportCountsSchema,
    created_at: iso8601DateTimeSchema,
    id: z.string().uuid().meta({ description: 'Import ID' }),
    source: archiveImportSourceSchema,
    status: archiveImportRunStatusSchema,
    updated_at: iso8601DateTimeSchema,
    warnings: z.array(z.string()).meta({
      description:
        'Things about the archive as a whole worth knowing, e.g. columns of its index not recognised',
    }),
  })
  .meta({ description: 'One import of a data export', id: 'ArchiveImportRun' })

export type ArchiveImportRun = z.infer<typeof archiveImportRunSchema>

export const archiveImportItemSchema = z
  .object({
    activity_id: z.string().uuid().optional().meta({ description: 'The activity it was stored as' }),
    key: z.string().meta({
      description: 'What the item is, e.g. the archive path of its file or row:<id> for an entry without one',
    }),
    message: z.string().optional().meta({ description: 'Why it was skipped or failed, or what was done' }),
    outcome: archiveImportOutcomeSchema,
    updated_at: iso8601DateTimeSchema,
  })
  .meta({
    description: 'One item (e.g. an activity) of an import and what became of it',
    id: 'ArchiveImportItem',
  })

export type ArchiveImportItem = z.infer<typeof archiveImportItemSchema>

export const archiveImportSourceInfoSchema = z
  .object({
    archive_name: z
      .string()
      .meta({ description: 'What the export is called, e.g. "Strava account archive"' }),
    how_to_export: z.array(z.string()).meta({ description: 'Steps to get the export from the service' }),
    id: archiveImportSourceSchema,
    index_paths: z.array(z.string()).meta({
      description:
        'Regular expressions (matched case-insensitively against the path inside the archive, with / as separator) of the index files, sent first',
    }),
    item_paths: z.array(z.string()).meta({
      description:
        'Regular expressions of the item files, sent after the index when check says they are needed, in the order of the first pattern each matches',
    }),
    loose_files: z.boolean().optional().meta({
      description:
        'true: the export is any number of separate files, chosen one by one or as ZIPs of them, rather than one archive. A loose file is sent with its name as its path, a file in a ZIP as <ZIP name>/<path in the ZIP>',
    }),
    zip_password: z.boolean().optional().meta({
      description:
        'true: the service may send its export as a ZIP encrypted with a password, so a client asks for one. The ZIP is decrypted where it is read; the password is never sent',
    }),
    name: z.string().meta({ description: 'The service name' }),
    nested_zip_paths: z.array(z.string()).meta({
      description:
        'Regular expressions of ZIP entries to open as ZIPs; a file inside one has the path <outer path>/<inner path>',
    }),
    split_csv_paths: z.array(z.string()).meta({
      description:
        'Regular expressions of item files that may be too large for one request: a CSV file with a header row. Such a file is sent in parts, part k as <path>#<k> (k from 1, zero-padded to five digits), each the header line followed by whole rows in file order; a file small enough for one request is sent whole as <path>. check is asked about <path>',
    }),
    split_json_paths: z.array(z.string()).meta({
      description:
        'Regular expressions of item files that may be too large for one request: a JSON object holding one large array. Such a file is sent in parts, part k as <path>#<k> (k from 1): the object with a slice of the array. check is asked about <path>',
    }),
    split_xml_paths: z.array(z.string()).meta({
      description:
        "Regular expressions of item files that may be far too large for one request: an XML document whose root holds a long list of elements (Apple Health's export.xml). Such a file is sent in parts, part k as <path>#<k> (k from 1, zero-padded to five digits), each the elements Record, Workout and ActivitySummary directly under the root, whole and in document order, wrapped in the root element (<HealthData>). Elements may be left out by their sourceName attribute. check is asked about <path>; the other items are sent after every part has been answered",
    }),
  })
  .meta({
    description: 'A source whose data export can be imported, and the files it reads',
    id: 'ArchiveImportSourceInfo',
  })

export type ArchiveImportSourceInfo = z.infer<typeof archiveImportSourceInfoSchema>

const archivePathSchema = z.string().min(1).max(ARCHIVE_IMPORT_MAX_PATH_LENGTH)

export const startArchiveImportBodySchema = z.object({ source: archiveImportSourceSchema }).meta({
  description: 'Start importing a data export; an import of the same source still open is abandoned',
  id: 'StartArchiveImportBody',
})

export type StartArchiveImportBody = z.infer<typeof startArchiveImportBodySchema>

export const checkArchiveImportPathsBodySchema = z
  .object({
    paths: z
      .array(archivePathSchema)
      .min(1)
      .max(ARCHIVE_IMPORT_MAX_PATHS)
      .meta({
        description: `Paths of files in the archive (at most ${ARCHIVE_IMPORT_MAX_PATHS} per call), with / as separator`,
      }),
  })
  .meta({ description: 'Ask which archive files the import still needs', id: 'CheckArchiveImportPathsBody' })

export type CheckArchiveImportPathsBody = z.infer<typeof checkArchiveImportPathsBodySchema>

export const archiveImportEncodingSchema = z.enum(['gzip', 'identity']).meta({
  description:
    'gzip: content_base64 is the file gzipped before encoding. identity (default): the file as it is',
  id: 'ArchiveImportEncoding',
})

export type ArchiveImportEncoding = z.infer<typeof archiveImportEncodingSchema>

export const importArchiveFileBodySchema = z
  .object({
    content_base64: z
      .string()
      .max(ARCHIVE_IMPORT_MAX_BASE64_LENGTH)
      .meta({
        description: `The file's bytes, base64 (at most ${ARCHIVE_IMPORT_MAX_BASE64_LENGTH} characters)`,
      }),
    encoding: archiveImportEncodingSchema.optional(),
    path: archivePathSchema.meta({ description: 'The path of the file in the archive, with / as separator' }),
  })
  .meta({ description: 'One file of the archive', id: 'ImportArchiveFileBody' })

export type ImportArchiveFileBody = z.infer<typeof importArchiveFileBodySchema>

export const archiveImportsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ARCHIVE_IMPORTS_MAX_LIMIT)
      .default(ARCHIVE_IMPORTS_DEFAULT_LIMIT)
      .meta({
        description: `How many imports, newest first (default ${ARCHIVE_IMPORTS_DEFAULT_LIMIT}, at most ${ARCHIVE_IMPORTS_MAX_LIMIT})`,
      }),
    source: archiveImportSourceSchema.optional(),
  })
  .meta({ description: 'Query parameters for listing imports', id: 'ArchiveImportsQuery' })

export type ArchiveImportsQuery = z.infer<typeof archiveImportsQuerySchema>

export const archiveImportItemsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ARCHIVE_IMPORT_ITEMS_MAX_LIMIT)
      .default(ARCHIVE_IMPORT_ITEMS_DEFAULT_LIMIT)
      .meta({
        description: `How many items (default ${ARCHIVE_IMPORT_ITEMS_DEFAULT_LIMIT}, at most ${ARCHIVE_IMPORT_ITEMS_MAX_LIMIT})`,
      }),
    outcome: archiveImportOutcomeSchema.optional(),
  })
  .meta({ description: "Query parameters for listing an import's items", id: 'ArchiveImportItemsQuery' })

export type ArchiveImportItemsQuery = z.infer<typeof archiveImportItemsQuerySchema>

/** `limit` admits what a list of items does; a list of imports takes fewer, which its own schema checks. */
export const listArchiveImportsToolSchema = z
  .object({
    id: z.string().uuid().optional().meta({ description: 'One import, by its ID from start_archive_import' }),
    items: z.boolean().optional().meta({
      description: 'With id: true lists the items of that import instead',
    }),
    limit: archiveImportItemsQuerySchema.shape.limit
      .unwrap()
      .optional()
      .meta({
        description: `How many imports (default ${ARCHIVE_IMPORTS_DEFAULT_LIMIT}, at most ${ARCHIVE_IMPORTS_MAX_LIMIT}) or, with items, how many items (default ${ARCHIVE_IMPORT_ITEMS_DEFAULT_LIMIT}, at most ${ARCHIVE_IMPORT_ITEMS_MAX_LIMIT})`,
      }),
    outcome: archiveImportOutcomeSchema.optional().meta({
      description: 'With items: only those with this outcome, e.g. skipped or failed to see why',
    }),
    source: archiveImportSourceSchema.optional().meta({ description: 'Only imports of this source' }),
  })
  .meta({ description: 'Input for reading archive imports over MCP', id: 'ListArchiveImportsToolInput' })

export const archiveImportRunResponseSchema = createDataResponseSchema(archiveImportRunSchema).meta({
  id: 'ArchiveImportRunResponse',
})

export type ArchiveImportRunResponse = z.infer<typeof archiveImportRunResponseSchema>

export const archiveImportRunsResponseSchema = createDataArrayResponseSchema(archiveImportRunSchema).meta({
  id: 'ArchiveImportRunsResponse',
})

export type ArchiveImportRunsResponse = z.infer<typeof archiveImportRunsResponseSchema>

export const archiveImportItemsResponseSchema = createDataArrayResponseSchema(archiveImportItemSchema).meta({
  id: 'ArchiveImportItemsResponse',
})

export type ArchiveImportItemsResponse = z.infer<typeof archiveImportItemsResponseSchema>

export const archiveImportSourcesResponseSchema = createDataArrayResponseSchema(
  archiveImportSourceInfoSchema,
).meta({ id: 'ArchiveImportSourcesResponse' })

export type ArchiveImportSourcesResponse = z.infer<typeof archiveImportSourcesResponseSchema>

export const archiveImportCheckSchema = z
  .object({
    needed: z.array(z.string()).meta({ description: 'The paths to send, each with import_archive_file' }),
  })
  .meta({ id: 'ArchiveImportCheck' })

export type ArchiveImportCheck = z.infer<typeof archiveImportCheckSchema>

export const archiveImportCheckResponseSchema = createDataResponseSchema(archiveImportCheckSchema).meta({
  id: 'ArchiveImportCheckResponse',
})

export type ArchiveImportCheckResponse = z.infer<typeof archiveImportCheckResponseSchema>

export const archiveImportFileResultSchema = z
  .object({
    activity_id: z.string().uuid().optional(),
    message: z.string().optional(),
    outcome: archiveImportOutcomeSchema,
    path: z.string(),
    run: archiveImportRunSchema,
  })
  .meta({ description: 'What became of one file, and the import after it', id: 'ArchiveImportFileResult' })

export type ArchiveImportFileResult = z.infer<typeof archiveImportFileResultSchema>

export const archiveImportFileResponseSchema = createDataResponseSchema(archiveImportFileResultSchema).meta({
  id: 'ArchiveImportFileResponse',
})

export type ArchiveImportFileResponse = z.infer<typeof archiveImportFileResponseSchema>
