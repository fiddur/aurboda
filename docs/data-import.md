# Data import

Some services let you download everything they hold about you as one file, a data export. The
**Import history** tab of the Data sources page (`/data-sources/import`) brings the history in such an
export into Aurboda. It works without an API connection to the service, so it is also the way in when
a service's API is paid or closed, and it can be run again on a newer export: what is already in
Aurboda is left as it is, apart from Strava activities stored [without their file](#activities-without-their-file)
or with a [coarse route](#coarse-routes), which it completes.

Sources so far: [Strava](#strava), [Garmin Connect](#garmin-connect), [Google](#google) (Google Fit and
Google Health, from Google Takeout), [Polar Flow](#polar-flow), [Apple Health](#apple-health) (the Health
app's export of iPhone and Apple Watch history), [Oura](#oura), [Withings](#withings),
[activity files](#activity-files) (FIT, GPX and TCX files from any device or app, also straight from a
[Dropbox](./dropbox.md) or [Nextcloud](./nextcloud.md) folder or a [Wahoo](./wahoo.md) account), [Last.fm](#lastfm) (a CSV
export of the whole scrobble history), and [Zero](#zero) (the fasting app's data export). Each source is one entry in `archiveImportSources`
(`packages/api-spec/src/archive-import-sources.ts`) and one adapter in
`apps/backend/src/services/archive-imports/`.

The Import history tab shows each source's latest import: when it was and how it went, **Import running** while
files are coming in, **(not finished)** when it was cancelled or stopped on an error, or **Failed** when nothing
got through. A source's own page lists its earlier imports the same way, a running one with **(running)**, and
warns by the file chooser when an import it does not show the progress of is running, since choosing a file
stops that one. The tab also links to the other ways history comes in: [Cronometer](./features/meals.md#cronometer)
(a CSV export of meals), lab reports from a spreadsheet (the Reports page's import), ActivityWatch categories
(the Screen time categories page) and, for admins, the Livsmedelsverket food library. Those cards are
listed once, in `apps/web/src/pages/DataSources/Import/importLinks.ts`.

## How it works

**The browser reads the archive, the server parses.** An export is often hundreds of megabytes to
several gigabytes, mostly photos and other files nothing is done with. The page opens the archive in
the browser, picks out the files the source reads, and sends them **one file per request** as JSON with
the content in base64. The archive itself never leaves the device. What the files mean (CSV columns,
FIT/GPX/TCX parsing, mapping to activities) is known only to the server, so the REST API and MCP do
exactly the same.

**ZIP or tar.** The format is told by the file's first bytes. A ZIP is read in place
([zip.js](https://gildas-lormeau.github.io/zip.js/), ZIP64 included), and its items are sent in the
order of the item pattern they match first. A `.tgz` (gzipped tar, decompressed with the browser's
`DecompressionStream`) or a plain `.tar` can only be read front to back, so the page reads it twice:
once to list it and keep the index files, once to send the needed items, in archive order. Adapters
therefore never rely on the order items arrive in. A file over 1 GiB is skipped rather than read into
memory.

**Large JSON files are sent in parts.** A source can mark item files that may be too large for one
request (`split_json_paths`: a JSON object holding one large array, like Google Fit's `All Data`
files and the Oura export's JSON files). The page cuts such a file at element boundaries, without parsing it, into parts of at most
4 MB, each a copy of the object holding a slice of the array, and sends part _k_ as `<path>#<k>`.
`check` is asked about `<path>`; the server classifies a part as the file it came from and processes
each part on its own.

**Large XML files are streamed and sent in parts too.** A source can mark an XML file that may be
gigabytes (`split_xml_paths`: Apple Health's `export.xml`). The page never holds it whole: it inflates the
ZIP entry as a stream and cuts it, a piece at a time, into parts of whole elements of the root (at most
5,000 elements or about 4 MB each, in document order), each wrapped in the root element, and sends part
_k_ as `<path>#<k>`, the number zero-padded to five digits (`export.xml#00001`). Every part is answered
before the next item is read, so the items after it (Apple Health's routes) find what it held. See
[Apple Health](#sending-exportxml).

**Large CSV files are sent in parts too.** A source can mark CSV files with a header row that may be too
large for one request (`split_csv_paths`: the [Last.fm](#lastfm) scrobbles export, which for a long history is
tens of megabytes). The page cuts such a file, without parsing it, at line ends outside quotes (so a quoted field
holding a line break stays whole) into parts of at most 1 MB (about 6,000 scrobbles, which a slow server
answers well inside a proxy's timeout), each the header line followed by whole rows in file
order, line ends as written, and sends part _k_ as `<path>#<k>`, the number zero-padded to five digits
(`scrobbles.csv#00001`). A file no larger than a part is sent whole as `<path>`. `check` is asked about `<path>`;
the server classifies a part as the file it came from and processes each part on its own.

**Large activity files are read outside the server's main thread.** A FIT, GPX or TCX file over 512 kB, or a
gzipped one of any size, is read in a separate thread, one file at a time, so the server keeps answering
meanwhile. A file that takes over a minute, or more memory than that thread may use, is given up on and
fails with `took too long or too much memory to read`. Very large files still hold the server up briefly
when their result is handed back, and reading them this way needs more memory than before: in
measurements the server used 1.5 to 3.3 GB while reading a file at the 64 MiB limit.

**Which files** a source reads is part of its entry in `archiveImportSources`: regular expressions over
the paths inside the archive (`/` as separator, matched case-insensitively) for its **index** files
(e.g. Strava's `activities.csv`) and its **item** files (the activity files), and for ZIP entries that
are themselves ZIPs to open. The page and the server read the same list; `GET /archive-imports/sources`
serves it to other clients.

**A run** is one import:

1. `POST /archive-imports` starts it. A run of the same source still open is abandoned, unless a
   [Dropbox](./dropbox.md), [Nextcloud](./nextcloud.md) or [Wahoo](./wahoo.md) sync opened it: their runs abandon only their own kind.
2. The index files are sent first (`POST /archive-imports/{id}/files`). The server records every entry
   the index lists as an item with the outcome `indexed`.
3. `POST /archive-imports/{id}/check` with the paths of the item files (up to 2000 per call) answers
   which of them are needed: those listed in the index and not in Aurboda yet, and those the source can
   improve (Strava activities stored [without their file](#activities-without-their-file) or with only a
   [coarse route](#coarse-routes)). Other items already in Aurboda are recorded as duplicates right away,
   so their files are never sent; Garmin also settles the files an earlier import found
   [no activity in](#which-activity-a-file-is) the same way they were then.
4. The needed files are sent one by one (the page sends three at a time).
5. `POST /archive-imports/{id}/complete` settles the index entries no file settled, as the source says
   (Strava imports them from its list alone; Garmin settles them without creating anything). One call
   settles at most 200 of them (`ARCHIVE_IMPORT_COMPLETE_BATCH`), so a request stays short: while more
   remain, the run stays `open` and its `counts.indexed` is above 0, and complete is called again until
   the run is `completed`. The page does so by itself, and stops with an error if a call settles nothing.

A request that gets no answer, or a 408, 429, 502, 503 or 504 (a proxy that gave up waiting, or a busy
server), is sent again after 5, 15 and 45 seconds before it counts as failed; the page says `Retrying…` while
it waits. Sending a file again is safe: whatever the first request already stored is found as already there. A
file the server has not finished within 25 seconds is answered 503 with `Retry-After: 5` (`Still importing
this file: …`) while the work goes on; sending the same file again joins that work rather than starting it
again, and answers its outcome once it is done (an outcome nobody asked for is kept ten minutes). The
server inflates and imports one file per account at a time, so a file sent alongside others waits its turn, and is
answered the same 503 when that takes longer. At most 8 files per account (`MAX_ARCHIVE_FILES_IN_TURN`) wait or run
at once; one more is not queued but answered that 503 right away, to be sent again. The page
waits as told and sends it again, saying `Aurboda is still importing a large file`, for up to 30 minutes per
file before it falls back to the retries above; those waits use none of them. The join is per server process,
and is keyed by the run and the file's path, not its content: the same path sent with other bytes while the
first is still being imported, or within the ten minutes its outcome is kept, is answered with the first one's
outcome. A file still being imported when the page gives up can also finish after the run was completed. A
complete whose answer was lost may still have completed the run, so that its repeat answers 409 (the run is no
longer open): the page then reads the run (`GET /archive-imports/{id}`) and shows its result when it is
completed, and the error only when it is not.

An index file that fails (the request, or an outcome of `failed`) stops the page's import with
`Could not read <path>: <message>`: without the index there is nothing to check the item files against.

Each item ends with one outcome: `imported`, `updated` (already in Aurboda, and the file added to it,
e.g. a full-resolution route), `duplicate` (already in Aurboda, not touched), `skipped` (with the
reason) or `failed` (with the error). A run keeps its counts, the warnings about the archive as a whole
(for instance a column not found), and every item with its message, which the page lists for the
updated, skipped and failed ones.

**Transport.** A file is gzipped before it is base64-encoded unless it is gzip already (the page uses
the browser's `CompressionStream`); the request then says `encoding: "gzip"` and the server inflates
it, refusing more than 64 MiB (`MAX_ACTIVITY_FILE_BYTES`) with a 400. The base64 may be at most 9,500,000 characters, which keeps a request
under the REST API's 10 MB body limit; the page counts a file over that as skipped (`Too large`)
without sending it. Over MCP a request is limited to 4 MB.

**Dedupe.** An imported item gets the same identity as the service's API sync gives it, so an
activity synced through the API before is a duplicate, and one you deleted in Aurboda is skipped
("Deleted in Aurboda") rather than brought back. Overlaps with other sources (the same run from
Garmin and from Strava) are handled as for any two sources, by marking the lesser one superseded.

An export that mirrors data Aurboda gets from elsewhere (Google Fit holds copies of what Oura, Garmin,
Strava and others wrote to it) also skips what is already in Aurboda **from any source**, with three
shared rules in `apps/backend/src/services/archive-imports/dedupe.ts` and the database functions it uses
(the [Google](#google), [Polar Flow](#polar-flow), [Withings](#withings), [Apple Health](#apple-health) and
[activity files](#activity-files) imports use them; Strava and Garmin keep the rule above):

- **Time series** (`insertTimeSeriesSkippingEqual`): a point is not written when a live point of the same
  metric from another source lies within a second of it and its value is at most 0.5 (or 0.5 %) away. Of
  the import's own source the first point at a time wins: one that source already has at that time (live, or
  deleted here) is not written whatever its value, since several streams of one source (Google Fit's Polar,
  Polar Health Platform and Health Sync streams, for one) can disagree about the same second. So running an
  import again writes nothing. Both count as already there.
- **Activities** (`findEquivalentActivity`): an activity is a duplicate (`Already in Aurboda from <source>`)
  when a live activity of any source starts and ends within a minute of it, with the same type, or one of
  the two a generic workout (`other_workout`, `exercise`) and the other a workout; a sleep only matches a
  sleep.
- **Steps, distance and floors** (`writeCumulativeImport`): these count only from trusted sources
  (`cumulativeSources`), as daily totals. An import writes them only for the calendar days (in your
  timezone) no other trusted source (Health Connect's and Health Bridge's daily totals, Aurboda's own) has data on, so a day is
  never counted twice. Between the import sources the order is Google Health, then Polar, then Withings, then
  Apple Health, then Google Fit, whichever arrives first: an import takes a day over from a source after it
  (whose points of the day are soft-deleted), and leaves a day a source before it has. Google Health (Fitbit
  history) comes first; Polar's and Withings' own device counts beat Google Fit's merged steps, which hold
  copies of what Polar Flow and the Withings app synced there; Apple Health's are an iPhone's and Apple Watch's
  own counts, but hold copies of what other apps wrote to it, so it comes after the device makers' imports.
  Writes of these metrics run one at a time, so files sent together cannot both take a day. An import whose
  file holds a whole day (`replace_own_days`, Polar's and Withings') also replaces its own points of that day
  at other times, so
  a day imported again under another timezone is not counted twice. The rule also holds afterwards: a daily total from Health Connect or from
  [Health Bridge](./health-bridge.md#daily-totals) that arrives for a day an import wrote retires the import's points
  of that metric and day (soft-deleted). The daily readers (goal progress,
  goal history, the daily summary) take the daily-total sources' value for a day when there is one, else the
  sum of the import sources' live per-minute points (`dailyTotalCumulativeSources`,
  `importCumulativeSources`).

**Again and again.** Sending a file a second time within a run answers its first outcome without
importing it twice. A cancelled import leaves its run open; starting again abandons it, and the new
run finds what the first one imported as duplicates, so it picks up where the first stopped. A run also
asks again for the files an earlier run did not get (a request that still failed after its retries):
what they hold is not in Aurboda yet, apart from a Strava activity, which complete imported from
`activities.csv` meanwhile and which the later run [completes with its file](#activities-without-their-file).
The page says so under a finished run in which something failed: `Choose the same archive again to retry
what failed.`

## Strava

### Getting the archive

1. On strava.com, open **Settings → My Account**.
2. Under **Download or Delete Your Account**, choose **Get Started**, then **Request Your Archive**.
3. Strava emails a link to a ZIP file, usually within a few hours.
4. In Aurboda, open **Data sources → Import history → Strava** and choose the ZIP file.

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
is not in the archive or did not arrive, with the message `Imported from activities.csv without its file;
choose the archive again to add it`. Not imported: descriptions, private notes, gear, photos and segments.

### Activities without their file

A live activity with no full-resolution track whose samples were never read (imported from the list
alone, as above, or synced through the API without its streams) is not a duplicate either: check asks
for its file, and importing it writes all of the file's samples onto the activity as it is stored (the
time series, and where the file has positions the full-resolution track and the locations, with times
counted from the stored start) without touching the activity itself. The outcome is `updated`, `Samples
added from its file in the archive` (or `Route updated to full resolution from the archive` when it also
replaced a [coarse route](#coarse-routes)). A file with no samples is a `duplicate`, `The file has no
samples either`, and one that holds no activity is skipped, `No activity in <path>`, as when the activity
is imported anew.

Either way the activity is then marked as read (`data.detail_synced`, as the Garmin sync marks the activities
whose detail it fetched), so no later run asks for that file again; an activity imported with its file is
marked the same way. An activity stored before that mark counts as read when Strava time series lie inside
its window.

### Coarse routes

Activities synced through the API before activity tracks existed got their track later from the
activity's summary polyline: the shape only, simplified, and stored with `full_resolution = false` (see
[Strava](./strava.md)). Importing the archive, or running it again, upgrades them. A live activity whose
best track (of any source) is such an outline is not a duplicate: check asks for its file, and importing
it writes the file's samples onto the activity as it is stored (the full-resolution track, the time
series and the locations, with times counted from the stored start) without touching the activity
itself: title, type, times and values stay. The outcome is `updated`, `Route updated to full resolution
from the archive`. A file whose positions make no line (none, or a single one) leaves the route as it was,
as a `duplicate` with `The file has no route either`, unless the activity had no samples, which the file
then [adds](#activities-without-their-file). Either way the activity is then marked `route_checked` in its
`data`, so no later run asks for that file again: the archive holds one file per activity, so no later file
could make the route.
Activities with a full-resolution track, or with no track at all (indoor sessions) and their samples, stay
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
4. In Aurboda, open **Data sources → Import history → Garmin Connect** and choose the ZIP file as downloaded,
   unopened.

### What is read

Paths are matched case-insensitively wherever they are in the archive (usually under `DI_CONNECT/`):

- `DI-Connect-Fitness/*summarizedActivities*.json`, one or more: the activity list (the index). Of each
  activity only `activityId`, `name`, `activityType` (its typeKey, e.g. `running`), `startTimeGmt` (else
  `beginTimestamp`, epoch ms) and `duration` (milliseconds) are read. Distances, speeds and calories are
  not: their units in the export are not verified. The list may be wrapped
  (`[{ "summarizedActivitiesExport": [...] }]`) or bare.
- `DI-Connect-Uploaded-Files/*.zip`: ZIPs of the original recordings, opened in the browser. The `.fit`,
  `.tcx` and `.gpx` files inside are the item files. Most FIT files there are not activities:
  - **Monitoring files** (FIT file type `monitoringB`, also `monitoringA` and `monitoringDaily`) hold the
    watch's all-day recording. Read from them: heart rate of each `monitoring` message above 0 (one that
    carries only a 16-bit `timestamp16` is placed against the last full timestamp before it, as the FIT
    format defines), stress of each `stress_level` message at its `stressLevelTime` (a negative value is no
    data), and respiration rate and SpO2 of `respiration_rate` and `spo2_data` messages. They are stored as
    the Garmin sync stores them (`source: garmin`; `heart_rate`, `stress_level`, `respiratory_rate`, `spo2`),
    except on a calendar day (in the user's time zone) the Garmin sync has its own record of for that metric
    (the pull's `garmin-hr-<date>`, `garmin-stress-<date>`, `garmin-resp-<date>` or `garmin-spo2-<date>`, or
    a pushed summary of that day carrying its samples), whose curve is Garmin's own. Whether a day is covered
    is decided when the export is imported: when the export comes first and the Garmin sync reads the same day
    later, the archive's samples and Garmin's own stay side by side under `source: garmin`. No raw record is kept
    per monitoring file: the export stays the archive. The outcome is `imported` with
    `<n> heart rate and <m> stress samples imported` (and the other metrics found, then
    `, <k> already in Aurboda` for samples of covered days or already stored), `duplicate` with
    `Monitoring data already in Aurboda` when nothing was new, or `skipped` with `No monitoring samples in …`
    for one without any.
  - **Other FIT files** without an activity (settings, and the Garmin-internal file types of sleep, HRV and
    the like, which are not in the public FIT profile) are skipped with `No activity or monitoring data in …`.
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
activity already in Aurboda, or deleted here, is settled right away and not sent. So is a file an earlier
Garmin import read as a monitoring file (`… samples imported`, `Monitoring data already in Aurboda` or
`No monitoring samples in …`) or found neither activity nor monitoring data in
(`No activity or monitoring data in …`), when that import completed and is the latest completed one to have
the file: it is settled as a `duplicate` (`Its monitoring data was read by an earlier import`) or as
`skipped` (`Read by an earlier import, which found no activity or monitoring data in it`), so running the
import again sends only the files that can be activities. An import from before monitoring files were read
recorded them all as `No activity in …`, which settles nothing: those files are sent once more. Only the path ties the file to the
earlier one; a newer export of the same account names its files the same way, so that is taken to be the
same file. Every other file, and every sleep and daily summary file, is sent.

### What is imported

- **A listed activity with its file** becomes a Garmin activity exactly as the [API sync](./garmin.md)
  stores it (`source: garmin`, `external_id: garmin-activity-<activityId>`), through the same processing
  (which also adopts a Health Connect copy of the same session): the list's name and typeKey (without one,
  the FIT sport and sub sport mapped to a Garmin typeKey), resolved to an activity type as the sync
  [resolves it](./garmin.md#activity-type-mapping) (`casual_walking`, for one, is `walking`), the file's
  start and duration, and the distance, heart rate, calories and elevation gain of the FIT session. From a
  FIT file also its detail, written as the [FIT path](./garmin.md#activity-detail-from-the-fit-file) of the
  sync writes it: per-second samples, locations, the GPS track and strength sets. The activity is then
  marked as having its detail, so the sync does not fetch it again. A TCX or GPX file gives the activity
  without per-sample detail.
- **A file the list does not name** has no Garmin activity id. It is a duplicate when a Garmin activity
  starts within two minutes of it. Otherwise it is stored as a Garmin activity of its own, keyed
  `garmin-file-<serial>-<created>` from the FIT file id (`garmin-file-<start>` for TCX and GPX, in epoch
  seconds), without a `garmin_activity_id`, so the sync never asks Garmin for it. The raw record of its FIT
  file (`garmin_activity_fit`) is keyed the same way, not `garmin-activity-fit-<id>`, whose ids a stand-in
  could share with a real Garmin activity; one imported before keeps its `garmin-activity-fit-<start>`.
- **A listed activity without a file** is a duplicate when in Aurboda (skipped when deleted here). Otherwise
  it is created from the list through the same processing, under the same `garmin-activity-<activityId>`:
  its name, typeKey, start and an end of start + `duration`, and nothing else (no distance, calories, heart
  rate or elevation, whose units in the list are unverified). It is not marked as having its detail, so a
  connected Garmin sync can still fetch the detail by its id. The outcome is `imported`,
  `Created from the export's list (no original file)`. An entry without a start or a positive duration is
  skipped (`No original file in the export, and the list has no start or duration`).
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

HRV, body battery (not in the public FIT profile), steps per minute and intensity from the monitoring files
(daily steps come from the `UDSFile` days), the Garmin-internal FIT files (sleep, HRV and the like),
training readiness, VO2 max, hydration, weight and golf.

### Verified against a real export

Garmin documents none of the export, so the import was checked against a real one, an export of about 1,100
activities from 2018 to 2026:

- `summarizedActivities` is `[{ "summarizedActivitiesExport": [...] }]`, split over several files.
  `activityId` is a number, `activityType` a typeKey string, `startTimeGmt` epoch ms (a float) and
  `beginTimestamp` epoch ms. `duration` is in milliseconds.
- The `UploadedFiles_*.zip` FIT files are named `<account>_<number>.fit`, and no number is an activity id.
  Every activity FIT matched a listed activity by start time within 60 seconds, and every listed activity
  had its FIT.
- The other FIT files are not activities: most are monitoring files (file type `monitoringB`), the rest
  Garmin-internal file types (41, 44, 49 and 68) not in the public FIT profile.
- `sleepData` and `UDSFile` fields are as read above.

Still unverified: the units of `distance` (absent on indoor activities) and `calories` in the list, which
are therefore not read, and the reading of the monitoring files, which follows the FIT profile and has not
yet been run on a real export. Anything unrecognised shows up as a warning on the run (list records without
an `activityId`) or as a skipped item whose message names the keys found.

## Google

Google Takeout exports two halves of health history: **Google Fit** (sessions and raw data streams from
every app that wrote to it) and **Google Health** (the Fitbit data, as CSV). Both are read from one export.

### Getting the export

1. Open [takeout.google.com](https://takeout.google.com) and sign in.
2. Choose **Deselect all**, then select **Fit** and **Google Health**.
3. Choose **Next step**. As file type pick **.tgz** (recommended: one file, up to 50 GB); .zip works too.
4. Choose **Create export**. Google emails you when it is ready, often within hours.
5. In Aurboda, open **Data sources → Import history → Google (Fit and Health)** and choose the downloaded file.

An export is large (hundreds of megabytes packed, gigabytes unpacked), mostly files nothing is done with.
Large files of `Fit/All Data/` (up to a gigabyte each) are sent in parts (`<path>#<k>`), each part a slice
of the file's data points; each part is an item of its own.

### What is read

Paths are matched case-insensitively wherever they are in the archive (usually under `Takeout/`).

**Google Health** (`Google Health/`). CSV files with a header, times in UTC (`2015-09-09T00:00:03Z`), and a
`data source` column naming the device, which is not kept.

- The index: `Health Fitness Data_GoogleData/UserSleeps_*.csv`, `UserSleepStages_*.csv`,
  `UserSleepScores_*.csv` and `UserExercises_*.csv`. A sleep's record, its stages and its score come from
  different files and are merged by `sleep_id` in whatever order they arrive; an exercise is one row.
- The items, under `Physical Activity_GoogleData/`:

  | Folder                      | Column                                                    | Stored as                                     |
  | --------------------------- | --------------------------------------------------------- | --------------------------------------------- |
  | `Heart Rate/`               | `beats per minute`                                        | `heart_rate`                                  |
  | `Steps/`                    | `steps`                                                   | `steps` (per-minute counts)                   |
  | `Distance/`                 | `distance`                                                | `distance` (metres)                           |
  | `Floors/`                   | `floors`                                                  | `floors_climbed`                              |
  | `Gps Location/`             | `latitude`, `longitude`, `altitude`                       | locations                                     |
  | `Daily Resting Heart Rate/` | `beats per minute`                                        | `resting_heart_rate`, at noon UTC of its date |
  | `Heart Rate Variability/`   | `root mean square of successive differences milliseconds` | `hrv_rmssd`                                   |
  | `Daily Respiratory Rate/`   | `breaths per minute`                                      | `respiratory_rate`, at noon UTC of its date   |
  | `Weight/`                   | `weight grams`                                            | `weight` in kg                                |

  A row whose time or value is missing or unreadable, or whose value is 0 or less (no reading), is left out.

**Google Fit** (`Fit/`).

- `All Sessions/*.json`, one session per file: `fitnessActivity`, `startTime`, `endTime`, `name`,
  `description`, `application.packageName` (the app that wrote it), the `aggregate` totals (calories,
  distance, steps) and, for a sleep, its `segment`s.
- `All Data/*.json`, a stream per file (`{ "Data Source": …, "Data Points": [ … ] }`), of these:
  `raw_com.google.heart_rate.bpm_*` (heart rate), `raw_com.google.location.sample_*` and
  `derived_com.google.location.sample_com.google.android.apps.fitness_app_location` (locations:
  latitude, longitude, accuracy, altitude), `derived_com.google.step_count.delta_…merge_step_deltas` and
  `derived_com.google.distance.delta_…merge_distance_delta` (Google Fit's merged steps and distance), and
  `raw_com.google.weight_*`. A point's time is its `startTimeNanos`.

### What is imported

Google Health is stored as source `google_health`, Google Fit as `google_fit`, with the
[cross-source rules](#how-it-works) above:

- **Sleeps** (at complete): a `sleep` activity, `external_id: google-health-sleep-<sleep_id>`, from
  `sleep_start` to `sleep_end`, with `minutes_asleep`, `minutes_awake`, `sleep_type` (CLASSIC or STAGES),
  `data_source` and its stages in the Health Connect shape the hypnogram reads (`LIGHT` 4, `DEEP` 5, `REM` 6,
  `ASLEEP` 2, `AWAKE`/`RESTLESS` 1). A score with an `overall_score` (not -1) becomes a `sleep_score` point at
  its `score_time`. Stages or a score without a sleep record are skipped (`No sleep record for these stages`).
- **Exercises** (at complete): an activity, `external_id: google-health-exercise-<exercise_id>`, typed by
  `activity_name` (Yoga, Walk, Run, Treadmill Run, Bike, Spinning, Weights, Swim, Hike, Elliptical; Sport,
  Workout and anything else as `other_workout`), titled by its name, with the totals it has (`calories`,
  `steps`, `distance` in metres, `average_hr`, `max_hr`) and its `log_type`. The tracker's totals are read,
  else those logged by hand. The Google Health locations recorded during it become its GPS track.
- **Heart rate, HRV, resting heart rate, respiratory rate, weight** and **locations**: as points, leaving out
  those another source already has.
- **Steps, distance and floors**: only for days no other trusted source covers, Google Health over Google Fit.
- **Google Fit sessions**: an activity, `external_id: google-fit-session-<start in epoch ms>-<fitnessActivity>`,
  typed by `fitnessActivity` (walking, running, biking, hiking, yoga, dancing, gymnastics, pilates,
  strength_training and weightlifting as they are; `running.treadmill` as `running_treadmill`,
  `walking.treadmill` as `walking`, `swimming` and `swimming.pool` as `swimming_pool`, `meditation` and
  `guided_breathing` as `meditation`, `sleep` as `sleep`, anything else as `other_workout`), titled by its
  `name`, with `origin_app`, `calories`, `distance`, `steps` and `description`. A sleep session gets its stages
  from its segments (`sleep` 2, `sleep.awake` 1, `sleep.light` 4, `sleep.deep` 5, `sleep.rem` 6). An awake
  period on its own (`sleep.awake`) is skipped. Many sessions are copies of what Aurboda syncs directly (Oura,
  Garmin, Strava, Aurboda's own app): those are duplicates, `Already in Aurboda from <source>`. A workout (not a
  sleep or meditation) gets the Google Fit locations stored in its span as its GPS track, whichever of the
  session and its locations arrives first; see the streams below.
- **Google Fit streams**: heart rate, locations and weight as points; steps and distance by the daily rule.
  After a location file (or part), the Google Fit workouts in its time range whose track lacks some of the
  Google Fit locations now stored in their span (and that have no full-resolution track of another source) get
  their track rebuilt from all of them, so a session imported before its locations gets one, and locations
  spread over several files all end up in it. At most 200 per file, so a request stays short; the message says
  so when more were left (`… activity tracks written (at most 200 per file: …)`). Rebuilds run one at a time,
  so files sent together cannot leave a track with fewer points than are stored.

A data file is one item, with the message `<n> <what> imported, <m> already in Aurboda`; it is a duplicate
when nothing in it was new, and skipped (with the header it has, or the types of data it holds) when nothing
in it could be read. Every file the import reads is sent (check has no ids to look up); one sent again in the
same run answers its first outcome.

### Not imported

From Google Health: calories, heart rate zones, active minutes, activity level, sedentary periods, live pace,
micro stillness, daily HRV summaries, respiratory rate sleep summaries, altitude and glucose (estimates,
derived values or empty). From Google Fit: the TCX files of `Activities/` (two-minute-coarse copies of the
sessions), `Daily activity metrics/` (Google's merge of every source), and the speed, power, calories and
sleep segment streams.

## Polar Flow

### Getting the export

1. Sign in at [account.polar.com](https://account.polar.com).
2. Open **Download your data** (in the menu, or further down the page) and choose **Download**.
3. Polar emails you when the ZIP file is ready, which can take a while. Download it within two weeks.
4. In Aurboda, open **Data sources → Import history → Polar Flow** and choose the ZIP file.

The ZIP is flat: every file is at its root (a ZIP re-packed into a folder works too).

### What is read

- `sleep_result_<user id>-<uuid>.json` (the index): every night in one list. Of each night its `night` date,
  the hypnogram's `sleepStart` and `sleepEnd` (with their offset), its `sleepStateChanges` (a state and an ISO
  8601 offset from the start, e.g. `PT4M30S`), `rating`, `deviceId` and `batteryRanOut`, and of its
  evaluation `sleepType`, `asleepDuration`, `efficiencyPercent`, `continuityIndex` and the count of
  interruptions. A night without a start and end is left out, and the message counts it.
- `training-session_<start>_<session id>-<uuid>.json`, one session per file: `startTime`, `durationMillis`
  (else `stopTime`), `timezoneOffsetMinutes`, `name`, `sport.id`, `distanceMeters`, `calories`, `hrAvg`,
  `hrMax`, `feeling`, `note`, `product.modelName` and `trainingLoadReport.cardioLoad`, and of each exercise its
  start, `pauseTimes`, ascent and descent, running index, speed and cadence statistics, its per-second
  `samples` (heart rate, speed, cadence, altitude) and its `routes.route` (waypoints with latitude, longitude,
  altitude and the milliseconds since the route's start).
- `activity-<YYYY-MM-DD>-<uuid>.json`, one calendar day each: its per-minute `samples.steps`
  (`{ localTime, value }`).
- `calendar-items-<user id>-<uuid>.json`: its `weights` (`{ weight, date }`, kg).
- `fitness-test-results-…json`: the `ownIndex` of `fitnessTestResult` (VO2max) and its `startTime`.

**Times.** A session's and a fitness test's times are the wall time where they were recorded, without a zone:
UTC is the local time minus `timezoneOffsetMinutes` (an exercise's own offset for its times, else the
session's). A session's `durationMillis`, its samples and its waypoints' `elapsedMillis` count active time
only: a paused session's `stopTime` is later than its start plus its duration by its pauses. So sample _i_ of
an exercise is at active time _i_ times the stream's `intervalMillis` from the exercise's start, and a waypoint
at active time the route's `startTime` less the exercise's start plus its `elapsedMillis` (left out of the
first waypoint: 0). Active time becomes wall time by adding every pause (`pauseTimes`, local wall times) that
began at or before it, a pause beginning at the active time its wall start less the exercise's start and the
pauses before it. A value of `"NaN"` is no sample. A day's steps are at their `localTime` on its date in your
timezone; a `localTime` earlier than the one before has passed midnight and is on the next day (a day's list
often ends with the next midnight). Some days (seen in 2019) have no `localTime` on any sample: when there
are 1439 to 1441 of them, a day's minutes, sample _i_ is minute _i_ from local midnight (1440 the next
midnight), as on the timed days, whose lists of 1439 lack 23:59. On the switch to summer time a minute of the
hour that does not exist falls on the hour after, and adds to its minute there.

### What is imported

Everything is stored as source `polar`, with the [cross-source rules](#how-it-works) above:

- **Training sessions**: an activity, `external_id: polar-training-session-<id>`, from the session's start
  for its duration and its pauses. The type comes from the sport id (Polar's sport list mapped to the Aurboda exercise types:
  running, cycling, walking, strength training, yoga, dancing, swimming and so on; an unknown or missing sport
  is `other_workout`), the title is the session's name, else the sport's English name, else "Workout". Its
  `data`: `polar_session_id`, `sport_id`, `distance` (m), `calories`, `average_hr`, `max_hr`,
  `average_speed` and `max_speed` (m/s), `average_cadence`, `elevation_gain`, `elevation_loss`,
  `running_index`, `training_load` (cardio load), `device`, `notes` and `feeling`, named as the Strava sync
  names them where both have a value (the speed, cadence and running index only for a session of one
  exercise). Its samples become time series: `heart_rate` (bpm) and `cadence` (rpm) without zeros, `speed` (m/s,
  from km/h), `elevation` (m, without any altitude of exactly 0, which a stream holds before its first fix and
  wherever it loses it). Its route becomes locations, one a minute, which take
  [precedence](./data-sources.md#gps-precedence) over passive tracking in the session's span, and the
  session's full-resolution GPS track. Samples and waypoints more than a minute before the session's start or
  after its end are left out (a session can hold samples well past its duration). A session Aurboda has from
  another source (a Strava or Google Fit copy of it: same type, start and end within a minute) is a duplicate,
  `Already in Aurboda from <source>`, and nothing of it is written. The samples and locations are written
  before the activity, and the track after it: a file that fails on the way leaves no activity, so sending it
  again imports it whole. The message says what was written, e.g.
  `Running imported; 2976 heart rate samples, 49 locations`.
- **Daily steps**: each minute with steps as a `steps` point, by the daily rule: Polar wins a day over Google
  Fit and leaves one Google Health or a daily-total source has. A day without step samples (some have only
  METs) is skipped (`No step samples`), as is one whose samples carry no `localTime` and are not a day's
  minutes (`No step samples with a time`); samples without a time on any other day are left out, and the
  message says how many. A file holds its day whole, so importing it replaces Polar's steps of that day: a
  day imported again after you changed your timezone has its earlier points (at other times) soft-deleted
  rather than counted beside the new ones.
- **Sleeps** (at complete): a `sleep` activity, `external_id: polar-sleep-<night>`, from the hypnogram's start
  to its end, with `sleep_type`, `asleep_seconds`, `efficiency_percent`, `continuity_index`, `interruptions`,
  `rating`, `device_id`, `battery_ran_out` and its stages in the Health Connect shape the hypnogram reads. Each
  state lasts until the next change, the last until the end. Sleep Plus (`sleepType: SLEEP_PLUS`, the older
  devices) tells only awake from asleep and calls asleep `NONREM3`: there `WAKE` is awake (1) and every other
  state asleep (2), not deep sleep. Otherwise (Sleep Plus Stages) `NONREM1` and `NONREM2` are light (4),
  `NONREM3` deep (5), `REM` REM (6), `WAKE` awake (1) and any other state asleep (2).
- **Weights**: `weight` points at 12:00 UTC of their date, so a change of timezone does not move them.
- **Fitness tests**: the VO2max (`ownIndex`) as a `vo2_max` point at the test's start.

Check reads the session id from a training session's file name: a session already in Aurboda, or deleted
here, is settled without sending its file. Every other file is sent; one sent again in the same run answers
its first outcome. A file that cannot be read fails on its own, not the run.

### Not imported

Laps, heart rate zones, swimming phases, the cumulative distance stream, strength training results, training
targets and favourites, sport profiles, planned routes, the daily METs, calories, distance and activity
summaries, devices, the account and profile picture. The export this import was built from holds no Nightly
Recharge, HRV or Sleep Plus Stages: their sleep stage names are mapped above, but no other file of newer
devices is read.

## Withings

Connecting Withings on its page syncs the same measurements continuously; see [Withings](./withings.md). The
export adds what the API sync does not read (sleep, steps, distance and raw heart rate), and both write source
`withings`, so overlapping points are not doubled.

### Getting the export

1. In the Withings app (Health Mate), open **Settings** and choose **Download your data**.
2. Withings prepares a ZIP file of CSV files. Download it when it is ready.
3. In Aurboda, open **Data sources → Import history → Withings** and choose the ZIP file.

### What is read

Files are matched by name, case-insensitively, at the root of the ZIP or in a folder:

| File                                              | Columns read                                                                | Stored as                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `weight.csv`                                      | `Date`, `Weight`, `Fat mass` (or `Fat ratio (%)`), `Bone mass`, `Hydration` | `weight`, `body_fat` (the fat mass over the weight, in percent), `bone_mass`, `body_water_mass` |
| `bp.csv`                                          | `Date`, `Systolic`, `Diastolic`, `Heart rate`                               | `blood_pressure_systolic`, `blood_pressure_diastolic`, `heart_rate`                             |
| `temperature.csv`, `body_temperature.csv`         | `Date` and the temperature                                                  | `body_temperature` (°C)                                                                         |
| `*spo2*.csv`                                      | `Date` and the value, or a raw series                                       | `spo2` (a value over 100 is left out)                                                           |
| `raw_*_hr.csv` (e.g. `raw_hr_hr.csv`)             | a raw series                                                                | `heart_rate`                                                                                    |
| `sleep.csv`                                       | `from`, `to` and the night's totals, see below                              | a sleep                                                                                         |
| `aggregates_steps.csv`, `aggregates_distance.csv` | `date`, `value`                                                             | `steps`, `distance` (m): one total a day                                                        |

Columns are found by their header names, in any order, and other columns are left alone. A file may be
separated by commas, semicolons (with decimal commas) or tabs, quoted or not, with or without a byte order mark.
A file of one measure whose value column has another name is read when that is its only column besides the date
(and `Comments`). A **raw series** has `start`, `duration` and `value`, the last two lists (`[60,60]`,
`[72,74]`): value _i_ is at the start plus the durations (in seconds) before it, one duration serving all when
the list has one.

**Units** come from the header: `(kg)`, `(lb)`, `(lbs)` and `(g)` for masses (converted to kg), `(°C)` and
`(°F)` for temperature (°F converted), `(s)` and `(min)` for the sleep durations, `(m)`, `(km)` and `(mi)` for
distance; a column without a unit is in kg, °C, seconds or metres. A column of another unit is not read, and the
item's message names it. A value of 0 or less is no reading.

**Times.** A time with an offset (`2023-01-05T07:45:12+01:00`) or `Z` is that instant, as are epoch seconds; one
without (`2023-01-05 07:45:12`) is the wall time in your timezone (the device timezone of your settings). A day
total's date is that calendar day in your timezone.

### What is imported

Everything is stored as source `withings`, with the [cross-source rules](#how-it-works) above:

- **Measurements** as points, leaving out those another source already has at that time and value (the Withings
  app writes to Health Connect too). Muscle mass is not stored: Aurboda has no metric for it.
- **Steps and distance**: each day's total at local midnight of its date, by the daily rule: Withings takes a
  day over from Google Fit and leaves one that Google Health, Polar or a daily-total source has. A file holds each
  of its days whole, so a day imported again under another timezone replaces the total imported before.
- **Sleep**: each row of `sleep.csv` becomes a `sleep` activity, `external_id: withings-sleep-<start>` (the start
  in ISO 8601 UTC), from `from` to `to`, titled Sleep. Its `data` holds `light_sleep_seconds`,
  `deep_sleep_seconds`, `rem_sleep_seconds` and `awake_seconds` (named as Garmin's sleeps name them),
  `total_sleep_duration` (light, deep and REM together), `wake_up_count`, `sleep_latency_seconds`
  (`Duration to sleep`), `wake_up_latency_seconds` (`Duration to wake up`), `snoring_seconds`,
  `snoring_episodes`, `average_hr`, `min_hr` and `max_hr` (`Heart rate (min)`, `Heart rate (max)`), each when
  the row has it. The export has the night's totals only, so there is no hypnogram. A night Aurboda has already
  (this import's, or a sleep of any source starting and ending within a minute of it, such as the copy in
  Health Connect) is counted as already there; one deleted here stays deleted. A row without a readable `from`
  and `to`, or ending before it starts, is left out.

There is no index: each file is one item, keyed on its path, and every file is sent. Its message counts each
kind of data, `<n> <what> imported, <m> already in Aurboda`, and notes what was left out (rows whose time
or date could not be read, a column of an unknown unit). It is a duplicate when nothing in it was new, and skipped, with the
header it has, when it holds no column the import reads. A file sent again in the same run answers its first
outcome.

### Not imported

Muscle mass, height, activities and workouts (`activities.csv`), the interval files of steps, distance,
calories and elevation (`raw_tracker_*`: the daily totals are read instead, and both would count a day twice),
calories, ECG (`signal.csv`), sleep states and skin temperature. A file over the [transport](#how-it-works) limit
(a raw heart rate file of many years can be) is skipped as too large.

### Not yet verified

Withings does not document the export, and this import follows community descriptions of it: the file names,
the column names, the units (kg or lb) and whether times are local or UTC have not been checked against a real
export. What it does not recognise shows up as a skipped item naming the header it found, or as a note in the
item's message. To report a mismatch, open an issue on GitHub with the file's name, its header line (not its
data) and the item's message.

## Apple Health

The export brings the history Apple Health holds once. For continuous sync from an iPhone afterwards, pair it
with [Health Bridge](./health-bridge.md) from **Data sources → Apple Health (Health Bridge)**: the app uploads
what Apple Health gains, as the same source `apple_health`. The two do not store the same workout or night twice: a workout or sleep one of them
stored already is skipped by the other (see [Health Bridge](./health-bridge.md#with-the-apple-health-export)).

### Getting the export

1. On the iPhone, open the **Health** app and tap your picture or initials at the top right.
2. Tap **Export All Health Data**, then **Export**. Preparing it can take several minutes.
3. Save `export.zip` somewhere you can reach from the browser you use Aurboda in (Files, iCloud Drive, AirDrop
   to a computer).
4. In Aurboda, open **Data sources → Import history → Apple Health** and choose `export.zip`.

The ZIP holds one folder, `apple_health_export/`, with `export.xml` (everything the Health app holds),
`export_cda.xml` (the same as a clinical document, not read), `workout-routes/*.gpx` (one file per workout
route) and, depending on the phone, `electrocardiograms/` and `clinical-records/` (not read). A ZIP whose files
are at its root works too.

### Choosing the sources

Before anything is sent, the page reads `export.xml` once through and lists every app and device that
wrote to it (the `sourceName` of each record and workout: "Fredrik’s Apple Watch", "iPhone", "Oura", "Connect"
and so on), with how many entries each has, all ticked. Untick those whose data reaches Aurboda another way
already: a Garmin, Oura or Polar that also writes to Apple Health is better imported from its own source,
whose data is richer, and the cross-source rules then need not find the copies. The unticked sources'
records and workouts are left out of the parts. A night of sleep written by two sources (the Watch and a
sleep app) usually becomes two sleeps, so this is also the way to keep only one. An export with a single source goes straight to the import.

### Sending `export.xml`

`export.xml` is one document, often gigabytes, so the page streams it out of the ZIP and sends it in parts
(see [How it works](#how-it-works)): `apple_health_export/export.xml#00001`, `#00002` and so on, each
`<HealthData>…</HealthData>` holding whole `Record`, `Workout` and `ActivitySummary` elements in document
order. The declaration, the DTD, `ExportDate`, `Me` and `Correlation` (whose records are also at the top
level) are not sent. The routes are sent after every part is answered, since a route is matched to its
workout by time.

The server reads at most 32 MB of XML in one request (`MAX_XML_PART_BYTES`); a larger part fails with
`Too large to read at once`. A part is keyed on its name and a hash of its content, so a part sent again
in the same run answers its first outcome, and a part of another export of the same name is read anew.
Check answers every path as needed: nothing is known of a part before it arrives.

### What is imported

Everything is stored as source `apple_health`, with the [cross-source rules](#how-it-works) above. Times
carry their offset (`2025-06-01 09:00:00 +0200`); one without is read as UTC.

- **Measurements** (`Record` of a quantity type), at the sample's start, in Aurboda's units:

  | HealthKit type (`HKQuantityTypeIdentifier…`) | Metric                                             |
  | -------------------------------------------- | -------------------------------------------------- |
  | `HeartRate`, `RestingHeartRate`              | `heart_rate`, `resting_heart_rate` (bpm)           |
  | `HeartRateVariabilitySDNN`                   | `hrv_sdnn` (ms)                                    |
  | `RespiratoryRate`                            | `respiratory_rate` (breaths per minute)            |
  | `OxygenSaturation`                           | `spo2` (%, from HealthKit's fraction)              |
  | `BodyMass`, `LeanBodyMass`                   | `weight`, `lean_body_mass` (kg, from lb, oz or st) |
  | `BodyFatPercentage`                          | `body_fat` (%, from HealthKit's fraction)          |
  | `Height`                                     | `height` (m, from cm, ft or in)                    |
  | `BodyTemperature`                            | `body_temperature` (°C, from °F or K)              |
  | `BloodPressureSystolic`, `…Diastolic`        | `blood_pressure_systolic`, `…_diastolic` (mmHg)    |
  | `VO2Max`                                     | `vo2_max` (mL/kg/min)                              |
  | `StepCount`, `DistanceWalkingRunning`        | `steps`, `distance` (m), per minute, see below     |

  A value that is not positive, or in a unit not listed, is left out and counted in the message
  (`records without a usable time, value or unit`). HRV is SDNN, which Apple Watch measures, so it is a
  metric of its own rather than `hrv_rmssd`.

- **Steps and distance**: a sample covers an interval (a few minutes, from the phone and the watch each), so
  its count is spread over the minutes it covers, in proportion to each minute's share of it (one longer than
  a day, or of no length, at its start minute). Within a source the minutes add up; where several sources
  count the same minute (the iPhone in a pocket and the Watch on the wrist count the same steps) the largest
  one is kept, so a walk is not counted twice. The minutes are written by the daily rule above, between Polar
  and Google Fit. The largest count holds across the whole export too: a minute already stored from
  Apple Health keeps its count unless a part brings a larger one, so whichever order the parts arrive in, each
  minute ends at its largest device's count, and importing the same export again changes nothing. One limit
  remains: a device's samples of a single minute that fall in two parts count as the larger of the two shares,
  not their sum (at most one minute per device at each part boundary).
- **Workouts**: an activity, `external_id: apple-health-workout-<hash of source, type, start and end>`, typed
  from `workoutActivityType` (`HKWorkoutActivityTypeRunning` → `running`, `Cycling` → `biking`,
  `TraditionalStrengthTraining` → `weightlifting`, `HighIntensityIntervalTraining` →
  `high_intensity_interval_training` and so on;
  an indoor run, ride or row by `HKIndoorWorkout` as `running_treadmill`, `biking_stationary` or
  `rowing_machine`; a swim as `swimming_pool`, or `swimming_open_water` by `HKSwimmingLocationType`; an unknown
  type as `other_workout`), titled by its type in words ("Traditional strength training"). Its `data`:
  `distance` (m) and `calories` (kcal) from the workout's totals, else the sum of its `WorkoutStatistics`
  (multisport workouts included), `average_hr` and `max_hr` from its heart rate statistics, `elevation_gain`
  (m, `HKElevationAscended`), `indoor`, `workout_type` (the HealthKit name) and `source_name`. Each workout is
  an item of its own, `workout:<start>:<type>:<source>`. A workout whose `endDate` is missing or not after its
  `startDate` (Strava wrote its workouts so) ends at its start plus its `duration` (`min`, `s`, `h` or `hr`,
  at most a week); its `external_id` still hashes the export's own end, so importing the export again finds a
  row stored with no length and sets its end (outcome `updated`, `<title>: duration added from the export`). A workout the
  export lists twice (same start, end, type and source) is stored once, the copy counted as already in Aurboda;
  two that differ only in their end are both stored and share an item, which tells of the last.
- **Routes**: each `workout-routes/*.gpx` goes through the shared GPX parser and becomes the track of the
  Apple Health workout of a workout type that starts nearest the route, within 10 minutes of it, and overlaps
  it (a mindful session or sleep that starts nearer is passed over): its
  positions as locations, one a minute, which take [precedence](./data-sources.md#gps-precedence) over
  passive tracking in the workout's span, and its full-resolution GPS track. A route without such a workout is
  skipped (`No workout for this route`): its workout was left out, was not in the export, or is in Aurboda
  only from another source. A workout that has a track already makes the route a duplicate (`Route already in
Aurboda`).
- **Sleep** (at complete): the sleep samples (`HKCategoryTypeIdentifierSleepAnalysis`) of a source, with gaps
  of at most an hour between them, make one night: a `sleep` activity, `external_id:
apple-health-sleep-<hash of source and start>`, titled "Sleep", from the first sample's start to the last
  one's end, with `minutes_asleep`, `minutes_awake`, `source_name` and its stages in the Health Connect shape
  (`AsleepCore` light (4), `AsleepDeep` deep (5), `AsleepREM` REM (6), `Awake` awake (1), `Asleep` and
  `AsleepUnspecified` asleep (2)). A part lists the periods it holds as items (`sleep:<start>:<source>`), and
  complete joins those of a source that touch across parts into the night, so a night cut between two parts
  is one sleep. A night with only awake time is skipped (`Only awake time, no sleep`).
  Sleep from two sources overlaps: the iPhone's sleep schedule writes "Asleep" for the night and the Watch
  its staged sleep, and the two become two sleep activities unless they are recognised as the same night.
  Unticking one of them in the list of apps and devices (see [Choosing the sources](#choosing-the-sources))
  keeps only the other.
- **Time in bed** (at complete): `InBed` samples (the iPhone's Bedtime, the only sleep record of exports from
  before the Watch tracked sleep) are grouped per source the same way, listed as `in-bed:<start>:<source>`.
  One that overlaps a night stored as sleep with stages, of any source of the export or from an earlier
  import, is a duplicate (`Sleep stages of this night imported from <source>`). Otherwise it becomes a `sleep` activity titled
  "Sleep (time in bed)", with an `external_id` of `apple-health-sleep-` and a hash of source, start and
  `in_bed`, from the first sample's start to the last one's end, whose `data` holds only `source_name`: no
  stages and no `minutes_asleep`. The Sleep page and [sleep debt](./features/sleep.md) count such a night by
  its time in bed, as they do any sleep without stages, and no total sleep is shown for it. When a later
  import brings a night with stages that overlaps it, the time-in-bed activity is replaced: it is soft-deleted
  (`POST /activities/{id}/restore` brings it back, until an import brings the night with stages again), and
  the night's item says so (`Sleep imported; time in bed of <source> replaced`).
- **Mindful sessions** (`HKCategoryTypeIdentifierMindfulSession`): a `meditation` activity titled
  "Mindful session", `external_id: apple-health-mindful-<hash>`, each an item of its own.

A workout, mindful session or sleep Aurboda has already from any source is a duplicate (`Already in Aurboda
from <source>`, or `Already in Aurboda` for one of its own), and one deleted here is skipped (`Deleted in
Aurboda`). A part's message counts what it held, e.g. `4021 heart rate samples imported, 0 already in
Aurboda; 312 minutes of steps imported, 0 already in Aurboda; 2 workouts imported, 0 already in Aurboda;
3 sleep periods listed, stored at the end; 1 in-bed periods listed, stored at the end`, and names the types it
did not read with their counts (`not read: ActiveEnergyBurned (2810), BasalEnergyBurned (1400), …`). A part's
outcome is `imported` when it wrote something, else `updated` when it only set the end of workouts stored with
no length, else `duplicate` when what it held was in Aurboda already, else `imported` when it listed a
sleep or in-bed period (stored at complete), and `skipped` when it held nothing to import.

### Not imported

- **`ActivitySummary`** (the daily rings): its active energy, exercise minutes and stand hours have no
  daily metric in Aurboda.
- **Active and basal energy** (`ActiveEnergyBurned`, `BasalEnergyBurned`): Aurboda computes active calories
  from heart rate itself, and its `calories_basal` is a basal rate per day rather than Apple's per-interval
  samples.
- **Walking heart rate average**, flights climbed, walking speed and step length, audio exposure, stand
  time, and every other type not listed above, which the part's message names. Workout events (laps,
  pauses), electrocardiograms, clinical records and `export_cda.xml` are not read either.

## Oura

Oura's API needs an active Oura membership; the data export does not.

### Getting the export

1. Sign in to the Oura membership hub ([membership.ouraring.com](https://membership.ouraring.com)) in a browser.
2. Open the data export and request your data.
3. Oura emails you when the export is ready. Download it.
4. In Aurboda, open **Data sources → Import history → Oura** (the Oura Ring page links there too) and choose the ZIP
   file, or the JSON and CSV files in it, or drop them on the page.

### What is read

Every JSON and CSV file, loose or in a ZIP at any depth (what macOS adds to a ZIP is left out). There is no
index: check has nothing to look up before a file arrives, so every file is sent. A file is one item, keyed on
its path and content (`<path>@sha256:<16 hex digits>`), so a file sent again in the run answers its first
outcome.

A file's records are read as the [Oura API v2](https://cloud.ouraring.com/v2/docs) documents of its category:

- **JSON**: a list of documents, the API's page (`{ "data": [...] }`), or one object of lists keyed by
  category (`{ "sleep": [...], "daily_readiness": [...] }`).
- **CSV**: a header row of the API's field names, separated by `,` or `;` (whichever the header line has more
  of), with or without a byte order mark. A cell starting with `{` or `[` is read as JSON (`contributors`,
  `heart_rate`, …), a number as a number (in a `;` file `-0,2` too), and an empty cell, `null` or `None` as no
  value. `id`, names and the phase strings (`sleep_phase_5_min`, `movement_30_sec`) stay text.

The category comes from the file (or key) name, lower-cased with everything but letters and digits removed, a
trailing `s` allowed: `dailysleep`, `sleep` (also `sleepmodel`, `sleepperiod`), `dailyreadiness` (`readiness`),
`dailyresilience` (`resilience`), `dailycardiovascularage`, `dailyactivity`, `dailyspo2`, `dailystress`,
`workout`, `heartrate`, `session`, `enhancedtag` (`tag`). In a file with
another name each record is told by its fields: `bedtime_start` and `bedtime_end` make a sleep period,
`vascular_age` a cardiovascular age, `start_datetime` and `end_datetime` a session (a workout with `activity`),
a readiness contributor or `temperature_deviation` a readiness day, a sleep contributor a daily sleep score, and
so on. A record nothing tells is left out, and the message counts it.

**Times.** API timestamps carry their offset and are kept as written. One without (`2025-01-15T23:00:00`) is read
in your timezone (Settings).

### What is imported

Each record goes through the processing of the [Oura sync](./oura.md), so it is stored exactly as the sync stores
it, as source `oura`, with its raw record under the API's id:

| Category           | Stored as                                                                                             |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| Daily sleep        | `sleep_score` and the contributor scores                                                              |
| Sleep periods      | a sleep, nap or rest activity with its stages from `sleep_phase_5_min`, and its 5-minute `heart_rate` |
| Daily readiness    | `readiness_score`                                                                                     |
| Daily resilience   | `resilience_score`                                                                                    |
| Cardiovascular age | `cardiovascular_age`                                                                                  |
| Daily activity     | `activity_score`, and `steps` for days no other trusted source has (see [Oura: Steps](./oura.md))     |
| Daily SpO2         | `spo2` (the day's average)                                                                            |
| Daily stress       | `stress_high_sec` and `recovery_high_sec`                                                             |
| Workouts           | activities typed from Oura's `activity`, merged with the same workout from another source             |
| Heart rate         | `heart_rate` points, with no raw record                                                               |
| Sessions           | meditation activities with their heart rate and HRV                                                   |
| Enhanced tags      | activities, typed by your tag mappings as the sync types them                                         |

A record Aurboda has a raw record of (synced through the API, or imported before) is left as it is and counted as
already in Aurboda; a later sync updates an imported record as it would its own. A record without an `id` gets
`<category>-<day or start>`, so importing it again finds it, though a sync of the same day stores its own record
beside it. A record without the time it is keyed on (a day or timestamp, a sleep period's or session's start and
end, a tag's start) is left out and counted, and a score or contributor that is not a number (empty, `null`) is
left out of the record rather than written as a point. The message of a file says, per category,
`<n> <what> imported, <m> already in Aurboda`; it is a duplicate when nothing in it was new.

Heart rate samples have no raw record, so every sample is written each time (an upsert on its time, so a file
sent again changes nothing) and counted as imported.

**Large files.** A JSON file in the API's page shape is sent in parts of at most 4 MB (see
[How it works](#how-it-works)), each an item of its own. A CSV file or a JSON list is sent whole, and the page
skips one still over the request limit after gzip as too large.

### Not imported yet

Personal info, ring configuration, VO2 max, sleep time recommendations, rest mode periods and any other file
are skipped with the columns or keys they hold. Calories are not
computed after the import, as they are after a sync of sleep or sessions.

### Not yet verified

The export's layout has not been checked against a real one: whether it holds JSON or CSV, the file names,
whether the field names match API v2, whether the 5-minute series and the hypnogram are in it, and how times
are written. What is not recognised shows up as a skipped item whose message names the file and the columns or
keys it holds. To report a mismatch, open an issue on GitHub with those messages (not the data itself).

## Activity files

### Getting the files

Any number of activity files, from any device or app: Suunto, Coros, Wahoo, Zwift, bike computers, and the
per-activity export most apps have. Files an app saves to Dropbox, such as Wahoo's, or that you keep in
Nextcloud, can arrive by themselves instead: [Dropbox](./dropbox.md) and
[Nextcloud](./nextcloud.md#activity-files) watch a folder and import each new file through this import, one run
per sync, and [Wahoo](./wahoo.md) does the same for the workouts in a Wahoo account. In Aurboda, open **Data sources → Import history → Activity files** (the Add page
links there too, under its activity form) and choose the files, or drop them on the page. They can be:

- FIT, GPX or TCX files, gzipped (`.fit.gz`, `.gpx.gz`, `.tcx.gz`) or not. The format is told by the content,
  as for [Strava](#what-is-read);
- ZIP files of them, at any depth of folders, and ZIPs inside those. What macOS adds to a ZIP (`__MACOSX/`,
  `._<name>`) is left out.

There is no index: a loose file is sent with its name as its path (a second file of the same name as
`(2) <name>`), a file in a ZIP as `<ZIP name>/<path in the ZIP>`. Check has nothing to look up before a file
arrives, so every file is sent.

### What is imported

Each file is one item, keyed on its content (`sha256:<hex>` of the file, inflated when gzipped): the same
file sent twice in a run, under another name or gzipped, answers its first outcome. As the key names no
file, every message starts with the path. A file with an activity becomes, as `POST /activities/upload-fit`
stores one (`source: aurboda`, `data.source_detail` `fit_import`, `gpx_import` or `tcx_import`):

- the activity, `external_id: activity-file-<hex>`, typed by the file's sport as the FIT upload types it
  (running, cycling as `biking`, walking, hiking, swimming, rowing, yoga and so on; a treadmill run as
  `running_treadmill`, an indoor or virtual ride, e.g. from Zwift, as `biking_stationary`; TCX's `Biking` as
  `biking`; anything else as `exercise`), titled by the file's name (GPX) or by the type and duration
  (`Running 45min`), from its start to its end, with `distance` (m) and `calories` when the file has them;
- its samples as time series, through the cross-source rule above: `heart_rate` and `cadence` without zeros,
  `power`, `speed` and `elevation`;
- its positions as locations, one a minute, which take [precedence](./data-sources.md#gps-precedence) over
  passive tracking in the activity's span, and as its full-resolution GPS track.

A FIT file with several sessions (a multisport file) is imported as its first. A file without an activity (a
monitoring or settings FIT file) is skipped (`No activity in the file`).

**Duplicates.** A file whose activity was imported before is a duplicate (`Already in Aurboda`), or skipped when
deleted here (`Deleted in Aurboda`). A session Aurboda has from any source is found by start time and overlap
(`findEquivalentActivity`: start and end each within a minute, the same type or a workout and a generic one) and
is a duplicate, `Already in Aurboda from <source>`, with nothing written; one of those without a track gets the
file's positions as its locations and track (times counted from its stored start), and the outcome is `updated`,
`Already in Aurboda from <source>; route added from the file`. An activity uploaded before with
`POST /activities/upload-fit` is found that way too.

`POST /activities/upload-fit` (one FIT file as `multipart/form-data`) still works for API clients, but is
deprecated in favour of this import; the Add page links here instead.

## Last.fm

The whole scrobble history, once, from a CSV export: the way in when the [Last.fm pull](./lastfm.md#pull-from-lastfm)
is not available (it needs Last.fm Pro since December 2026) or for the years before
[scrobbling straight to Aurboda](./lastfm.md#scrobble-straight-to-aurboda).

### Getting the file

1. Open [lastfm.ghan.nl/export](https://lastfm.ghan.nl/export/) (or the older
   [mainstream.ghan.nl/export.html](https://mainstream.ghan.nl/export.html)) in a browser.
2. Enter your Last.fm username, choose **Scrobbles** (not Loved tracks) and **CSV**, and download the file,
   `recenttracks-<user>-<time>.csv` (the older tool names it `scrobbles-<user>-<time>.csv`). A long history
   takes a while to fetch: 20 years, about 120,000 scrobbles, is a 20 MB file.
3. In Aurboda, open **Data sources → Import history → Last.fm** (the Last.fm page links there too) and choose the CSV file,
   or a ZIP of it, or drop it on the page.

### What is read

Every CSV file, loose or in a ZIP at any depth (what macOS adds to a ZIP is left out). There is no index, so every
file is sent; a large one in [parts](#how-it-works) of whole rows. A file, or each part of one, is an item keyed on
its path, so one sent again in the run answers its first outcome.

The columns are found by their header names: `uts` (the time in Unix seconds), `artist` and `track` are needed;
`album`, `artist_mbid`, `album_mbid` and `track_mbid` are read when there; `utc_time` (the same time in words) is
not. A file without `uts`, `artist` and `track` is skipped with its header in the message. A row without a time
(a `uts` that is not a whole number of seconds above zero), an artist or a track is left out and counted.

The loved tracks export of the same tool (`lovedtracks-<user>-<time>.csv`) has the same columns, but its rows are
not plays: a file whose name starts with `lovedtracks` is skipped (`Loved tracks are not plays; export Scrobbles
instead`).

### What is imported

Each row is stored exactly as the pull and the receivers store a play (see [Last.fm: Data stored](./lastfm.md#data-stored)):
a raw record (source `lastfm`, record type `scrobble`, with the MusicBrainz ids the row has) and a `music_scrobble`
activity, both keyed `<uts × 1000>-<track>-<artist>`. A play whose key would be longer than 255 characters is
stored under a shortened one: its first 190 characters, `-` and the SHA-256 of the whole key. A play Aurboda has a raw record of, pulled, pushed by an app
or imported before, is left as it is (a pushed one keeps which app sent it) and counted as already in Aurboda; a
row repeated in the file is stored once. The rest are stored 5,000 at a time. The message of a file says
`<n> scrobbles imported, <m> already in Aurboda`; it is a duplicate when nothing in it was new. After a file,
the [deduction rules](./features/deduction-rules.md) run over the span of the plays it stored, as after a pull.

Last.fm may have corrected a name (an artist's spelling, say) since a play was pulled; the export holds the
corrected one, so such a play is then kept twice, as it is between a pull and a push.

## Zero

The fasts logged in the [Zero](https://zerolongevity.com/) fasting app, with their exact start and end.

### Getting the export

1. Ask Zero for your data: in the app, contact support or use the privacy or data request option.
2. Zero emails you a link to a ZIP file, `zero.zip`. Download it.
3. In Aurboda, open **Data sources → Import history → Zero**. The ZIP is encrypted: enter the password Zero gave you for it
   in **Password**, then choose the ZIP file, unopened. It is decrypted in the browser, and the password is not
   sent; the field is emptied when the import is done. The password is checked before the import starts: an
   encrypted ZIP chosen without it, or with a wrong one, starts nothing and the page says so. (With ZipCrypto
   encryption 1 wrong password in 256 passes that check; the file then fails with the same message.) A ZIP that
   is not encrypted needs no password.

### What is read

Only `firestore.json`, in `data/zero-fasting-data_<id>/` (matched by name at any depth; what macOS adds to a ZIP is
left out). It holds records of many kinds, laid out differently from one export to
the next: one flat array in early 2026, `{ <collection>: [{ id, data }] }` in December 2026. So the import looks for
fasts at any depth down to 32 levels and tells them by their fields. A **fast** is a record with a
`startTimeZone`, or with both a `goal` and `isEnded`; meal windows, mood check-ins, badges, challenges, settings and
billing events are left alone. Of a fast, the import reads `id`, `start`, `endWithSeconds` (or `end`, rounded to
the minute, on records that lack it), `isEnded` and `goal.hours`.

### What is imported

Each ended fast becomes a `fasting` activity, source `zero`, `external_id: zero-fast-<id>`, titled Fasting, from
`start` to `endWithSeconds` to the second. Its `data` holds `kind`, `extended` for a fast over 24 hours and
`intermittent` otherwise, and `goal_hours`, the goal in whole hours, when the fast has one. The `fasting` type is
landed from the catalogue if the user does not have it yet.

A fast Aurboda has already (this import's, or a fasting of any source starting and ending within a minute of it) is
counted as already there; one deleted here stays deleted. So a newer export can be imported again. The fast still
running when the export was made (`isEnded` false) and unreadable fasts are left out and counted in the message:
`<n> fasts imported, <m> already in Aurboda; <k> ongoing fasts left out`. A fast listed twice is stored once.

A fast is unreadable when it has no id of at most 200 characters or no readable start and end, ends before it starts,
starts before 2000 or lasts longer than 400 days. The message counts those as `<n> fasts without a readable start and
end left out`.

Times may be ISO strings, epoch numbers or Firestore timestamp objects, and field names camelCase or snake_case. A
record without its own `id` takes that of the document holding it, or the key it is under; when several with different
starts share one, each gets `<id>@<start in epoch milliseconds>`, whatever order the file lists them in.

There is no index: the file is one item, keyed on its path. A file where nothing looks like a fast is skipped, with
a message saying that Zero may have changed its export, and one that is not JSON fails; a file over
64 MB is refused like any other archive file that size.

### Not imported

Notes, locations, goal names (which may be typed by hand), moods and mood check-ins, meal windows, and the weights
and activity in `biodata.json`. Nor the fasting zones and phases the app shows. The timezones of a fast are not kept: activities are stored in UTC.

## REST API and MCP

| REST                                       | MCP                                          | What it does                                    |
| ------------------------------------------ | -------------------------------------------- | ----------------------------------------------- |
| `GET /archive-imports/sources`             | `list_archive_import_sources`                | The sources, their export steps and their paths |
| `POST /archive-imports`                    | `start_archive_import`                       | Start a run (`{ source }`)                      |
| `POST /archive-imports/{id}/files`         | `import_archive_file`                        | One file: `{ path, content_base64, encoding? }` |
| `POST /archive-imports/{id}/check`         | `check_archive_import_paths`                 | Which item paths are still needed (`{ paths }`) |
| `POST /archive-imports/{id}/complete`      | `complete_archive_import`                    | Finish a run, 200 entries per call              |
| `GET /archive-imports?source=&limit=`      | `list_archive_imports`                       | Runs, newest first                              |
| `GET /archive-imports/{id}`                | `list_archive_imports` (`id`)                | One run with its counts and warnings            |
| `GET /archive-imports/{id}/items?outcome=` | `list_archive_imports` (`id`, `items: true`) | A run's items with their outcomes and messages  |

A run that is not open answers `409` to files, check and complete; an unknown run `404`. Runs and
items live in the user's database (`archive_import_runs`, `archive_import_items`).
