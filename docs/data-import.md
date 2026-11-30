# Data import

Some services let you download everything they hold about you as one file, a data export. The
**Import** section of the Data sources page (`/data-sources/import`) brings the history in such an
export into Aurboda. It works without an API connection to the service, so it is also the way in when
a service's API is paid or closed, and it can be run again on a newer export: what is already in
Aurboda is left as it is, apart from [coarse Strava routes](#coarse-routes), which it upgrades.

Sources so far: [Strava](#strava), [Garmin Connect](#garmin-connect) and [Google](#google) (Google Fit and
Google Health, from Google Takeout). Each source is one entry in `archiveImportSources`
(`packages/api-spec/src/archive-import-sources.ts`) and one adapter in
`apps/backend/src/services/archive-imports/`.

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
files). The page cuts such a file at element boundaries, without parsing it, into parts of at most
4 MB, each a copy of the object holding a slice of the array, and sends part _k_ as `<path>#<k>`.
`check` is asked about `<path>`; the server classifies a part as the file it came from and processes
each part on its own.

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

An export that mirrors data Aurboda gets from elsewhere (Google Fit holds copies of what Oura, Garmin,
Strava and others wrote to it) also skips what is already in Aurboda **from any source**, with three
shared rules in `apps/backend/src/services/archive-imports/dedupe.ts` and the database functions it uses
(so far only the [Google](#google) import uses them; Strava and Garmin keep the rule above):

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
  timezone) no other trusted source (Health Connect's aggregates, Aurboda's own) has data on, so a day is
  never counted twice. Between the import sources, Google Health wins over Google Fit whichever arrives
  first: Google Health takes a day over (Google Fit's points of it are soft-deleted), and Google Fit leaves a
  day Google Health has. Writes of these metrics run one at a time, so files sent together cannot both take
  a day. The rule also holds afterwards: a Health Connect daily total that arrives for a day an import
  wrote retires the import's points of that metric and day (soft-deleted). The daily readers (goal progress,
  goal history, the daily summary) take the daily-total sources' value for a day when there is one, else the
  sum of the import sources' live per-minute points (`dailyTotalCumulativeSources`,
  `importCumulativeSources`).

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

## Google

Google Takeout exports two halves of health history: **Google Fit** (sessions and raw data streams from
every app that wrote to it) and **Google Health** (the Fitbit data, as CSV). Both are read from one export.

### Getting the export

1. Open [takeout.google.com](https://takeout.google.com) and sign in.
2. Choose **Deselect all**, then select **Fit** and **Google Health**.
3. Choose **Next step**. As file type pick **.tgz** (recommended: one file, up to 50 GB); .zip works too.
4. Choose **Create export**. Google emails you when it is ready, often within hours.
5. In Aurboda, open **Data sources → Import → Google (Fit and Health)** and choose the downloaded file.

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
