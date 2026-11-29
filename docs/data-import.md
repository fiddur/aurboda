# Data import

Some services let you download everything they hold about you as one file, a data export. The
**Import** section of the Data sources page (`/data-sources/import`) brings the history in such an
export into Aurboda. It works without an API connection to the service, so it is also the way in when
a service's API is paid or closed, and it can be run again on a newer export: what is already in
Aurboda is left as it is.

Sources so far: [Strava](#strava). Each source is one entry in `archiveImportSources`
(`packages/api-spec/src/archive-import-sources.ts`) and one adapter in
`apps/backend/src/services/archive-imports/`.

## How it works

**The browser reads the archive, the server parses.** An export is often hundreds of megabytes to
several gigabytes, mostly photos and other files nothing is done with. The page opens the ZIP in the
browser ([zip.js](https://gildas-lormeau.github.io/zip.js/), which reads entries in place and handles
ZIP64), picks out the files the source reads, and sends them **one file per request** as JSON with
the content in base64. The archive itself never leaves the device. What the files mean (CSV columns,
FIT/GPX/TCX parsing, mapping to activities) is known only to the server, so the REST API and MCP do
exactly the same.

**Which files** a source reads is part of its entry in `archiveImportSources`: regular expressions over
the paths inside the archive (`/` as separator, matched case-insensitively) for its **index** files
(e.g. Strava's `activities.csv`) and its **item** files (the activity files), and for ZIP entries that
are themselves ZIPs to open. The page and the server read the same list; `GET /archive-imports/sources`
serves it to other clients.

**A run** is one import:

1. `POST /archive-imports` starts it. A run of the same source still open is abandoned.
2. The index files are sent first (`POST /archive-imports/{id}/files`). The server records every entry
   the index lists as an item with the outcome `indexed`.
3. `POST /archive-imports/{id}/check` with the paths of the item files (up to 2000 per call) answers
   which of them are needed: those listed in the index and not in Aurboda yet. Items already in
   Aurboda are recorded as duplicates right away, so their files are never sent.
4. The needed files are sent one by one (the page sends three at a time).
5. `POST /archive-imports/{id}/complete` settles the rest: an index entry without a file is imported
   from the index alone, and an entry whose file was never sent is skipped.

Each item ends with one outcome: `imported`, `duplicate` (already in Aurboda, not touched),
`skipped` (with the reason) or `failed` (with the error). A run keeps its counts, the warnings about
the archive as a whole (for instance a column not found), and every item with its message, which the
page lists for the skipped and failed ones.

**Transport.** A file is gzipped before it is base64-encoded unless it is gzip already (the page uses
the browser's `CompressionStream`); the request then says `encoding: "gzip"` and the server inflates
it, refusing more than 256 MiB. The base64 may be at most 9,500,000 characters, which keeps a request
under the REST API's 10 MB body limit; the page counts a file over that as skipped (`Too large`)
without sending it. Over MCP a request is limited to 4 MB.

**Dedupe.** An imported item gets the same identity as the service's API sync gives it, so an
activity synced through the API before is a duplicate, and one you deleted in Aurboda is skipped
("Deleted in Aurboda") rather than brought back. Overlaps with other sources (the same run from
Garmin and from Strava) are handled as for any two sources, by marking the lesser one superseded.

**Again and again.** Sending a file a second time within a run answers its first outcome without
importing it twice. A cancelled import leaves its run open; starting again abandons it, and the new
run finds what the first one imported as duplicates, so it picks up where the first stopped.

## Strava

### Getting the archive

1. On strava.com, open **Settings → My Account**.
2. Under **Download or Delete Your Account**, choose **Get Started**, then **Request Your Archive**.
3. Strava emails a link to a ZIP file, usually within a few hours.
4. In Aurboda, open **Data sources → Import → Strava** and choose the ZIP file.

### What is read

- `activities.csv` (at the root, or in one folder at the root): the list of activities. The numbers in
  the activity file names are not activity ids; the list's `Filename` column joins a row to its file.
  Recent exports repeat some column names: the first block (`Elapsed Time`, `Distance`,
  `Max Heart Rate`, `Relative Effort`, `Commute`) is in display units (distance in kilometres), the
  later occurrence in SI units. The later one is read, and the first when the later is empty. An
  archive with a single `Distance` column has it read as kilometres, with a warning.
  `Activity Date` (e.g. `Nov 29, 2026, 1:37:25 PM`) is UTC; ISO 8601 is read too. A date in another
  format is left unread: an activity with a file takes its start from the file, one without fails
  with the date quoted.
- `activities/<n>.fit`, `.gpx`, `.tcx` and `.bin`, each possibly gzipped (`.gz`). The format is told
  by the content, not the name: Strava stores some uploads (e.g. from the Oura app) as `.bin`, and
  they are GPX. TCX files with whitespace before the XML declaration, GPX times with an offset
  written without a colon (`+0000`) and GPX extensions used without a namespace declaration are read.

Everything else in the archive (photos, routes, clubs, gear, segments, other CSV files) is not read.

### What is imported

Each row becomes a Strava activity exactly as the [API sync](./strava.md) would store it
(`source: strava`, `external_id: strava-activity-<Activity ID>`), through the same processing:

- the activity, with the list's name, type (display names like `Weight Training` map to the API's
  sport type `WeightTraining`, then to the Aurboda type), distance, durations, elevation gain,
  average and maximum heart rate, cadence, power, speed, calories, relative effort (as
  `suffer_score`) and commute; where the list has no value, the file's;
- from the file: per-sample heart rate, cadence, power, speed, elevation and temperature as time
  series, the GPS track, and locations downsampled to one a minute;
- the raw record, marked `archive_import: true`.

An activity without a file (entered by hand) is imported from the list alone. Not imported:
descriptions, private notes, gear, photos and segments.

### Not yet verified

The archive's format is not documented by Strava. The parser follows real archives (2019 to 2026),
but other locales may write `Activity Date` or numbers differently. Anything unrecognised shows up
as a warning on the run or as a skipped or failed item with a message.

## REST API and MCP

| REST                                       | MCP                           | What it does                                    |
| ------------------------------------------ | ----------------------------- | ----------------------------------------------- |
| `GET /archive-imports/sources`             | `list_archive_import_sources` | The sources, their export steps and their paths |
| `POST /archive-imports`                    | `start_archive_import`        | Start a run (`{ source }`)                      |
| `POST /archive-imports/{id}/files`         | `import_archive_file`         | One file: `{ path, content_base64, encoding? }` |
| `POST /archive-imports/{id}/check`         | `check_archive_import_paths`  | Which item paths are still needed (`{ paths }`) |
| `POST /archive-imports/{id}/complete`      | `complete_archive_import`     | Finish a run                                    |
| `GET /archive-imports?source=&limit=`      | `list_archive_imports`        | Runs, newest first                              |
| `GET /archive-imports/{id}`                | `get_archive_import`          | One run with its counts and warnings            |
| `GET /archive-imports/{id}/items?outcome=` | `list_archive_import_items`   | A run's items with their outcomes and messages  |

A run that is not open answers `409` to files, check and complete; an unknown run `404`. Runs and
items live in the user's database (`archive_import_runs`, `archive_import_items`).
