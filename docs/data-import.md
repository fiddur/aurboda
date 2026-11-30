# Data import

Some services let you download everything they hold about you as one file, a data export. The
**Import** section of the Data sources page (`/data-sources/import`) brings the history in such an
export into Aurboda. It works without an API connection to the service, so it is also the way in when
a service's API is paid or closed, and it can be run again on a newer export: what is already in
Aurboda is left as it is, apart from [coarse Strava routes](#coarse-routes), which it upgrades.

Sources so far: [Strava](#strava) and [Garmin Connect](#garmin-connect). Each source is one entry in `archiveImportSources`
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
   which of them are needed: those listed in the index and not in Aurboda yet, and those the source can
   improve (Strava activities with only a [coarse route](#coarse-routes)). Other items already in
   Aurboda are recorded as duplicates right away, so their files are never sent.
4. The needed files are sent one by one (the page sends three at a time).
5. `POST /archive-imports/{id}/complete` settles the index entries no file settled, as the source says
   (Strava imports them from its list alone; Garmin settles them without creating anything). One call
   settles at most 200 of them (`ARCHIVE_IMPORT_COMPLETE_BATCH`), so a request stays short: while more
   remain, the run stays `open` and its `counts.indexed` is above 0, and complete is called again until
   the run is `completed`. The page does so by itself, and stops with an error if a call settles nothing.

A request that gets no answer, or a 408, 429, 502, 503 or 504 (a proxy that gave up waiting, or a busy
server), is sent again after 5, 15 and 45 seconds before it counts as failed. Sending a file again is safe:
whatever the first request already stored is found as already there.

An index file that fails (the request, or an outcome of `failed`) stops the page's import with
`Could not read <path>: <message>`: without the index there is nothing to check the item files against.

Each item ends with one outcome: `imported`, `updated` (already in Aurboda, and the file added to it,
e.g. a full-resolution route), `duplicate` (already in Aurboda, not touched), `skipped` (with the
reason) or `failed` (with the error). A run keeps its counts, the warnings about the archive as a whole
(for instance a column not found), and every item with its message, which the page lists for the
updated, skipped and failed ones.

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

An activity without a file (entered by hand) is imported from the list alone, and so is one whose file
is not in the archive or was not sent, with the message `Imported from activities.csv; its file was not in
the archive`. Not imported: descriptions, private notes, gear, photos and segments.

### Coarse routes

Activities synced through the API before activity tracks existed got their track later from the
activity's summary polyline: the shape only, simplified, and stored with `full_resolution = false` (see
[Strava](./strava.md)). Importing the archive, or running it again, upgrades them. A live activity whose
best track (of any source) is such an outline is not a duplicate: check asks for its file, and importing
it writes the file's samples onto the activity as it is stored (the full-resolution track, the time
series and the locations, with times counted from the stored start) without touching the activity
itself: title, type, times and values stay. The outcome is `updated`, `Route updated to full resolution
from the archive`. A file without positions leaves it as it was, as a `duplicate` with `The file has no
route either`. Activities with a full-resolution track, or with no track at all (indoor sessions), stay
duplicates; one whose file is not sent is settled as a duplicate at complete. The new track is matched
against routes and segments as any other.

### Not yet verified

The archive's format is not documented by Strava. The parser follows real archives (2019 to 2026),
but other locales may write `Activity Date` or numbers differently. Anything unrecognised shows up
as a warning on the run or as a skipped or failed item with a message.

## Garmin Connect

### Getting the export

1. On garmin.com, sign in, then open **Account → Data Management**.
2. Choose **Export Your Data**, then **Request Data Export**.
3. Garmin emails a link to a ZIP file, usually within a few days. It is often several gigabytes.
4. In Aurboda, open **Data sources → Import → Garmin Connect** and choose the ZIP file as downloaded,
   unopened.

### What is read

Paths are matched case-insensitively wherever they are in the archive (usually under `DI_CONNECT/`):

- `DI-Connect-Fitness/*summarizedActivities*.json`, one or more: the activity list (the index). Of each
  activity only `activityId`, `name`, `activityType` (its typeKey, e.g. `running`) and `startTimeGmt`
  (else `beginTimestamp`, epoch ms) are read. Durations, distances, speeds and calories are not: their
  units in the export are not verified. The list may be wrapped (`[{ "summarizedActivitiesExport": [...] }]`)
  or bare.
- `DI-Connect-Uploaded-Files/*.zip`: ZIPs of the original recordings, opened in the browser. The `.fit`,
  `.tcx` and `.gpx` files inside are the item files. Many FIT files there are monitoring or settings files
  without an activity; those are skipped (`No activity in …`).
- `DI-Connect-Wellness/*sleepData*.json`: per night the calendar date, the start and end
  (`sleepStartTimestampGMT` / `sleepEndTimestampGMT`, ISO without a zone read as UTC, or epoch ms) and the
  seconds of deep, light, REM and awake sleep. A record without a start and end (an unconfirmed sleep
  window) or without time in deep, light or REM sleep is skipped.
- `DI-Connect-Aggregator/UDSFile*.json`: per day the calendar date, `totalSteps`, the resting heart rate
  (`restingHeartRate`, else `currentDayRestingHeartRate`), the average stress (the `TOTAL` entry of
  `allDayStress.aggregatorList`, else `averageStressLevel`; a negative value is no data), and
  `totalDistanceMeters`, `activeKilocalories` and `totalKilocalories` when present under these names.

Calendar dates are read as `YYYY-MM-DD`, as an older export's `{ "date": "Sep 2, 2026 12:00:00 AM" }`, or
as epoch ms.

### Which activity a file is

A file belongs to the listed activity that starts within a minute of it (the closest; among several, the
one whose id the file name carries), else to the listed activity whose id its name ends with (the last run
of six or more digits of the name). The check step goes by the name alone: a file named after a listed
activity already in Aurboda, or deleted here, is settled right away and not sent. Every other file, and
every sleep and daily summary file, is sent.

### What is imported

- **A listed activity with its file** becomes a Garmin activity exactly as the [API sync](./garmin.md)
  stores it (`source: garmin`, `external_id: garmin-activity-<activityId>`), through the same processing
  (which also adopts a Health Connect copy of the same session): the list's name and typeKey (without one,
  the FIT sport and sub sport mapped to a Garmin typeKey), the file's start and duration, and the distance,
  heart rate, calories and elevation gain of the FIT session. From a FIT file also its detail, written as
  the [FIT path](./garmin.md#activity-detail-from-the-fit-file) of the sync writes it: per-second samples,
  locations, the GPS track and strength sets. The activity is then marked as having its detail, so the
  sync does not fetch it again. A TCX or GPX file gives the activity without per-sample detail.
- **A file the list does not name** has no Garmin activity id. It is a duplicate when a Garmin activity
  starts within two minutes of it. Otherwise it is stored as a Garmin activity of its own, keyed
  `garmin-file-<serial>-<created>` from the FIT file id (`garmin-file-<start>` for TCX and GPX, in epoch
  seconds), without a `garmin_activity_id`, so the sync never asks Garmin for it.
- **A listed activity without a file** is not created from the list, whose units are unverified: it is a
  duplicate when in Aurboda, else skipped (`No original file in the export`).
- **Each night** becomes the sleep activity `garmin-sleep-<date>` with its stages, and its raw record,
  through the sleep processing; **each day** its daily metrics (steps, resting heart rate, stress, distance,
  calories) and its raw record, through the daily summary processing. The raw records keep the export's
  record as it is under `archive_record`, so what is not read yet (body battery, for one) is kept.

What the API synced is never overwritten: an activity stored under its id is a duplicate, a night whose
activity or raw record exists and a day whose raw record exists are counted as already there (the API's
record is the richer one), and what was deleted in Aurboda stays deleted. A sleep or daily summary file is
one item, with the message `<n> nights imported, <m> already there, <k> skipped` (or days); it counts as a
duplicate when nothing in it was new.

### Not imported yet

All-day heart rate, HRV, stress curves, body battery, training readiness, VO2 max, hydration, weight and
golf.

### Not yet verified

Garmin documents none of the export's JSON, and the mapping above follows community descriptions of it: it
has not been checked against a real export. Anything unrecognised shows up as a warning on the run (list
records without an `activityId`) or as a skipped item whose message names the keys found, so a real export
shows what to fix.

## REST API and MCP

| REST                                       | MCP                           | What it does                                    |
| ------------------------------------------ | ----------------------------- | ----------------------------------------------- |
| `GET /archive-imports/sources`             | `list_archive_import_sources` | The sources, their export steps and their paths |
| `POST /archive-imports`                    | `start_archive_import`        | Start a run (`{ source }`)                      |
| `POST /archive-imports/{id}/files`         | `import_archive_file`         | One file: `{ path, content_base64, encoding? }` |
| `POST /archive-imports/{id}/check`         | `check_archive_import_paths`  | Which item paths are still needed (`{ paths }`) |
| `POST /archive-imports/{id}/complete`      | `complete_archive_import`     | Finish a run, 200 entries per call              |
| `GET /archive-imports?source=&limit=`      | `list_archive_imports`        | Runs, newest first                              |
| `GET /archive-imports/{id}`                | `get_archive_import`          | One run with its counts and warnings            |
| `GET /archive-imports/{id}/items?outcome=` | `list_archive_import_items`   | A run's items with their outcomes and messages  |

A run that is not open answers `409` to files, check and complete; an unknown run `404`. Runs and
items live in the user's database (`archive_import_runs`, `archive_import_items`).
