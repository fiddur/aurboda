# Health Bridge (iPhone)

[Health Bridge](https://github.com/roian6/apple-health-ai-bridge) is an iPhone app that reads Apple Health
and uploads it, as `health_bridge.batch.v1` JSON, to a _receiver_ it has been paired with. Aurboda is such
a receiver.

Health Bridge reads what Apple Health holds on the phone and keeps uploading what it gains. For the history
already in Apple Health, the [Apple Health export](./data-import.md#apple-health) can be imported once as well;
see [With the Apple Health export](#with-the-apple-health-export). The app is made by an independent developer,
not by Aurboda, and sends your data only to the server it is paired with.

## Set up

1. Install [Health Bridge for AI](https://apps.apple.com/us/app/health-bridge-for-ai/id6786152806) on the
   iPhone and allow it to read Apple Health.
2. In Aurboda, open **Data sources → Apple Health (Health Bridge)**, optionally name the iPhone, and press
   **Create pairing code**. Open Aurboda at an address the iPhone can reach (see
   [On a local network](#on-a-local-network)); the page shows the address the iPhone will connect to, and
   warns when it cannot work.
3. Scan the QR code with the iPhone's camera, or from the pairing screen in Health Bridge. On the iPhone
   itself, use **Open in Health Bridge** instead. The code works once and expires after 20 minutes; the page
   says _Paired_ when the iPhone has redeemed it.
4. In the app, choose how much history to send: all of it, a year, 180 or 90 days.

iOS decides when the app syncs in the background; opening the app syncs at once. The page lists the paired
iPhones with when each was last seen (any call the app makes, to within 5 minutes), and **Remove** revokes one:
it stops syncing, and the data it sent stays. The Android app shows the same page.

## Endpoints

The bundled nginx serves the backend under `/api`, so on aurboda.net these are
`https://aurboda.net/api/health-bridge/…`.

| Endpoint                                | Called by | Authentication                   | Purpose                     |
| --------------------------------------- | --------- | -------------------------------- | --------------------------- |
| `POST /health-bridge/pairings`          | you       | signed in, not with an API token | Create a pairing invitation |
| `GET /health-bridge/devices`            | you       | signed in                        | List the paired iPhones     |
| `DELETE /health-bridge/devices/:id`     | you       | signed in                        | Revoke a paired iPhone      |
| `POST /health-bridge/v1/pairing/redeem` | the app   | none: the invitation secret      | Redeem an invitation        |
| `GET /health-bridge/v1/capabilities`    | the app   | `Bearer <device credential>`     | What the receiver accepts   |
| `POST /health-bridge/v1/batches`        | the app   | `Bearer <device credential>`     | Upload a batch of data      |
| `GET /health-bridge/health`             | the app   | none                             | Health probe                |

The three signed-in operations are MCP tools too: `create_health_bridge_pairing`,
`list_health_bridge_devices` and `revoke_health_bridge_device`. Creating a pairing needs a signed-in
session: `POST /health-bridge/pairings` answers `403` to an API token, and the tool answers an error to an
API token or a connected MCP client. The app's four endpoints answer the
app's own protocol shapes (for example `{"error":"pairing_invitation_invalid"}`), not Aurboda's
`{ success, … }` envelope, and have no MCP twin. A failure on the server is
`500 {"error":"internal_error"}` (the batch upload has its own, below). The capabilities say
`nutrition_supported: false`: nutrition is not received.

## How pairing works

1. You create an invitation (`POST /health-bridge/pairings`, optionally with `device_name`, Aurboda's
   name for the iPhone, and `server_url`, see [below](#on-a-local-network)). The answer holds the
   invitation and a `healthbridge://pair?payload=…` link, which the iPhone opens directly or reads from a
   QR code. The invitation holds a single-use secret, shown only in that answer, and expires after 20
   minutes. Its label, which the app shows for the connection, is `Aurboda (<host>)`.
2. The app generates its own device credential and posts it, with its installation id and the secret, to
   the invitation's `redeem_url`. Aurboda registers the device and answers the label and the receiver URL.
3. From then on the app authenticates to the receiver with `Authorization: Bearer <device credential>`.

An invitation is redeemed once. If the app's answer was lost and it retries with the same installation and
credential, it gets the same answer; any other device using the invitation is refused. Pairing an iPhone
that is already paired again (a new invitation, the same app installation) replaces its credential, and the
old one stops working.

Every refused redeem is answered the same, `400 {"error":"pairing_invitation_invalid"}`, whether the
invitation is unknown, expired or used, so nothing can be learned by trying.

Revoking a device (`DELETE /health-bridge/devices/:id`, or `revoke_health_bridge_device`) deletes it: its
credential stops working at once and cannot be restored. The data it sent is kept. A read-only account
(its plan expired) may still revoke a device, but cannot create a pairing.

## Uploading batches

The app sends `POST /health-bridge/v1/batches` with a `health_bridge.batch.v1` JSON body: the sources and
health types it read, and arrays of `samples`, `workouts`, `sleep_sessions` and `deleted_records`, plus its
own `sync` cursors. The schema is `HealthBridgeBatch` in the OpenAPI document
(`packages/api-spec/src/schemas/health-bridge.ts`): UTC times ending in `Z`, every end at or after its start,
sleep stages inside their session, and no `null` for a key that may be left out. It is deliberately no
stricter than that, so a newer app is not refused: a key Aurboda does not know is ignored, free strings such
as a type's category or a workout type stay free, and a record may name a source or a type the app listed in
an earlier batch.

| Status | Body                                                                                                                                                         | When                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 202    | `{"status":"succeeded","source":"receiver","source_count",…,"sync_cursor_count"}`: the lengths of the batch's arrays (`sync_cursor_count` of `sync.cursors`) | Stored                                                                                |
| 401    | `{"error":"unauthorized"}` with `WWW-Authenticate: Bearer`                                                                                                   | No, a malformed, an unknown or a revoked credential                                   |
| 402    | Aurboda's read-only answer, as for [OwnTracks](./owntracks.md)                                                                                               | The account is read-only; nothing is stored                                           |
| 403    | `{"error":"source_principal_mismatch"}`                                                                                                                      | A source names another phone's installation (see [Source keys](#source-keys))         |
| 409    | `{"error":"sleep_baseline_reset_epoch_conflict","minimum_reset_epoch":<n>}`                                                                                  | An older sleep baseline reset (see [Sleep baseline](#sleep-baseline)); nothing stored |
| 413    | `{"error":"payload too large"}`                                                                                                                              | A body over 5,000,000 bytes (see [Limits](#limits))                                   |
| 422    | `{"error":"payload does not match health_bridge.batch.v1 schema"}`                                                                                           | The body is not JSON or fails the schema, or a sleep baseline cursor is malformed     |
| 500    | `{"error":"records could not be stored"}`                                                                                                                    | Storing failed; the app sends the batch again                                         |

The app sends a batch that was not answered 2xx again unchanged, and may send records again in later
batches, so storing is idempotent: the same batch twice leaves the same rows. It is not one transaction
(the data lives in the user's database, the device's state in the central one); the records are written
first, deletions after them, and the sleep baseline's state last, so a retry repairs a failure part way.
Neither the body nor any value of it is logged: the log has counts, type codes and the refusal reason. The
types not stored are listed at most 20, the most frequent first, each cut to 60 characters, then
`and N more types`.

Records the app makes for its own tests, whose `client_record_id` starts with `synthetic-` or whose
`source_key` starts with `synthetic.`, are accepted by the schema but stored nowhere: such samples, workouts,
sleep sessions and deletions are left out before anything else, and such sleep sessions do not count for the
[sleep baseline](#sleep-baseline). A real phone sends neither. The batch is still answered 202 with the counts
of everything it held.

### Source keys

Everything is stored as source `apple_health`, the source the [Apple Health export](./data-import.md#apple-health)
uses. The app names its sources `apple_health.phone` and, for sleep, also
`apple_health.phone.<installation id>`. A key of that last form must name the installation the credential was
paired with (its id is compared as the stored hash), else the batch is refused with 403 and nothing is
stored. Any other key is accepted as it is.

### What becomes what

A sample is either one HealthKit sample (`metadata.sample_kind` `raw_quantity`) or a completed calendar day's
total (`daily_aggregate`, or `aggregation` `daily_sum`). Samples of these types, in
the unit named, become metrics; one in another unit is treated as unmapped:

| `type_code`                              | Unit        | Metric                                             | Raw record kept |
| ---------------------------------------- | ----------- | -------------------------------------------------- | --------------- |
| `heart_rate`                             | `bpm`       | `heart_rate`                                       | no              |
| `resting_heart_rate`                     | `bpm`       | `resting_heart_rate`                               | yes             |
| `heart_rate_variability_sdnn`            | `ms`        | `hrv_sdnn`                                         | no              |
| `oxygen_saturation`                      | `%`         | `spo2` (0–100)                                     | no              |
| `respiratory_rate`                       | `brpm`      | `respiratory_rate`                                 | no              |
| `height`                                 | `cm`        | `height` (m)                                       | yes             |
| `weight`, `body_mass`                    | `kg`        | `weight`                                           | yes             |
| `lean_body_mass`                         | `kg`        | `lean_body_mass`                                   | yes             |
| `body_fat_percentage`                    | `%`         | `body_fat` (0–100)                                 | yes             |
| `body_temperature`                       | `°C`        | `body_temperature`                                 | yes             |
| `blood_pressure_systolic`, `…_diastolic` | `mmHg`      | `blood_pressure_systolic`, `…_diastolic`           | yes             |
| `blood_glucose`                          | `mg/dL`     | `blood_glucose` (mmol/L, ÷ 18.016)                 | no              |
| `vo2_max`                                | `mL/kg/min` | `vo2_max`                                          | yes             |
| `hydration`                              | `mL`        | `hydration`                                        | yes             |
| `running_power`                          | `watts`     | `power` (W)                                        | no              |
| `running_speed`                          | `m/s`       | `speed`                                            | no              |
| `running_stride_length`                  | `cm`        | `stride_length` (m)                                | no              |
| `running_ground_contact_time`            | `ms`        | `ground_contact_time`                              | no              |
| `running_vertical_oscillation`           | `cm`        | `vertical_oscillation`                             | no              |
| `steps`                                  | `count`     | `steps`, per minute or as the day's total          | no              |
| `distance_walking_running`               | `m`         | `distance`, per minute or as the day's total       | no              |
| `flights_climbed`                        | `count`     | `floors_climbed`, per minute or as the day's total | no              |
| `energy`, `active_energy`                | `kcal`      | `calories_active`, as the day's total only         | no              |
| `basal_energy`                           | `kcal`      | `calories_total` with the active energy, see below | no              |

These types become [catalogue metrics](./features/metric-catalog.md), added to your custom metrics on the first
value (see [Catalogue metrics](#catalogue-metrics)):

| `type_code`                         | Unit      | Metric                                      | Raw record kept     |
| ----------------------------------- | --------- | ------------------------------------------- | ------------------- |
| `body_mass_index`                   | `kg/m²`   | `bmi`                                       | yes                 |
| `waist_circumference`               | `cm`      | `waist_circumference`                       | yes                 |
| `skin_temperature`                  | `°C`      | `skin_temperature` (wrist temperature)      | yes                 |
| `walking_speed`                     | `m/s`     | `walking_speed`                             | no                  |
| `walking_step_length`               | `cm`      | `walking_step_length`                       | no                  |
| `walking_asymmetry_percentage`      | `%`       | `walking_asymmetry`                         | no                  |
| `walking_double_support_percentage` | `%`       | `walking_double_support`                    | no                  |
| `walking_steadiness`                | `%`       | `walking_steadiness`                        | no                  |
| `environmental_audio_exposure`      | `dBASPL`  | `ambient_sound_level` (dB)                  | no                  |
| `headphone_audio_exposure`          | `dBASPL`  | `headphone_sound_level` (dB)                | no                  |
| `stand_time`                        | `minutes` | `stand_time` (min), the day's total only    | as the daily record |
| `exercise_time`                     | `minutes` | `exercise_time` (min), the day's total only | as the daily record |

- A sample of the other types is a point at its start, written as the export import writes them: a point
  already there for the metric and time (or deleted here) stays, and a value not above zero is left out.
  Values are rounded to 3 decimals. Heart rate points queue the [calorie computation](./features/calories.md)
  over their span.
- A single sample of steps, distance or floors is spread over the minutes it covers, as the export import does:
  per minute, an iPhone's and an Apple Watch's counts (`metadata.healthkit_source_name`) are not added, the
  larger is kept, and a day another trusted source covers is left alone
  (see [How it works](./data-import.md#how-it-works)).

#### Daily totals

A completed day's total of steps, distance, floors or active energy is stored as that day's total, source
`apple_health_aggregate`, at the local midnight of `calendar_day` in `time_zone_identifier`, as Health
Connect's daily totals are (`health_connect_aggregate`): Apple Health has already counted the phone and the
watch once. It retires the `apple_health` per-minute points (and any import's) of that metric and day, and a
day with a total is counted from it (`dailyTotalCumulativeSources`). A total of 0 replaces the day's stored total,
but for a day without one it is not stored, as with Health Connect's totals; a corrected total, sent later under
the same id, replaces the stored one, as does the day's total sent under another time zone. A total with an
unknown day or time zone is kept only as a raw record. The newest time zone of a batch's totals becomes
the account's device time zone, unless you chose one by hand (`tz_follows_device` off), as the Android app's
daily totals do.

#### Energy

Energy is taken only as a completed day's total, never per sample. The day's active energy (`energy`, or
`active_energy`, its older name) is stored as that day's `calories_active` total, source
`apple_health_aggregate`, as the other daily totals are. The day's basal energy (`basal_energy`) is no metric of its
own (Aurboda's `calories_basal` is a rate, from Health Connect's basal metabolic rate), but the day's
`calories_total`, also `apple_health_aggregate`, is its active plus its basal energy. It is written whenever a batch
brings either of the two for a day and time zone and the other is known: from the same batch, or from the
`health_bridge_daily` raw record an earlier batch left (the most recently received one). A day with only one of the
two has no `calories_total` until the other comes.

These totals are always stored, and read only while **Apple Health (Health Bridge)** is chosen under "Calories
from" on Data sources > Aurboda (`energy_source: apple_health`); by default Aurboda's own calculation from heart rate
is read (see [Calorie Computation](./features/calories.md#calories-from-a-provider)).

#### Catalogue metrics

BMI, waist, wrist temperature, the walking metrics, sound exposure and stand and exercise time have no built-in
metric. They are stored as metrics of the [metric catalogue](./features/metric-catalog.md), source `apple_health`,
and each becomes one of your custom metrics the first time a batch brings a value of it, as when you add a value
yourself. A batch reads your custom metrics once and adopts the ones it writes in the same transaction as the
values.

- **Your own metric wins.** If you already have a metric of that name, the value goes to it, converted to its unit
  when the catalogue knows the conversion (a waist in `in`, say). If it cannot be converted (your `bmi` is a
  `score`), the type is not stored from that batch and is listed in the log with the types not stored; a value
  outside your metric's minimum and maximum is left out the same way.
- **Single samples** (BMI, waist, wrist temperature, the walking metrics, sound exposure) are points at their
  start, written as the other samples are; a value below zero is left out, and 0 is a reading (a 0 % walking
  asymmetry). Apple's sleeping wrist temperature is one value a night.
- **Stand and exercise time** are taken only from the completed day's total, never per sample: one point a day at
  the local midnight of `calendar_day` in `time_zone_identifier`, source `apple_health`, a corrected total
  replacing the day's earlier one, so a day is never counted twice. A single sample of them is not stored, but
  counted in the log, as single energy samples are. They are not counted metrics like steps: summing them per day
  gives the day's total because each day has one point.
- If a metric of that name is created in another unit while a batch is being stored, nothing of the catalogue
  metrics is written, the batch is answered 500 and the app sends it again.

#### Kept raw, and what is not stored

Each workout, sleep session and daily total is kept in `raw_records` too (source `apple_health`,
`record_type` `health_bridge_workout`, `health_bridge_sleep_session`, `health_bridge_daily`, the record as
received), and so is a sample of a type marked "yes" above or an unmapped point-in-time measurement
(`metadata.aggregation` `latest`) (`health_bridge_sample`). Streams are not: a watch writes thousands of heart rate, energy and step samples a day, and the raw records' `data` is
indexed. Instead, each stream sample written as a point (a mapped type marked "no" above, other than steps, distance
and floors) gets a row in the compact `health_bridge_stream_samples` table (its id, metric and time), so that its
deletion finds the point. Two stream samples of one metric with the same start time share one point, the first
value kept, and each has its row. A sample whose point the `export.zip` import already stored gets its row too.

Not stored: single energy, stand time and exercise time samples (`energy`, `active_energy`, `basal_energy`,
`stand_time`, `exercise_time`: only the days' totals are taken, see [Energy](#energy) and
[Catalogue metrics](#catalogue-metrics)), `dietary_*` and any other type not in the tables. Unmapped streams are
counted per type in the log, nothing more.

A `heart_rate_variability_sdnn` sample past the [plausibility limits](./health-connect.md#plausibility-limits)
(below 1 ms or above 300 ms) makes no point and no stream row, and is kept as a `health_bridge_sample` raw record
instead, so the limit can be applied again later. Its deletion then also deletes a `hrv_sdnn` point at the same
start time, which exists only if another sample shared that exact start, as for every type kept raw.

#### Workouts

A workout becomes an activity, source `apple_health`, its external id the app's `client_record_id`. Its type
comes from the HealthKit workout type the app names in snake case (`traditional_strength_training` →
`HKWorkoutActivityTypeTraditionalStrengthTraining` → `weightlifting`, `hiit` → high intensity interval
training), through the export import's table; one not in it, `other` or `healthkit_activity_<n>` is
`other_workout`. Its data holds `calories`, `distance` (rounded to 0.1), `duration_seconds`, the app's
`workout_type` and `source_detail: "health_bridge"`.

#### Sleep

A sleep session becomes a `sleep` activity with the stages of its intervals (awake 1, core 4, deep 5, REM 6,
as Health Connect numbers them; time in bed is left out), `minutes_asleep`, `minutes_awake` and
`source_name: "Health Bridge"`. A session without any asleep stage is no sleep (its raw record is kept).
A night whose deep sleep is past the [plausibility limits](./health-connect.md#plausibility-limits) keeps its
times and asleep/awake minutes, with its light, deep and REM stages turned into plain sleeping (2).

#### With the Apple Health export

The export import and Health Bridge store the same source, `apple_health`, under different external ids
(Health Bridge's all start with `hk-`). A workout is skipped when an `apple_health` activity the export import
stored has the same type and starts and ends within a minute of it; a sleep when such a sleep overlaps it by
more than half of the shorter of the two. The export import in turn skips an activity that is already there
with the same type, start and end, so whichever comes first, the workout or night is stored once. Among
Health Bridge's own records nothing is skipped: the app replaces a workout or a night by sending the new one
and deleting the old, in either order. Duplicates from other sources (Garmin, Oura, Health Connect) are not
skipped: supersession (`superseded_by`, see [Data storage](./data-storage.md)) picks one of them, as for any two
sources.

### Deletions

`deleted_records` are processed after the batch's records, and a record whose id is among them is not stored
from the same batch.

- A workout or sleep session is soft-deleted by its external id. A later upload of the same id does not bring
  it back. Supersession is computed again for its day, so a workout or night of another source that it had
  superseded shows again.
- A sample with a raw record (a point-in-time measurement): its metric point (source `apple_health`, at its
  time) is soft-deleted, so it stays gone, and the raw record is deleted. A daily total is left: the app sends
  a corrected total under the same id.
- A stream sample: its metric point is soft-deleted the same way, found through its row in
  `health_bridge_stream_samples`, which is deleted. Deleted heart rate queues the
  [calorie computation](./features/calories.md) over its span, before the rows go, so a batch sent again after
  that failed queues it again. Deleting either of two samples that share a point deletes that point, and
  deleting a sample whose point the `export.zip` import stored deletes that point. A sample of steps, distance or
  floors spread over its minutes, or one never stored, is left as it is.

Deleting or [editing](./features/metric-types.md#changing-or-deleting-it) a Health Bridge point in Aurboda (one
point at a time, `DELETE` or `PATCH /metrics/:metric`, or the `delete_metric` and `update_metric` tools, source
`apple_health`) also deletes its rows in `health_bridge_stream_samples`.

A workout or night that was skipped because the export import had already stored it (see
[With the Apple Health export](#with-the-apple-health-export)) cannot be deleted through the app later: the
deletion names the app's `hk-` id, and the stored row has the export's id. Delete it in Aurboda.

### Sleep baseline

A cursor of kind `anchored_sleep_baseline_reset` with value `v2:<epoch>` says that the batch's sleep sessions
are the phone's complete set: earlier ones not in it are gone. The app counts its epochs up from the Unix time
in milliseconds. Aurboda keeps the newest epoch it acted on per device (`sleep_reset_epoch`).

- A value that is not of the `v2:` kind (older versions of the app sent an unordered name): the batch is stored
  and nothing is replaced.
- A `v2:` value that does not parse, or a batch with a `v2:` reset cursor and no cursor of kind
  `anchored_sleep_sync`: 422.
- An epoch below the stored one: `409` with `minimum_reset_epoch`, and nothing is stored.
- The stored epoch again: the batch is stored, nothing replaced.
- A newer epoch (or the first) with no sleep sessions: stored, nothing replaced and the epoch not recorded (an
  empty set is not taken as authoritative).
- A newer epoch with sleep sessions: after storing them, the other live sleeps this installation of the app sent
  (source `apple_health`, external id `hk-sleep-…`, and the hash of the app's installation id as
  `installation_hash` in the night's `health_bridge_sleep_session` raw record) that start between the batch's
  earliest session start and latest session end are soft-deleted, then the epoch is recorded. Only within that
  span: a phone set to send a shorter history does not wipe older nights. The nights the installation sent
  before it was revoked and paired again are its own too. A night stored before nights named their installation
  is matched by the paired device's id, `device_id`, instead. A reinstall that gives the app a new installation
  id is another installation, whose reset leaves the earlier one's nights alone. With two iPhones paired to one
  account, a reset from one keeps the other's nights. Two iPhones that send the same night (Health synced
  through iCloud) send it under the same id, so it is one sleep, and the one that sent it last owns it.

Every other cursor kind is the app's own bookkeeping: checked by the schema, counted in the answer, otherwise
ignored.

## What is stored

In the central database (see [Data storage](./data-storage.md)), and only as SHA-256 hashes: the
invitation secret, the device credential, and the app's installation id; and per device the sleep baseline
epoch last acted on. The invitation itself, with its secret, exists only in the answer you got. Deleting the
account deletes its invitations and devices. What the app uploads is stored in your own database, as described
[above](#uploading-batches); revoking a device keeps it.

## Limits

- An invitation expires after 20 minutes.
- At most 10 open (unexpired, unredeemed) invitations per user.
- At most 20 paired devices per user; pairing a twenty-first installation is refused.
- At most 5 redeem attempts at once per client address, then 5 a minute, answered
  `429 {"error":"pairing_rate_limited"}` with a `Retry-After` header (see [Rate limits](admin.md#rate-limits)).
- A batch is at most 5,000,000 bytes, and each of its arrays at most 50,000 entries. The byte limit is checked
  on `Content-Length`; a body sent without one is bounded by the server's general 10 MB JSON limit.

## No manual codes

The app can also pair by a 15-character code typed in by hand. It sends that code to `/v1/pairing/redeem`
at the root of the server, which is not where Aurboda's API lives (it is under `/api`), so Aurboda issues
no codes and refuses one like any invalid invitation. Use the link or the QR code.

## On a local network

`server_url` is the base URL the iPhone reaches this API at; it defaults to the server's `API_BASE_URL`. The
setup page sends the API address of the page it is open on, so open Aurboda by the address the iPhone will use. A
self-hosted installation is often reached at an address `API_BASE_URL` does not name, such as
`http://192.168.1.10:8080/api`: give that address as `server_url` and the invitation points the app there.
It must be `http` or `https`, with a host and no credentials, query or fragment.

iOS allows plain HTTP only to IP addresses, `.local` names and single-label host names (like
`http://nas:8080/api`). Any other host needs HTTPS.

The setup page warns, and still lets you create the code, when the address cannot work from a phone:

- **Only this computer can reach it**: the page is open on `localhost` (or a `*.localhost` name), `127.x.x.x`,
  `[::1]` or `0.0.0.0`.
  Only a simulator on the same machine can pair; open Aurboda by its local network address instead.
- **iOS refuses unencrypted HTTP to it**: an `http://` address whose host is a name with a dot that does not
  end in `.local`. Open Aurboda over HTTPS, or by its IP address.
