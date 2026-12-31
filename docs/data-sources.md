# Data Sources

Aurboda aggregates health, productivity, and location data from multiple sources. Each data source has its own setup requirements and sync mechanisms.

You connect sources from **Setup → Data sources** in the web app's menu, one page per source with its own setup steps; the Android app adds Health Connect and Bluetooth heart rate sensors. Connect whatever you already use, one is enough to start. The table below links each source's own page, which covers what is synced, the setup and how the sync works.

## Overview

<!-- BEGIN:data-sources -->

| Source                                                 | Data Types                                                                                                                                                                                                                                               | Sync Method                                                                                       | Admin Setup                                                                                       | User Setup                                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [**Android Health Connect**](./health-connect.md)      | Heart rate, HRV, sleep, exercise (60+ types), mindfulness/meditation sessions, menstruation, sexual activity, steps, weight, SpO2, VO2 max, calories, and more                                                                                           | Push from Android app                                                                             | None                                                                                              | Install Android app                                                              |
| **BLE Sensors**                                        | Real-time heart rate, HRV (Polar H10, etc.) and steps (Zwift RunPod, etc.)                                                                                                                                                                               | Live via Android app                                                                              | None                                                                                              | Pair sensor in Android app                                                       |
| [**Phone sensors**](./phone-sensors.md)                | Ambient light, air pressure, temperature, humidity and sound level from the phone's own sensors                                                                                                                                                          | Recorded in the background by the Android app                                                     | None                                                                                              | Turn on in the Android app, under Sync                                           |
| [**Oura Ring**](./oura.md)                             | Sleep stages/scores, readiness, resilience, cardiovascular age, HRV, heart rate through the day, steps, activity score, SpO2, stress, workouts, meditation, tags                                                                                         | Pull (API) + Push (webhooks); export import                                                       | OAuth credentials (env vars)                                                                      | OAuth connect, or the data export from the Oura membership hub                   |
| [**Garmin Connect**](./garmin.md)                      | Daily summary, HR, HRV, sleep, stress, body battery, activities, strength sets, SpO2, respiration, training readiness; with a Personal API key also weight and body composition, hydration, fitness age, heart rate zones, nutrition and menstrual cycle | Pull (login session and/or Personal API key); Connect with Garmin (OAuth) for push; export import | None; Developer Program credentials for Connect with Garmin (Personal API keys can be turned off) | Connect with Garmin, Garmin credentials, a Personal API key, or any combination  |
| [**Strava**](./strava.md)                              | Activities with per-second heart rate, GPS routes, cadence, and power                                                                                                                                                                                    | Pull (API) + Push (webhooks); archive import                                                      | OAuth credentials (admin)                                                                         | OAuth connect                                                                    |
| [**Google (Fit and Health)**](./data-import.md#google) | Fitbit history (heart rate, steps, sleep, exercises, GPS) and Google Fit sessions, heart rate and locations                                                                                                                                              | Archive import (Google Takeout)                                                                   | None                                                                                              | Export from Google Takeout                                                       |
| [**Polar Flow**](./data-import.md#polar-flow)          | Training sessions (heart rate, speed, cadence, elevation, GPS routes), daily steps, sleep, weight and fitness-test VO2max                                                                                                                                | Archive import (Polar Flow data export)                                                           | None                                                                                              | Download your data at account.polar.com                                          |
| [**Apple Health**](./data-import.md#apple-health)      | iPhone and Apple Watch history: heart rate, HRV, steps, distance, body measurements, blood pressure, SpO2, sleep stages, workouts with routes, mindful sessions                                                                                          | Archive import (the Health app export)                                                            | None                                                                                              | Export All Health Data in the Health app                                         |
| [**Health Bridge**](./health-bridge.md)                | iPhone and Apple Watch data, continuously: heart rate, HRV, SpO2, steps, distance, body measurements, blood pressure, wrist temperature, walking metrics, sound exposure, stand and exercise time, sleep stages, workouts                                | Push (the Health Bridge iPhone app)                                                               | None                                                                                              | Pair the app from Data sources                                                   |
| [**Withings**](./withings.md)                          | Weight and body composition, blood pressure, heart rate, SpO2, temperature, VO2 max; from the export also sleep with stage durations, daily steps and distance                                                                                           | Pull (API) + Push (notifications); export import                                                  | OAuth credentials (Admin Settings)                                                                | OAuth connect, or download your data in the Withings app                         |
| [**Zero**](./data-import.md#zero)                      | Fasts with exact start and end, and the fasting goal                                                                                                                                                                                                     | Archive import (Zero data export)                                                                 | None                                                                                              | Request your data export from Zero                                               |
| [**Activity files**](./data-import.md#activity-files)  | Workouts from any device or app (Suunto, Coros, Wahoo, Zwift, bike computers): heart rate, cadence, power, speed, elevation, GPS routes                                                                                                                  | Archive import of FIT, GPX and TCX files (gzipped or in ZIPs)                                     | None                                                                                              | Export the files from the device or app                                          |
| [**Dropbox (activity files)**](./dropbox.md)           | Workouts from the FIT, GPX and TCX files apps save to Dropbox (Wahoo, among others): heart rate, cadence, power, speed, elevation, GPS routes                                                                                                            | Pull (Dropbox API, one chosen folder)                                                             | Dropbox app key and secret (admin setting)                                                        | OAuth connect, choose the folder                                                 |
| [**Wahoo**](./wahoo.md)                                | Workouts recorded with Wahoo devices and apps, from their FIT files: heart rate, cadence, power, speed, elevation, GPS routes                                                                                                                            | Pull (Wahoo Cloud API) + Push (webhooks)                                                          | Wahoo client ID and secret (admin setting)                                                        | OAuth connect                                                                    |
| [**Gravl**](./gravl.md)                                | Strength workouts with per-set exercise, weight, reps, RPE and set type                                                                                                                                                                                  | Pull (API) + on Health Connect arrival                                                            | Optional OAuth app (admin setting)                                                                | Personal token, or OAuth connect when configured                                 |
| [**OwnTracks**](./owntracks.md)                        | GPS locations, geofences, place visits                                                                                                                                                                                                                   | Push (HTTP mode)                                                                                  | None                                                                                              | OwnTracks app config                                                             |
| [**Home Assistant**](./home-assistant.md)              | GPS locations and zones from the Home Assistant companion app, place visits                                                                                                                                                                              | Pull (API)                                                                                        | None                                                                                              | Home Assistant URL, long-lived token, tracker entity                             |
| [**Weather (Open-Meteo)**](./open-meteo.md)            | Hourly weather (condition, temperature, precipitation, wind) where you were                                                                                                                                                                              | Pull (API), from your rounded location history                                                    | None                                                                                              | Turn on weather                                                                  |
| [**RescueTime**](./rescuetime.md)                      | App/website usage, productivity scores, categories                                                                                                                                                                                                       | Pull (API)                                                                                        | None                                                                                              | API key                                                                          |
| [**ActivityWatch**](./activitywatch.md)                | App/window usage per device (desktop and Android)                                                                                                                                                                                                        | Push (agent script)                                                                               | None                                                                                              | Install AW + push agent or enable in Aurboda Android app                         |
| [**Last.fm**](./lastfm.md)                             | Music scrobbles with auto-generated tags from configurable rules                                                                                                                                                                                         | Push from scrobbler apps (ListenBrainz or Last.fm protocol); Pull (API)                           | None to receive; API key (admin setting) to pull                                                  | API token in the scrobbler app, or Last.fm username                              |
| [**Media players (MPRIS)**](./media.md)                | Video, music and podcast plays with URL, played time and track length (Linux desktop)                                                                                                                                                                    | Push (logger script)                                                                              | None                                                                                              | Run the MPRIS logger + push script                                               |
| [**Calendars (ICS)**](./calendars.md)                  | Calendar events imported as tags (Google Calendar, Outlook, iCloud, Nextcloud, etc.)                                                                                                                                                                     | Pull (ICS fetch)                                                                                  | None                                                                                              | ICS URL(s)                                                                       |
| [**Nextcloud**](./nextcloud.md)                        | Calendar events imported as tags, from the calendars you choose; birthdays and anniversaries of the contacts you choose; workouts from the FIT, GPX and TCX files in a folder you choose                                                                 | Pull (CalDAV, CardDAV, WebDAV)                                                                    | None                                                                                              | Sign in at your Nextcloud, choose the calendars, contacts and folder             |
| [**Cronometer**](./features/meals.md#cronometer)       | Meals with their macros and ~50 micronutrients, and the days logged completely                                                                                                                                                                           | CSV import (Import history tab, REST or MCP)                                                      | None                                                                                              | Export the CSV from Cronometer and import it under Data sources → Import history |
| [**Livsmedelsverket**](./livsmedelsverket.md)          | Canonical food library: 2,500+ Swedish foods with macros + micros (per 100 g)                                                                                                                                                                            | One-shot bulk import (UI button)                                                                  | None                                                                                              | Click "Import from Livsmedelsverket" on /food-items                              |
| [**Open Food Facts**](./openfoodfacts.md)              | Branded products by barcode (EAN/UPC): name, brand and nutrients per 100 g                                                                                                                                                                               | On demand per barcode, cached 90 days                                                             | None                                                                                              | Type or paste a barcode on /food-items or in a meal                              |
| [**Check-ins**](./features/check-ins.md)               | Answers to your own check-in forms (scales, numbers, yes/no, choices) logged as metrics or activities (e.g. medication, supplements)                                                                                                                     | Web UI, REST API, or MCP; scheduled forms notify when due                                         | None                                                                                              | Build a form or copy a template                                                  |
| [**Tests**](./features/tests.md)                       | Reaction time (median, lapses, false starts) and memory span from Aurboda’s own built-in tests                                                                                                                                                           | Web UI (also in the Android app)                                                                  | None                                                                                              | Take a test under Log → Tests                                                    |
| **Manual Entry**                                       | Any metric, tag, activity, meal, or note                                                                                                                                                                                                                 | Web UI, REST API, or MCP                                                                          | None                                                                                              | —                                                                                |

<!-- END:data-sources -->

## Data sources page

The web page `/data-sources` (embedded in the Android app's More tab) lists what you collect before where it comes from:

- **What you collect**: one row per kind of data (location, sleep, heart rate and HRV, steps, workouts, strength sets, readiness and stress, body measurements, screen time on a computer and on a phone, music, calendar, weather, your own logging), with the active sources that bring it, or the sources that could when none does.
- **Sources by group**: a card per source under its heading (health and sleep, workouts, location, screen time, music, calendar, your own logging), with a chip for each kind it brings and its status.

For two kinds one source is enough, since a second sends the same data again: **location** (Home Assistant and OwnTracks both send your phone's position) and **screen time on a computer** (ActivityWatch on the desktop and RescueTime). When two such sources are active, the page warns under that kind, and the setup pages of OwnTracks, Home Assistant, ActivityWatch (Desktop) and RescueTime say so before you set up a second one. Other kinds, such as sleep from both Oura and Garmin, are listed without a warning.

A source counts as active as follows: Oura, Garmin, Strava, Gravl, Withings, Dropbox, Wahoo, [Nextcloud](./nextcloud.md) and Last.fm when connected (Last.fm also when a scrobbler app [sent it plays](./lastfm.md#scrobble-straight-to-aurboda) in the last 7 days); Home Assistant when its URL, token and entity are set; Weather (listed under location, since it is looked up from your location history) when it is turned on; OwnTracks, ActivityWatch and media players (MPRIS) when they delivered data in the last 7 days; RescueTime when it has a key and delivered data in the last 7 days (a key alone is _configured_); the Android app when Health Connect records arrived in the last 30 days; [Health Bridge](./health-bridge.md) (Apple Health, listed under health and sleep) when an iPhone is paired; Calendars when one is added. Media players have no setup page of their own; their card links to [media.md](media.md). The server works this out, so the REST API (`GET /data-sources/overview`) and MCP (`get_data_sources_overview`) answer the same as the page.

## Import

History from a service's data export (so far the [Strava account archive](./data-import.md#strava), the
[Garmin Connect export](./data-import.md#garmin-connect), the [Google Takeout export](./data-import.md#google)
of Google Fit and Google Health, the [Polar Flow data export](./data-import.md#polar-flow), the
[Apple Health export](./data-import.md#apple-health), the [Oura data export](./data-import.md#oura), the
[Withings data export](./data-import.md#withings), a [Last.fm scrobbles export](./data-import.md#lastfm) and the
[Zero data export](./data-import.md#zero)) and
[activity files](./data-import.md#activity-files) (FIT, GPX and TCX from any device) are brought in from
**Data sources → Import history**, without an API connection. The browser reads the archive or the files and sends only
the files the import reads; what is already in Aurboda, from any source, is skipped. See
[data-import.md](./data-import.md). The same tab links to the [Cronometer](./features/meals.md#cronometer)
CSV import, the lab report import from a spreadsheet, the ActivityWatch categories import and, for admins, the
Livsmedelsverket food library.

## Sync Behavior

**Pull-based sources** (Oura, Garmin, Strava, RescueTime, Last.fm, Calendars, [Nextcloud](./nextcloud.md), Gravl, Withings, [Dropbox](./dropbox.md), [Wahoo](./wahoo.md), Home Assistant, Weather) support:

- **Manual sync** via REST API (`POST /api/sync/{provider}`) or the MCP tool `sync_source` with the `provider`
- **Background polling**: a scheduler ticks every 5 minutes and syncs whatever is older than its poll interval. The interval is a user setting, `sync_intervals`, keyed by provider (`gravl`, `garmin`, `oura`, `rescuetime`, `lastfm`, `calendar`, `nextcloud`, `dropbox`, `wahoo`, `home_assistant`, `weather`, `withings`) with `default` as the fallback; the server default is 30 minutes (10 for [Home Assistant](./home-assistant.md), 60 for [Withings](./withings.md), which never polls more often than every 10 minutes, 180 for [Weather](./open-meteo.md)). Set it per source on that source's page under Data Sources, or the default on the Data Sources page. Five minutes is the smallest interval, 24 hours the largest. Sources the user has not connected are skipped without any audit entry or sync state. A second per-source setting, `sync_stale_days`, says when a source that has gone quiet raises an alert; see [Sync alerts](#sync-alerts).
- **Auto-sync before queries** with the same interval, so a query never reads data staler than the user's setting even if the scheduler is off (no job queue). Home Assistant and Weather are the exceptions: they are polled by the scheduler and synced by hand only.
- **Full resync** option to re-fetch historical data
- **Sync state tracking** per provider with rate limit handling

**Triggered enrichment** ([#1080](https://github.com/fiddur/aurboda/issues/1080)): when the Android app delivers a Health Connect session written by an app we also sync directly — Garmin Connect (`com.garmin.android.apps.connectmobile`) or Gravl (`com.liteup.getgains`) — the session is stored under that provider's identity and an enrichment job fetches the provider's own detail right away (Gravl's sets, Garmin's summary + per-second detail, Garmin's sleep record). Polling remains the fallback for devices without Health Connect and for edits made after the fact. See [Health Connect → Source identity](./health-connect.md#source-identity). Sleep sessions written by Sleep as Android (`com.urbandroid.sleep`) get a source of their own too, without an enrichment job, see [Health Connect → Sleep as Android](./health-connect.md#sleep-as-android).

**Push-based sources** (ActivityWatch, Health Connect, OwnTracks) receive data from agents/apps:

- Data is sent by a local agent or app via `POST /api/sync/{provider}`
- ActivityWatch tracks last push time per device. If the local ActivityWatch API requires a key, configure it on each device.
- No auto-sync (agent controls the schedule)

**Health Bridge** pushes too, from the iPhone app to its own endpoints (`POST /api/health-bridge/v1/batches`)
with a per-device credential it got by pairing; iOS decides when its background sync runs. See
[Health Bridge](./health-bridge.md).

**Garmin's Developer Program** (Connect with Garmin) pushes too, but from Garmin's servers to one secret
URL the admin registers with Garmin, as the user's device syncs; each summary type received leaves a
`garmin_push` sync state. Once it delivers a data type, the automatic pull through the login or key
leaves that type to it (a manual sync still fetches everything). See [Garmin → Data pushed by Garmin](./garmin.md#data-pushed-by-garmin).

Check sync status:

- REST: `GET /api/sync/status` (all providers, or `?provider=gravl` etc.) or `GET /api/sync/{provider}/status`
- MCP: `get_sync_status()` (all providers, or `provider: "gravl"` etc.)

Garmin and Oura report no states while the source is not connected (neither a Garmin login nor a Personal API key, no Oura token), which also hides rows that releases before [#1293](https://github.com/fiddur/aurboda/issues/1293) left on users who never connected ([#1299](https://github.com/fiddur/aurboda/issues/1299)).

A `syncing` status that has not changed for 15 minutes reads as `idle`: a pull that a server restart cut short never writes its result, and the next run would otherwise be the first to clear it. Strava and Garmin are the exceptions: Strava's queued sync and a Garmin full resync can run for longer than that, and Garmin's `syncing` row is what keeps a second sync from starting.

### Sync alerts

Two [notifications](./features/notifications.md#sync-alerts) say when a source stops bringing data in.
An hourly job (cron `7 * * * *`) checks every account that is not read-only:

- **`sync_auth_failed`**: a connected source's sync was refused, once per refusal streak. A sync that
  works again ends the streak. What counts as refused:
  - Oura, Strava, Dropbox and Wahoo: the refresh token was turned down (`invalid_grant` from Oura, Dropbox
    and Wahoo, an error naming the refresh token from Strava), recorded as `oauth_tokens.refused_at`. Oura's
    401/403 on a single data type is a missing scope or membership and does not count.
  - Garmin: the login session answered 401 (a 403 is usually Cloudflare and does not count), or the
    Connect with Garmin grant was turned down. A Personal API key that is refused or expired stays with
    `garmin_key_expiring`.
  - Gravl, Home Assistant, calendars: a 401 or 403 (and Gravl's `invalid_grant`), recorded as
    `sync_state.auth_failed_at`.
  - Nextcloud: a 401 on its calendars, contacts or activity files, recorded as `sync_state.auth_failed_at`. A 403 on one calendar is
    about that calendar and does not count.
  - Withings: an invalid or revoked token (Withings statuses 100, 101, 102, 200 and 401) or a refused
    refresh, recorded as `oauth_tokens.refused_at` and `sync_state.auth_failed_at`.
  - RescueTime: a 401/403, or an answer whose error text mentions the key.
  - Last.fm: a 401/403 with Last.fm's error code 17 (a private profile). Every other code, such as
    10 or 26 or the "Pro Required" Last.fm has answered since December 2026, is about the server's own
    API key, an admin matter, and shows Last.fm's message on the sync status instead.

  The automatic sync holds back on a refused source, so that a wrong key is not sent every few minutes. Gravl,
  Home Assistant, Last.fm and RescueTime are tried again every six hours, a calendar with a sign-in and
  Nextcloud not at all. New credentials end the wait, and a manual sync always tries.

- **`sync_stale`**: a connected source that has delivered data sent nothing for N days, once per quiet
  period; new data ends it. Not raised while the source's sync is being refused.
  For Aurboda Android it is also raised when one app stops writing a type of data to Health Connect while other
  data still arrives. A daily job checks that; see
  [When one app or type stops](./health-connect.md#when-one-app-or-type-stops).

A third, **`implausible_values`**, says when Health Connect or Health Bridge brought a value that cannot be
true, which was left out; see [Plausibility limits](./health-connect.md#plausibility-limits).

"Connected" and "last data" per source:

| Source                            | Connected when                                     | Last data                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Oura, Garmin, Strava, Gravl       | Connected on its page                              | Newest raw record from it ¹                                                                                                                                  |
| Withings                          | Connected on its page                              | Newest Withings measurement                                                                                                                                  |
| Last.fm                           | A username is set and the server has a Last.fm key | Newest scrobble ¹                                                                                                                                            |
| RescueTime                        | A key is set                                       | Newest RescueTime screen time                                                                                                                                |
| Home Assistant                    | URL, token and entity are set                      | Newest Home Assistant location                                                                                                                               |
| Calendars                         | At least one calendar is added                     | The last fetch that returned events (`received_at`, since an event's own time can be in the future)                                                          |
| Nextcloud                         | Connected on its page                              | None: its events arrive as `calendar` events, its contacts' dates go to people and its files arrive as `aurboda` activities, so it never raises `sync_stale` |
| Health Bridge                     | At least one iPhone is paired                      | Newest Apple Health record ¹ or daily total                                                                                                                  |
| Aurboda Android                   | It has delivered recently                          | Newest Health Connect record ¹ or daily total                                                                                                                |
| OwnTracks                         | It has delivered recently                          | Newest OwnTracks location                                                                                                                                    |
| Dropbox                           | Connected on its page                              | None: its files arrive as `aurboda` activities, so it never raises `sync_stale`                                                                              |
| Wahoo                             | Connected on its page                              | None: its files arrive as `aurboda` activities, so it never raises `sync_stale`                                                                              |
| ActivityWatch (Desktop / Android) | It has delivered recently                          | Newest desktop / mobile ActivityWatch screen time                                                                                                            |

¹ By the record's own time or, when later, when it first arrived (`raw_records.first_received_at`). An activity
that arrives a week late, or a backlog uploaded oldest first, therefore counts as new, while records that are only
read again do not.

N defaults to 3 days for pulled sources and 7 for pushed ones (Aurboda Android, Health Bridge,
OwnTracks and both ActivityWatch sources). Set it on the source's page under Data Sources ("Tell me
after … days without data"; empty or 0 turns it off), or through the user setting `sync_stale_days`:
a map from data source id to whole days 0–365, merged per key, where `0` is off, `null` on a key goes
back to the default and `null` for the whole field resets every source. REST: `PATCH /api/user/settings`
with `{ "sync_stale_days": { "strava": 7 } }`; MCP: `update_user_settings` with the same field.
Reading the settings (`GET /api/user/settings`, `get_user_settings`) answers the effective days for every
source. Strava and Gravl only bring workouts, so a few rest days can be quiet; raise their N if that
is your rhythm. Home Assistant records a state only when the tracker's state or an attribute changes,
so a phone that stays in one place brings no new position and can look quiet; raise its N or turn the
alert off if you stay put for days. Weather, media players (MPRIS) and Aurboda itself raise neither alert.

Only data from the last N + 7 days is looked at, where N is the longest set for any source: a source
quieter than that was either already alerted or never delivered. Pushed sources without a connection record (Aurboda Android, OwnTracks,
ActivityWatch) count as connected while they have delivered within that window, so uninstalling one
on purpose alerts once; set its N to 0 to stop that.

## Data Storage

All sources feed into a common data model:

- **`time_series`** -- Timestamped metric values (HR, weight, steps, etc.)
- **`activities`** -- Duration-based or point-in-time events: sleep, exercise (and its Health Connect subtypes such as running or yoga), meditation, nap, and anything of a custom type, including what you log yourself, Oura tags, Last.fm rule tags and calendar events (these were once a separate `tags` table, which is now migrated into activities)
- **`productivity`** -- App/website usage records (from RescueTime and ActivityWatch)
- **`locations`** -- GPS coordinates (from OwnTracks and Home Assistant, plus activity tracks from Garmin, Strava, the Polar Flow and Apple Health imports and imported activity files)
- **`raw_records`** -- Original data preserved in full JSON form

See [data-storage.md](./data-storage.md) for the complete data model.

## GPS Precedence

Several sources write to `locations`: OwnTracks streams phone positions continuously and [Home Assistant](./home-assistant.md) delivers them by pull, while [Garmin](./garmin.md), [Strava](./strava.md), the [Polar Flow import](./data-import.md#polar-flow) and the [Apple Health import](./data-import.md#apple-health) contribute a GPS track per activity. A watch or bike computer fixes position far more accurately than a phone in a pocket, and keeping both would interleave two tracks into one zig-zagging path.

So when an activity brings its own GPS track, locations from **passive** sources are soft-deleted for the activity's **whole span** -- not merely the range the track covers, since the track's first and last fixes usually sit inside the activity. The track may overhang the span by up to 5 minutes (clock skew between the activity row and the detail response); beyond that it is clamped, so one bogus timestamp cannot widen the range. The number of points superseded is recorded in the audit log.

Home Assistant positions arrive by pull, possibly after the activity's track was written, when that soft-delete has already run. So each Home Assistant sync also soft-deletes the `home_assistant` points in its window that fall inside a finished, live activity with a row in `activity_tracks` from Garmin, Strava, Polar or Apple Health, and reports the count in its result (`locations_superseded`) and the audit log.

**Activity-track sources never supersede each other.** Garmin, Strava, Polar and Apple Health tracks of the same session describe the same route within GPS error, so overlaying two of them is cosmetic -- whereas letting them delete each other is not: Strava downsamples to 60-second intervals while Garmin keeps every sample, and neither integration revisits an activity once synced, so "last sync wins" would permanently demote a full-resolution track to a coarse one. All are kept.

Activity tracks (one line per activity and source in `activity_tracks`, see [Routes and segments](./features/routes-and-segments.md)) are stored separately and are not subject to precedence.

Points are only ever soft-deleted (`locations.deleted_at`), never removed, but re-inserting them does not bring them back -- both insert paths use `ON CONFLICT DO NOTHING`. To restore a superseded track, clear `deleted_at` directly.

## Adding a data source

[adding-a-data-source.md](./adding-a-data-source.md) lists the touch points of a new OAuth data source and the
shared building blocks that cover each.
