# Health Connect (Android App)

[Health Connect](https://developer.android.com/health-and-fitness/health-connect) is Android's unified health data API. The Aurboda Android app reads data from Health Connect and pushes it to the backend.

## Data Synced

### Metrics (time series)

| Health Connect Record           | Aurboda Metric                                        |
| ------------------------------- | ----------------------------------------------------- |
| HeartRateRecord                 | `heart_rate`                                          |
| HeartRateVariabilityRmssdRecord | `hrv_rmssd`                                           |
| RestingHeartRateRecord          | `resting_heart_rate`                                  |
| WeightRecord                    | `weight`                                              |
| BodyFatRecord                   | `body_fat`                                            |
| BoneMassRecord                  | `bone_mass`                                           |
| LeanBodyMassRecord              | `lean_body_mass`                                      |
| BodyWaterMassRecord             | `body_water_mass`                                     |
| HeightRecord                    | `height`                                              |
| BloodPressureRecord             | `blood_pressure_systolic`, `blood_pressure_diastolic` |
| BloodGlucoseRecord              | `blood_glucose`                                       |
| BodyTemperatureRecord           | `body_temperature`                                    |
| BasalBodyTemperatureRecord      | `basal_body_temperature`                              |
| OxygenSaturationRecord          | `spo2`                                                |
| RespiratoryRateRecord           | `respiratory_rate`                                    |
| Vo2MaxRecord                    | `vo2_max`                                             |
| BasalMetabolicRateRecord        | `calories_basal`                                      |
| SpeedRecord                     | `speed` (m/s, from exercise samples)                  |
| PowerRecord                     | `power` (watts, from exercise samples)                |

### Cumulative Metrics (daily aggregates)

These metrics use Health Connect's built-in deduplication to avoid double-counting across sources (e.g., Fitbit + phone sensor):

| Health Connect Record      | Aurboda Metric    |
| -------------------------- | ----------------- |
| StepsRecord                | `steps`           |
| DistanceRecord             | `distance`        |
| FloorsClimbedRecord        | `floors_climbed`  |
| ActiveCaloriesBurnedRecord | `calories_active` |
| TotalCaloriesBurnedRecord  | `calories_total`  |

The two calorie totals are stored, but read only while **Health Connect** is chosen under "Calories from"
on Data sources > Aurboda (`energy_source: health_connect`); by default Aurboda's own calculation from
heart rate is read (see [Calorie Computation](features/calories.md#calories-from-a-provider)).

These are sent as daily aggregates (one value per day) rather than raw records. Each aggregate
carries the phone's IANA timezone, and the backend stores it at that zone's local midnight, so a
day's total lands on the phone's local day rather than the UTC one (UTC midnight when the timezone
is missing or invalid). A day's total sent again under another timezone, as after travel, replaces
the one stored before rather than adding to it (a total stored before Aurboda tracked this keeps its
row). Every granted metric of a day the app reads is sent, as 0 when the day has none, so a day
whose records were deleted replaces its stored total with 0; a 0 for a day Aurboda has no total of
is not stored, so a metric without data gets no rows. The sync also stores the phone's zone as the
user's time zone (`tz` in the settings), but only while **Use my phone's time zone**
(`tz_follows_device`) is on, which it is until a zone is chosen by hand in Settings → Time zone or
set over the API (see [Reminders: When a reminder fires](features/reminders.md#when-a-reminder-fires)).

### Activities

| Health Connect Record                            | Aurboda Activity Type                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ExerciseSessionRecord                            | `exercise` (with exercise type, title, notes, GPS route)                                                                                                     |
| MindfulnessSessionRecord                         | `meditation`, or `guided_breathing` for a breathing session (with title, session type and notes; merged with an overlapping Garmin meditation at query time) |
| SleepSessionRecord                               | `sleep` (with sleep stage breakdowns; VeryFit's sleep score from the notes, see below)                                                                       |
| MenstruationFlowRecord, MenstruationPeriodRecord | `menstruation` (whole local days, with `flow`; see below)                                                                                                    |
| SexualActivityRecord                             | `sexual_activity` (a point in time, with `protection_used`)                                                                                                  |

An exercise session is stored under the activity type of its Health Connect exercise type
(`running`, `strength_training`, `yoga`, ...); the other-workout type stays the generic
`exercise`. Current Health Connect has single lifts (bench press, squat, plank, ...) only as
exercise **segment** types inside a session. Early versions also had them as session types; a
session that still arrives with one of those numbers is stored as a `strength_training` session with
the lift as its one set (see [Single lifts are exercises, not
types](features/activity-types.md#single-lifts-are-exercises-not-types)). Segments are kept in the
session's data but not read as sets yet.

Mindfulness sessions (written by apps such as Waking Up) are read only when Health Connect reports
`FEATURE_MINDFULNESS_SESSION` available; older Health Connect versions do not have the record type, so the
app neither requests the permission nor reads it there. A breathing session (`mindfulnessSessionType` 2)
becomes a `guided_breathing` activity and every other session type a `meditation` activity, with the raw
`mindfulnessSessionType` integer kept in the activity's `data`.

A sleep whose deep sleep cannot be true is kept without its deep, light and REM split, and an HRV value
outside what a person has is not stored; see [Plausibility limits](#plausibility-limits).

#### Menstruation and sexual activity

A cycle-tracking app's records become activities of the catalogue types `menstruation` and
`sexual_activity`, one row per Health Connect record, keyed by the record's Health Connect id
(`external_id` is `metadata.id`), so an edited record updates its row and a deleted one removes it.

- **Menstruation** covers whole local days in the user's time zone (the device time zone from settings,
  else UTC). A `MenstruationFlowRecord` is the local day its `time` falls on, with `flow` `light`,
  `medium` or `heavy` (left out for an unknown flow). A `MenstruationPeriodRecord` is snapped outward
  to whole days: from the local midnight of its start to the local midnight after its last day (an end
  exactly at midnight is not a day of its own).
- **Sexual activity** is a point at the record's `time`, with `protection_used` `true` or `false`
  (left out when unknown).
- **The type a record lands on** follows the user's types: the type of that name, else the type it
  was merged into, else the user's type one of the catalogue entry's aliases names (a user's own `sex`
  type takes `sexual_activity`), else the catalogue type is adopted. Garmin's period lands the same
  way.
- **With Garmin:** the day rows line up with the period [Garmin's menstrual cycle](./garmin.md#unverified-the-data-only-the-key-serves)
  stores over the same days, so the merged view, the charts and the daily summary show one period.
  Consecutive Health Connect days join into one period on their own too. Each day row stays live,
  since the days follow each other rather than repeat, so duration charts count every day and a count
  of these activities counts days, not periods.
- **Deletions** remove the row of the deleted record and its notes.

Records stored before these became activities are built into activities once, at the first start
of a server that has this change (`health_connect_events_v1`, see [Data storage: One-offs outside
the sweep](./data-storage.md#one-offs-outside-the-sweep)); the same run retypes breathing sessions
stored as `meditation` to `guided_breathing`.

## Admin Setup

No server-side configuration is needed. The Android app communicates directly with the backend API using the user's auth token.

## User Setup

### 1. Install the App

Build from source or install from releases. The app requires Android with Health Connect support.

### 2. Log In

On first launch, enter the **Server URL** (e.g., `https://aurboda.net`) and authenticate with either:

- **Username + password** -- the same credentials you use on the web, or
- **Passkey** -- via Android's Credential Manager (works with Google Password Manager, 1Password, etc.; requires a passkey previously registered for your account on the web).

The resulting auth token is stored encrypted on-device using Android EncryptedSharedPreferences.

### 3. Grant Permissions

The app requests read access to ~40 Health Connect data types, background access and history
access. Grant all permissions for full data collection.

Without history access, Health Connect lets an app read only the 30 days before it was first given
access. While it is not granted, and the phone's Health Connect offers it, the Sync screen shows
**Older history not readable** with an **Allow History Access** button. Granting it starts the
import over, so the older records are read too. A sync already running when it is granted gives way
to it: an import starts over at once, and an incremental sync keeps no token, so the next sync
imports.

### 4. First Sync

After granting permissions, the app imports all the history Health Connect lets it read (see
[The first sync: an import](#the-first-sync-an-import)), then keeps up through the change tracking
token the import took.

### 5. Enable Background Sync (Recommended)

Toggle **Background Sync** in the app. This schedules automatic syncs every 15 minutes (Android WorkManager minimum interval).

The app may prompt you to disable battery optimization for reliable background syncing.

## How Sync Works

### The first sync: an import

With no change token, a sync imports what Health Connect holds:

1. It takes the change token **first**, so records written while the import runs come later through
   the changes (the backend dedupes a record sent twice)
2. Then it reads each granted record type, newest first, a page of up to 1000 records at a time,
   every record from before the moment the import started. There is no start date: it goes as far
   back as Health Connect allows, which is the 30 days before Aurboda was first given access unless
   history access is granted
3. Each page is uploaded (without the records Aurboda wrote itself), and the import's place, the
   type and the page, is saved after each upload. A run that stops for the rate limit, a failed
   upload or the app closing resumes at that page the next time, with the same token. A type that
   fails to read for any other reason at a saved page, whose token can go stale over a long pause,
   starts over from its first page, once per run. A type that fails otherwise ends the run, and the
   next sync tries it once more before skipping it
4. When every type is done, the token becomes the change token, and the next run re-reads the
   daily totals of the whole window

Granting more data types imports only the new ones: the import takes a new change token for every
granted type first, then reads the new types' history. The old token keeps syncing meanwhile; once
that import is done and the next sync has drained the old token, the new one takes over. Removing a
data type, granting history access and an expired token still import everything again. The app and
the background job both run the import: the background job imports when it finds no change token,
or new types to import (with the background read permission, and not during a rate-limit pause),
and both resume the same saved import. One import runs at a time: the background job skips Health
Connect while the app imports. If a new type's import fails, it is tried again on the next sync; the
Sync screen's Health Connect stage shows the latest step of the run, so when the incremental sync that
follows in the same run succeeds, the stage ends Done and the failed read is only in the log.

### Incremental Sync (Background)

The app uses Health Connect's **Changes API** with token-based tracking:

1. On first sync: the import above
2. On subsequent syncs: changes first. The token gets only new/updated/deleted records, page by
   page, and each page is uploaded before its next token is saved, so nothing is lost
3. Daily totals second, for the days the changes touched: one `aggregate` call per local day that
   an upserted steps, distance, floors or calories record falls on (a record spanning midnight
   touches both days), within the last 7 days. Records Aurboda wrote itself count here too, though
   they are not uploaded again as raw records
4. All 7 days are re-read instead on the first run of a local day, after the phone's time zone
   changed, when the changes contain a deletion, after a new token, and on **Sync Now**
5. An expired token is dropped; the next sync, in the app or in the background, starts over with
   an import

### Data Flow

1. App reads records from Health Connect
2. Cumulative metrics (steps, distance, etc.) are sent as deduplicated **daily aggregates** to `POST /api/sync/daily-aggregates`
3. All other records are sent as raw data to `POST /api/sync/{recordType}` (e.g., `/api/sync/HeartRateRecord`)
4. Deleted records are reported to `POST /api/sync/deletions`
5. Backend processes each record: stores raw JSON, extracts metrics to time series, drops values past the [plausibility limits](#plausibility-limits), creates activities for exercise, sleep, mindfulness, menstruation and sexual activity

### Plausibility limits

Health Connect takes writes from any Android app and checks little, so Aurboda holds what arrives to a
fixed, wide set of limits for values that cannot be true ([#1723](https://github.com/fiddur/aurboda/issues/1723)).
The limits are the same for every app, apart from one exception below, and catch the impossible, not the unusual:

| Kind           | Rejected when                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `sleep_stages` | Deep sleep is more than 50 % of the asleep time (light, deep, REM and plain sleeping), on a sleep of at least 180 minutes asleep |
| `hrv_rmssd`    | An HRV (RMSSD) below 1 ms or above 300 ms                                                                                        |
| `hrv_sdnn`     | An HRV (SDNN) from [Health Bridge](./health-bridge.md) below 1 ms or above 300 ms                                                |

Deep sleep is normally about 13–25 % of a night and recovery sleep pushes it higher, but not past half of
three hours or more. A shorter sleep swings too much to judge, so a nap is never rejected. Health Connect
itself already holds `HeartRateVariabilityRmssdRecord` to 1–200 ms when an app writes one, so the HRV limit
is a backstop there; it matters more for Apple Health, which enforces no range.

Sleep as Android is the exception for `sleep_stages`. It tells phases from movement, and its deep sleep
[roughly corresponds to N3 and part of N2](https://sleep.urbandroid.org/docs/sleep/sleep_tracking_theory.html), so more
than half of a night can be deep there. Its phases are kept as written. A copy another app writes back is held to
the limit.

What a rejection does:

- The **raw record is always kept**, so a changed limit can be applied later by reprocessing it. Nothing
  already stored is reprocessed when the limits change. The one time it was, for
  the phases of [Sleep as Android](#sleep-as-android) sessions, took a migration.
- A rejected **HRV** value is not stored as a metric point.
- A rejected **sleep** keeps its times, its asleep/awake timeline and its total sleep; only the split goes:
  light, deep and REM stages become plain "sleeping", as a Fitbit night looks.
  - A sleep stored under a provider's identity (a Garmin sleep, see [Source identity](#source-identity))
    leaves its stages to the provider: Health Connect's copy brings no stages, and the ones Garmin's own
    sync wrote stay.
  - A VeryFit night ([VeryFit sleep results](#veryfit-sleep-results)) is also judged by its per-stage
    seconds, with or without a timeline; a rejected one loses `deep_sleep_seconds`, `light_sleep_seconds`
    and `rem_sleep_seconds`, and keeps its sleep score and the rest. A night whose timeline and totals
    are both rejected counts as one rejection.
- Each upload (one `POST /api/sync/{recordType}`) that rejected anything writes one `warn` line to the
  audit log, category `sync`: `Health Connect <RecordType>: left out <n> implausible value(s)`, with the
  count per kind and writing app (`metadata.dataOrigin`) in its details.
- The first rejection of a kind from a writing app raises an **Implausible values** notification
  (`implausible_values`, see [Notifications](./features/notifications.md)), which opens the Android app's
  page under Data sources. Later ones from that app are only counted in the audit log. The notification
  can come again only once the earlier one is pruned (read and 90 days old, or 365 days old), and nothing
  is remembered while the type is switched off.

Sleep efficiency is not gated: neither Health Connect nor Health Bridge writes it (Health Connect has no
such field, and VeryFit's `sleepEfficiency` stays in `data.veryfit`). Only Oura writes the metric.

### When one app or type stops

The [`sync_stale` alert](./data-sources.md#sync-alerts) for Aurboda Android covers the phone as a whole. A daily
job (06:37 UTC) also looks at each type of data from each app (`metadata.dataOrigin`), and raises
`sync_stale` when one of them stops while other data still arrives: "Samsung Health has sent no heart rate or
blood oxygen for 7 days". Types that stopped within two days of each other share one notification per app.

It uses the same setting, "Tell me after … days without data" on the Aurboda Android page (N, default 7), and
counts whole UTC days. 0 turns it off.

- **What is watched:** an app's type of data with records on at least 7 days in the 60 days up to its last
  record.
- **How long it may be quiet:** N days, or twice the longest gap it had in those 60 days when that is longer.
  Types most people do not record daily get at least 2 × N days: workouts, mindfulness sessions, weight and
  other body measurements, blood pressure, blood glucose, body temperature, basal metabolic rate, VO₂ max,
  meals and drinks. So does what an app only writes on days with a workout from it, such as a running app's distance.
- **What a notification names:** the types over that limit, and the app's other daily types that stopped within
  two days of them, are past N days and have a limit of at most 2 × N. A type that stopped later than those named
  can bring a second notification; one that did not, and passes a longer limit afterwards, does not. When the
  last of them to stop comes back, the others can be told once more.
- **When it counts as quiet:** from its newest record, or from the last day a record of it first arrived if that is later.
- **What raises nothing:**
  - No new Health Connect data today or yesterday, or fewer than 3 days with some since it stopped. The phone is
    then off or not syncing.
    Readings the Aurboda app takes from a Bluetooth sensor count as new data too, so this alert still comes when
    the app has lost its access to Health Connect but records a sensor.
  - Data that was already over when it arrived, such as an import of old history.
  - Anything quiet for more than 2 × N + 30 days.
  - What Aurboda itself wrote, and types not named here or below. Menstruation, cervical mucus, ovulation
    tests, basal body temperature and sexual activity are never watched.

The other watched types are steps, distance, active and total calories, floors climbed, heart rate, HRV, resting
heart rate, blood oxygen, respiratory rate and sleep. What the phone counts itself is followed as one app. It comes
from `com.android.healthconnect.phone.<id>`, whose id has been seen to change every week or two, and came from
`android` before Health Connect's update of June 2026
([Android's docs](https://developer.android.com/health-and-fitness/health-connect/features/steps#attribution-change)).

### Source identity

Some apps that write to Health Connect are also synced directly by Aurboda, and their records carry the app's own id in `metadata.clientRecordId`. Rather than storing such a session as a `health_connect` activity and letting the provider sync add a second row, the backend stores it **as the provider's activity** ([#1080](https://github.com/fiddur/aurboda/issues/1080)):

| Record                | `metadata.dataOrigin`                     | `metadata.clientRecordId`  | Stored as                                                                              |
| --------------------- | ----------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| ExerciseSessionRecord | `com.liteup.getgains` (Gravl)             | `gravl-session-<uuid>`     | `source = 'gravl'`, `external_id = 'gravl-workout-<uuid>'`                             |
| ExerciseSessionRecord | `com.garmin.android.apps.connectmobile`   | Garmin `activityId`        | `source = 'garmin'`, `external_id = 'garmin-activity-<id>'`, `data.garmin_activity_id` |
| SleepSessionRecord    | `com.garmin.android.apps.connectmobile`   | epoch ms of local midnight | `source = 'garmin'`, `external_id = 'garmin-sleep-<YYYY-MM-DD>'`                       |
| SleepSessionRecord    | `com.urbandroid.sleep` (Sleep as Android) | not used                   | `source = 'sleep_as_android'`, `external_id = 'sleep-as-android-<start in epoch ms>'`  |
| anything else         |                                           |                            | `source = 'health_connect'` (unchanged)                                                |

The Garmin sleep date comes from the client record id plus the session's zone offset, rounded to the nearest midnight. The Android app sends Health Connect's `startZoneOffset` with each sleep session (`+13:00`, `Z`), which places any zone, including those beyond +12h (New Zealand summer time, Apia, Kiritimati). Uploads from older app versions carry no `startZoneOffset`, so the offset falls back to the one in the record's `startTime`, which the app sends in UTC (`Z`): rounding the local-midnight id then recovers the right date for any zone within ±12h (plain truncation filed every night east of UTC one day early). A one-off startup repair (`repair_garmin_sleep_stages_v1`) moved payloads stored under the old rule to their own night; a second one (`repair_garmin_sleep_times_v1`) put back the `start_time`/`end_time` those misfiled uploads had overwritten with the neighbouring night's (from the stored Garmin `dailySleepDTO`, which Garmin keys by its own calendar date, and only where there is none from the row's own payload, since a payload sent without `startZoneOffset` beyond +12h sits on the previous night's row) and moved each `health_connect` synced note to the one other night it overlaps, leaving it in place when that is ambiguous, dropping a stale copy where that night already had its note, and logs how many rows and notes it changed per user. If the id cannot be read that way the record is stored as a plain `health_connect` row, still merged with the scraper's `garmin` row at query time.

The provider's own sync then upserts onto the **same row** (`ON CONFLICT (source, external_id)`) and enriches it: Gravl adds the sets, Garmin adds distance/calories/HR and the per-second detail. Rows written before this existed (no `external_id`) are claimed rather than duplicated: a `garmin` row with the same `garmin_activity_id`, a `health_connect` row with the same client record, or one at the same type and start time.

The provider is the authority on such a row's type and title ([#1831](https://github.com/fiddur/aurboda/issues/1831)). Health Connect knows fewer activity types (anything else arrives as the generic `exercise`) and carries no title, so its copy only fills in: it may turn a stored `exercise` into a more specific type and give an untitled row a title, but never replaces a specific type or a non-empty title, whether the copy arrives before or after the provider's own sync. The provider's sync still overwrites both. Plain `health_connect` rows and [Sleep as Android](#sleep-as-android) sessions keep taking the latest record's type and title.

Each recognised session also enqueues a **source enrichment** job so the provider is asked for that session right away instead of at the next poll (one minute delay, retried with backoff; Garmin jobs collapse to one sync per kind per user). A Garmin activity job also retries while Garmin has not served the activity's detail yet (the row has no `data.detail_synced`), and a detail that lands later refreshes any existing share of the activity (see [Garmin](./garmin.md#auto-sync)). Health Connect deletions only remove `health_connect` rows and [Sleep as Android](#sleep-as-android) sessions, and a deleted session takes its notes with it (the synced note and any comments and replies on it); a re-sourced row belongs to its provider and stays — though the provider itself can still drop it: Gravl removes its copy of a session its API reports as `External`, a round-trip of another app's session (see [Gravl](./gravl.md#what-is-deliberately-not-imported)). Nothing is merged or deleted retroactively — pairs that existed before are still hidden by the query-time cross-source merge.

#### Sleep as Android

Aurboda does not sync [Sleep as Android](https://sleep.urbandroid.org/) directly, but its sleep sessions still
get a source of their own. Google Fit and other apps read a session from Health Connect and write it back with
the same start. As plain `health_connect` sleeps the session and the copy were one row, which showed whichever
app wrote last. The session is therefore told by its writing app and its start, and the copy stays a
`health_connect` row:

- There is no provider to ask for more, so no enrichment job is queued.
- Its stages are not held to the [plausibility limit](#plausibility-limits) for deep sleep.
- Deleting the last Health Connect record of a session takes the `sleep_as_android` row and its notes with it,
  since nothing else fills that row. The copy stays, and shows again, unless you edited the session: then your
  edit stays over the copy.
- Deleting the session or its copy in Aurboda deletes both, and restoring one brings both back. When the other
  arrives after the deletion, it stays deleted too.
- Your edit of the session or of its copy targets both, also when the other arrives later. An edit that changes
  the type or moves the times would otherwise leave the other one showing.
- Where sleeps overlap, a session with sleep phases, or one you edited, outranks the ones passed on from
  elsewhere, see [Overlapping sleeps](features/sleep.md#overlapping-sleeps).
- Sessions stored before this are moved to the new source once at startup (the `sleep_as_android_source_v2`
  migration). The row keeps its id, so its notes, comments and people stay with it. Where a copy had taken the
  row over, it gets the session's title, end and data back from the raw records in the same statement, and the
  copy a row of its own. A night you deleted stays deleted, with the content it had, and one you
  edited keeps the phases your edit holds. A record that cannot be stored is logged and passed over.

Only sleep sessions are stored this way. Heart rate that Sleep as Android writes stays `health_connect`.

### Estimated activity steps

An `ExerciseSessionRecord` carries no step count. When an activity that came through Health Connect (its `data.metadata.dataOrigin` is set, also when it is stored under the provider's identity) has no step count of its own, its detail shows an estimate: the same app's `StepsRecord`s summed over the activity, a record reaching over the start or end counted by its overlap (one that starts more than an hour before the activity is not read), and a record written again counted once (the latest). The time-series `steps` samples are not used, since they mix every app writing to Health Connect. The detail flags it `steps_estimated` (the web shows `≈`), and the source's own count replaces it once a direct sync (e.g. Garmin's activity summary) delivers one.

### Activity notes

`ExerciseSessionRecord.notes` (and the same field on sleep and mindfulness records) are not kept on the activity row itself. They are persisted as rows in the `notes` table with `source = 'health_connect'`, anchored to the activity's id. This means:

- The same `notes` table also holds user-typed text and synced notes from other sources (Oura, etc.). Each row's `source` column distinguishes them — user-authored rows have `source IS NULL`.
- Outbound HC sync (aurboda activity → Health Connect) waits for an activity whose data has `in_progress: true` (a [live strength session](features/strength-logging.md#live-sessions)): nothing is queued until the update that finishes it, except the delete of the old type's record when a type change hits an activity that was synced before it was set back in progress.
- Outbound HC sync (aurboda activity → Health Connect) only serializes user-authored notes into the HC record's `notes` field, joined with newlines. HC-sourced notes are deliberately skipped so a round-tripped record doesn't echo its own note back as "user input".
- Re-syncing an HC record is idempotent: the same `(entity_id, source='health_connect')` row is upserted, not duplicated.
- An empty `notes` value, or the literal string `"null"` (which Waking Up writes for a session without notes), is not stored as a note.

#### VeryFit sleep results

Health Connect has no sleep score field, so VeryFit (the IDR01 ring's app) writes its sleep result into
a sleep session's `notes` as `key=value;` segments, for example
`totalSeconds=27060;fallAsleep=2026-12-05 02:06:00;deep=6600;light=16800;awake=300;rem=3360;breathQuality=70;avgRespirRate=14;score=77;nap=0;`
([#2229](https://github.com/fiddur/aurboda/issues/2229)). A sleep note is read this way when it has at
least two `key=value` segments and a `score` from 0 to 100, whichever app wrote it:

- `score` becomes the activity's `sleep_score` and a `sleep_score` metric point (source
  `health_connect`) at the session's end, the wake-up instant, so the Sleep page's score trend has a
  source. When a re-sync brings the session with a different end, the point moves with it: the
  `health_connect` point at the previous end is removed in the same write.
- `deep`, `light`, `rem` and `awake` become `deep_sleep_seconds`, `light_sleep_seconds`,
  `rem_sleep_seconds` and `awake_seconds`, and `avgRespirRate` becomes `avg_respiration_rate`: the
  names Garmin's sleep rows use. They stay on the activity; no respiration metric is written, since
  VeryFit may also write respiratory-rate records.
- Every other key (`totalSeconds`, `fallAsleep`, `wakeUp`, `breathQuality`, `nap`, ...) is kept
  under `data.veryfit` in snake_case. `nap` does not change the activity's type.
- When every segment parsed, no note is stored. Text that is not `key=value` is kept as the note.

The raw record keeps the notes as written. Sleep rows synced before this are re-parsed once at
startup (the `veryfit_sleep_notes_v1` migration); a note that already has replies, attachments,
links or revisions is kept.

### Write-back of metric points

A point Aurboda itself writes of a metric Health Connect takes (`weight`, `steps`, `heart_rate` and the
others of `metricToHealthConnectType`) is queued for the app's outbound sync: `add_metric`, `update_metric`, a
[check-in](features/check-ins.md#answers-logged-as-metrics)'s answers, and the computed active calories (unless
calories are read from a provider, see [Calorie Computation](features/calories.md#calories-from-a-provider)). The app
writes it with `clientRecordId` `aurboda-sync-<metric>|<time>`, so writing the same metric at the
same instant again overwrites the record.

Removing such a point takes it back off Health Connect ([#1904](https://github.com/fiddur/aurboda/issues/1904)):
`delete_metric` of an `aurboda` or `check_in` point, `update_metric` that moves one to another time,
`delete_metric_data`, and deleting or editing a check-in (an edit that keeps a point's metric and time just overwrites it). A point the phone already
wrote gets a `delete` entry carrying the record id the app acknowledged; a point still waiting in the
queue is dropped from it, so the phone never writes it. A point with no queue entry left, its
acknowledged insert pruned after 14 days, gets a `delete` without a record id, as long as the queue
holds any acknowledged entry (so a phone is syncing; otherwise nothing is queued).
A later write of the same point (restoring the check-in, say) drops a pending delete of it and is queued
as a fresh insert. The app deletes by the entry's record id, or, for a `delete` without one (an activity
deleted before the phone acknowledged its insert, say), by the `clientRecordId` it writes every record
with; Health Connect ignores ids that match nothing, so either way the entry is acknowledged.

Not covered:

- Two points of one metric at the same instant from different sources (an `aurboda` point and a
  `check_in` answer, say): they share one Health Connect record, since the record is keyed by metric
  and time, so deleting either takes the shared record off the phone.
- An acknowledged insert the app wrote without returning a record id (skipped for a missing
  permission, say): there is nothing to delete.
- Points removed by a source's own sync or by the rebuild paths (calorie and training-load recomputes),
  which are not points Aurboda queued for writing or are rewritten right after.

### Chunking

HeartRateRecord data (which can contain thousands of samples) is sent in chunks of 10 records per request to avoid HTTP 413 errors.

### Scheduling

| Mode                  | Interval         | Conditions                                             |
| --------------------- | ---------------- | ------------------------------------------------------ |
| Background            | Every 15 minutes | Requires network connection                            |
| Foreground (app open) | Every 60 seconds | Background sync enabled, while the Sync screen is open |
| Manual                | On demand        | **Sync Now** button                                    |

### Rate limits and the request budget

Health Connect limits how often an app may call it. Every `getChanges`, `getChangesToken`,
`readRecords` and `aggregate` call costs one request, and a refused call costs nothing. The
platform's defaults (they refill continuously):

| Calls                | Per 15 minutes | Per 24 hours |
| -------------------- | -------------- | ------------ |
| Reads, app in front  | 2000           | 16000        |
| Reads, in background | 1000           | 8000         |
| Writes               | 1000           | 8000         |

What a run costs:

- The import: 1 read for the token, plus 1 per page of up to 1000 records per data type it
  imports (at least 1 per type).
- Nothing new: 1 read (`getChanges`).
- New records: 1 read per page of changes, plus 1 per local day they touched.
- The first run of a day, a deletion, a time-zone change or **Sync Now**: 1 + 7 reads.

Live sensors (see [Live sensors](android-app.md#live-sensors)) cost at most one write a minute
while connected, whatever the number of sensors, and a last one when they stop.

When Health Connect refuses a read for the limit, the app pauses its Health Connect reads instead
of failing the run: no further read in that run, the token (or the import's place) stays where the
last uploaded page left it, and the rest of the run (queued uploads, write-back, ActivityWatch) goes
on. The Sync screen shows "Health Connect's request limit is reached. Next try at HH:mm." The pause
lasts 2 minutes, then 4, 8, 16 and at most 30 for each further refusal, and ends with the first
read that succeeds.
Automatic runs (the 15-minute job, the 60-second loop and opening the app) skip their Health
Connect reads during a pause; **Sync Now** tries anyway. A background run that paused reports
"paused, Health Connect limit" and counts as a success, so WorkManager keeps its 15-minute
schedule.

The Sync card counts the app's Health Connect requests per local day, for instance
"Health Connect requests today: 14 (9 in background)".
