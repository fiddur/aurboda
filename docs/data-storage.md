# Data Storage Architecture

## Overview

Aurboda uses PostgreSQL with a **per-user database** architecture for strong data isolation. Each user gets their own database (`aurboda_{username}`) containing all their health and activity data.

This document describes the hybrid schema design that balances flexibility for diverse data sources with query performance for time-series analytics.

## Design Principles

1. **Raw data preservation** - All incoming data is stored in original form for audit and reprocessing
2. **Normalized metrics** - Common measurements are denormalized into a unified time-series table for fast queries
3. **Structured where beneficial** - Data with known schemas (lab results, activities) get dedicated tables
4. **Spatial support** - Location data uses PostGIS for efficient geospatial queries
5. **Source tracking** - All data tracks its origin for filtering and debugging

## Schema

### Core Tables

#### `raw_records` - Universal Data Sink

Stores all incoming data in original form. This is the source of truth.

```sql
CREATE TABLE raw_records (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL,  -- 'health_connect', 'oura', 'garmin', 'rescuetime', etc.
    record_type     VARCHAR(100) NOT NULL, -- 'HeartRateRecord', 'SleepSessionRecord', etc.
    external_id     VARCHAR(255),          -- Original ID from source (for deduplication)
    recorded_at     TIMESTAMPTZ NOT NULL,  -- When the measurement was taken
    received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(), -- When we last received it
    data            JSONB NOT NULL,        -- Full original payload
    first_received_at TIMESTAMPTZ DEFAULT NOW(), -- When we first received it; NULL for a row from before the column

    CONSTRAINT unique_source_record UNIQUE (source, record_type, external_id)
);

CREATE INDEX idx_raw_records_source_time ON raw_records (source, recorded_at);
CREATE INDEX idx_raw_records_type_time ON raw_records (record_type, recorded_at);
CREATE INDEX idx_raw_records_data ON raw_records USING GIN (data);
CREATE INDEX idx_raw_records_source_first_received ON raw_records (source, first_received_at)
    WHERE first_received_at IS NOT NULL;
```

**Use cases:**

- Audit trail of all received data
- Reprocessing if normalization logic changes
- Debugging data issues
- Storing data types we don't yet have specialized handling for

#### `time_series` - Normalized Metrics

Single-value measurements over time, optimized for charting and aggregation.

```sql
CREATE TABLE time_series (
    time            TIMESTAMPTZ NOT NULL,
    metric          VARCHAR(50) NOT NULL,  -- 'heart_rate', 'weight', 'steps', 'hrv', etc.
    value           DOUBLE PRECISION NOT NULL,
    unit            VARCHAR(20) NOT NULL,  -- 'bpm', 'kg', 'count', 'ms', etc.
    source          VARCHAR(50) NOT NULL,  -- Origin system
    deleted_at      TIMESTAMPTZ,           -- Soft delete
    updated_at      TIMESTAMPTZ DEFAULT NOW(),  -- When the value last changed (NULL for rows from before it was tracked)

    PRIMARY KEY (time, metric, source)
);

CREATE INDEX idx_time_series_metric_time ON time_series (metric, time DESC);
```

A deleted point keeps its row with `deleted_at` set, and a later write of the same time, metric and source leaves
it deleted, so a sync does not bring back what the user deleted or [edited](features/metric-types.md#changing-or-deleting-it).
Only a value the user gives by hand (`add_metric`, or an edit) at such a time makes the row live again.

The sources `health_connect_aggregate` and `apple_health_aggregate` hold one deduplicated total per day of a
cumulative metric (steps, distance, floors), at the local midnight of the day: Health Connect's from the Android
app, Apple Health's from [Health Bridge](health-bridge.md#daily-totals). A day with such a total is counted from
it, and an import's per-minute points of that metric and day are retired (`dailyTotalCumulativeSources` in
`packages/api-spec/src/schemas/common.ts`).

`daily_total_days` (`source`, `metric`, `date`, `time`, keyed by the first three) records the instant each
provider's daily total of a date was stored at: the two sources above and Garmin's daily values (source
`garmin`: the daily summary's totals, resting heart rate, stress and SpO2). A total sent again for the date at
another instant, as after travel, deletes the row at the recorded one before it is written, so a day holds one
total per source. When a date of the two daily-total sources is first recorded, their rows of that metric within
12 hours of it that no date records are deleted too: the same total stored before the index, perhaps in another
zone. The date's index row is claimed first, so two first writes of one date cannot each leave a row.

**Supported metrics:**
| Metric | Unit | Sources |
|--------|------|---------|
| `heart_rate` | bpm | health_connect, oura, garmin |
| `resting_heart_rate` | bpm | oura, garmin |
| `hrv_rmssd` | ms | health_connect, oura, garmin |
| `hrv_sdnn` | ms | apple_health |
| `weight` | kg | health_connect, manual, garmin |
| `body_fat` | percent | health_connect, garmin |
| `steps` | count | health_connect, health_connect_aggregate, apple_health, apple_health_aggregate, garmin, oura |
| `calories_active` | kcal | health_connect, garmin |
| `calories_total` | kcal | health_connect, garmin |
| `spo2` | percent | health_connect, oura |
| `respiratory_rate` | brpm | oura |
| `activity_score` | score | oura |
| `stress_high_sec` | sec | oura |
| `recovery_high_sec` | sec | oura |
| `hydration` | mL | garmin |
| `fitness_age` | years | garmin |
| `body_temperature` | celsius | health_connect |
| `blood_glucose` | mmol/L | health_connect |
| `blood_pressure_systolic` | mmHg | health_connect |
| `blood_pressure_diastolic` | mmHg | health_connect |

#### `activities` - Time-Ranged Events

Events with duration: sleep sessions, workouts, meditation, etc.

```sql
CREATE TABLE activities (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL,
    activity_type   VARCHAR(50) NOT NULL,  -- 'sleep', 'exercise', 'meditation', etc.
    start_time      TIMESTAMPTZ NOT NULL,
    end_time        TIMESTAMPTZ,           -- NULL for ongoing activities
    title           VARCHAR(255),
    notes           TEXT,
    data            JSONB,                 -- Type-specific details (sleep stages, exercise route, etc.)

    CONSTRAINT unique_activity UNIQUE (source, activity_type, start_time)
);

CREATE INDEX idx_activities_type_time ON activities (activity_type, start_time DESC);
CREATE INDEX idx_activities_time_range ON activities (start_time, end_time);
```

**Activity types:**

- `sleep` - Sleep sessions with stages (awake, light, deep, rem)
- `exercise` - Workouts with exercise type, distance, calories
- `meditation` - Meditation/mindfulness sessions
- `nap` - Daytime sleep

**Example data JSONB for sleep:**

```json
{
  "stages": [
    { "stage": "light", "start": "2024-01-15T23:00:00Z", "end": "2024-01-15T23:45:00Z" },
    { "stage": "deep", "start": "2024-01-15T23:45:00Z", "end": "2024-01-16T01:00:00Z" }
  ],
  "efficiency": 0.92,
  "latency_minutes": 12
}
```

#### `locations` - GPS Data (PostGIS)

Location tracking with geospatial support.

```sql
CREATE TABLE locations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL DEFAULT 'owntracks', -- owntracks, home_assistant, garmin, strava
    time            TIMESTAMPTZ NOT NULL,
    location        GEOGRAPHY(POINT, 4326) NOT NULL,
    accuracy        DOUBLE PRECISION,      -- Horizontal accuracy in meters
    altitude        DOUBLE PRECISION,      -- Meters above sea level
    velocity        DOUBLE PRECISION,      -- Speed in km/h (OwnTracks' vel unit)
    regions         VARCHAR[] DEFAULT '{}', -- Named regions / Home Assistant zone the device is in
    deleted_at      TIMESTAMPTZ,           -- Soft delete (superseded by an activity's GPS track)

    CONSTRAINT unique_location UNIQUE (source, time)
);

CREATE INDEX idx_locations_time ON locations (time DESC);
CREATE INDEX idx_locations_geo ON locations USING GIST (location);
```

Reads must filter `deleted_at IS NULL`: when an activity carries its own GPS track, passive tracking for the activity's span is soft-deleted rather than removed. See [GPS Precedence](./data-sources.md#gps-precedence).

#### `activity_tracks` - One GPS Line per Activity (PostGIS)

The full-resolution track of an activity, one row per activity and source. `locations` keeps its points as before; this is an additional copy as a line, which route and segment matching run on. See [Routes and segments](./features/routes-and-segments.md).

```sql
CREATE TABLE activity_tracks (
    activity_id      UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    source           VARCHAR(50) NOT NULL,
    geom             GEOMETRY(LINESTRINGZM, 4326) NOT NULL,  -- Z = altitude m (0 when unknown), M = seconds since activities.start_time
    simplified       GEOMETRY(LINESTRING, 4326) NOT NULL,    -- ST_SimplifyPreserveTopology(ST_Force2D(geom), 0.00008), ~8 m
    length_m         DOUBLE PRECISION NOT NULL,              -- ST_Length(ST_Force2D(geom)::geography)
    point_count      INTEGER NOT NULL,
    full_resolution  BOOLEAN NOT NULL DEFAULT true,          -- false for a Strava polyline backfill
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    route_matched_at TIMESTAMPTZ,                            -- route matching tried; NULL again on rewrite or retype
    segments_suggested_at TIMESTAMPTZ,                       -- segment suggestion looked at it; NULL again on rewrite
    PRIMARY KEY (activity_id, source)
);

CREATE INDEX idx_activity_tracks_simplified ON activity_tracks USING GIST (simplified);
```

Garmin writes a track when an activity's detail is synced, Strava when its streams are processed. A track needs at least two distinct fixes; `0,0` fixes are dropped and equal timestamps collapse to the first. The derived columns are computed in SQL from `geom` on every upsert.

History is backfilled from `raw_records` without new API calls: Garmin from the stored activity detail (full resolution), Strava from the stored activity's `map.polyline` (a shape without timestamps, so M is spread evenly over `elapsed_time` and `full_resolution` is false). The backfill is incremental -- activities with a usable raw record and no track -- and runs per user in the `track-backfill` queue after each startup's schema sweep, or on demand through `POST /tracks/backfill` / the MCP tool `run_track_task` with `task: "backfill_tracks"`.

#### `activity_features` - Computed Run Features

One row per analysed activity (keyed by the row that has the track): HR-zone and low-HR fractions, moving time, HR drift, pace variability, interval block statistics, elevation and duration against the 90-day median, each null when the data cannot support it. Written by the `track-analyse` and `track-backfill` jobs and cleared for a user when their HR zones, birth date or `maf_hr` change (the backfill then recomputes it). See [Routes and segments](./features/routes-and-segments.md#phase-3-run-features-and-categories).

```sql
CREATE TABLE activity_features (
    activity_id             UUID PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    elapsed_s               REAL,
    moving_s                REAL,
    zone0_fraction          REAL,  -- … zone5_fraction
    low_hr_fraction         REAL,
    low_hr_ceiling_bpm      INTEGER,
    hr_drift_pct            REAL,
    pace_cv                 REAL,
    interval_count          INTEGER,
    work_block_median_s     REAL,
    rest_block_median_s     REAL,
    work_block_cv           REAL,
    work_rest_pace_ratio    REAL,
    elevation_gain_m        REAL,
    elevation_oscillation   REAL,
    duration_vs_median_90d  REAL,
    computed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

#### `routes` and `activity_routes` - Recognised Courses (PostGIS)

A route is a course run more than once: its line is the simplified track of the older of the
first two runs that matched. See [Routes and segments](./features/routes-and-segments.md#phase-2-routes).

```sql
CREATE TABLE routes (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                   VARCHAR(255) NOT NULL,
    activity_type          VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
    geom                   GEOMETRY(LINESTRING, 4326) NOT NULL,   -- the canonical track's `simplified`
    buffer                 GEOMETRY(GEOMETRY, 4326) NOT NULL,     -- ST_Buffer(geom::geography, 25)::geometry, stored at creation
    length_m               DOUBLE PRECISION NOT NULL,
    start_pt               GEOGRAPHY(POINT, 4326) NOT NULL,
    end_pt                 GEOGRAPHY(POINT, 4326) NOT NULL,
    canonical_activity_id  UUID REFERENCES activities(id) ON DELETE SET NULL,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at             TIMESTAMPTZ                             -- soft delete
);
CREATE INDEX idx_routes_geom ON routes USING GIST (geom);
CREATE UNIQUE INDEX idx_routes_canonical ON routes (canonical_activity_id);

CREATE TABLE activity_routes (
    activity_id  UUID PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    route_id     UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    coverage     REAL NOT NULL,          -- the lower of the two buffer coverages when matched
    matched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_activity_routes_route ON activity_routes (route_id);
```

An activity is on at most one route. The run count is derived, never stored: attached,
non-deleted activities, where rows of the same session from several sources (they overlap in
time) count once. Deleting a route sets `deleted_at` and keeps its `activity_routes` rows, so
its runs are never matched into a route again; merging moves the `activity_routes` rows and
deletes the source route.

#### `segments` and `segment_efforts` - Timed Stretches (PostGIS)

A segment is a directional stretch cut by hand from an activity's track or a route, and every
pass over it is timed. See [Routes and segments](./features/routes-and-segments.md#phase-4-segments).

```sql
CREATE TABLE segments (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                      VARCHAR(255) NOT NULL,
    activity_type             VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
    geom                      GEOMETRY(LINESTRING, 4326) NOT NULL,   -- start to end; direction matters
    buffer                    GEOMETRY(GEOMETRY, 4326) NOT NULL,     -- ST_Buffer(geom::geography, 25)::geometry
    length_m                  DOUBLE PRECISION NOT NULL,
    created_from_activity_id  UUID REFERENCES activities(id) ON DELETE SET NULL,
    created_from_route_id     UUID REFERENCES routes(id) ON DELETE SET NULL,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_segments_geom ON segments USING GIST (geom);

CREATE TABLE segment_efforts (
    segment_id      UUID NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
    activity_id     UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
    source          VARCHAR(50) NOT NULL,            -- the timed track's source
    start_offset_s  DOUBLE PRECISION NOT NULL,       -- seconds since the activity's start
    elapsed_s       DOUBLE PRECISION NOT NULL,
    avg_hr          DOUBLE PRECISION,
    pace_s_per_km   DOUBLE PRECISION,
    approximate     BOOLEAN NOT NULL DEFAULT false,  -- timed on a shape-only track
    matched_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (segment_id, activity_id, source, start_offset_s)
);
CREATE INDEX idx_segment_efforts_activity ON segment_efforts (activity_id);
```

One row per pass, so hill repeats give several. Deleting a segment deletes it outright and its
efforts with it. Effort counts, best times and ranks are derived when read: passes of one
session recorded by several sources (rows or tracks overlapping in time) count once, the
non-approximate one kept.

#### `suggested_segments` - Stretches Offered as Segments (PostGIS)

A stretch at least three activities of one type pass in the same direction on different routes,
offered to add as a segment or dismiss. See
[Routes and segments](./features/routes-and-segments.md#suggested-segments).

```sql
CREATE TABLE suggested_segments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    activity_type       VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE,
    geom                GEOMETRY(LINESTRING, 4326) NOT NULL,
    length_m            DOUBLE PRECISION NOT NULL,
    activity_count      INTEGER NOT NULL,                -- the activities passing it, the source one included
    source_activity_id  UUID REFERENCES activities(id) ON DELETE SET NULL,
    status              VARCHAR(20) NOT NULL DEFAULT 'pending',  -- pending | dismissed | promoted
    segment_id          UUID REFERENCES segments(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at          TIMESTAMPTZ
);
CREATE INDEX idx_suggested_segments_geom ON suggested_segments USING GIST (geom);
```

Dismissed and promoted rows are kept, so the same stretch is never suggested again, also after
the promoted segment is deleted.

#### `places` - Named Locations/Geofences

```sql
CREATE TABLE places (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL DEFAULT 'owntracks',
    external_id     VARCHAR(255),
    name            VARCHAR(255) NOT NULL,
    location        GEOGRAPHY(POINT, 4326) NOT NULL,
    radius          INTEGER NOT NULL,      -- Geofence radius in meters
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT unique_place UNIQUE (source, external_id)
);

CREATE INDEX idx_places_geo ON places USING GIST (location);
```

#### `tags` - Activity Labels

User-defined or auto-detected activity labels.

```sql
CREATE TABLE tags (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL,
    external_id     VARCHAR(255),
    tag             VARCHAR(100) NOT NULL,
    start_time      TIMESTAMPTZ NOT NULL,
    end_time        TIMESTAMPTZ,           -- NULL for instant tags

    CONSTRAINT unique_tag UNIQUE (source, external_id)
);

CREATE INDEX idx_tags_time ON tags (start_time DESC);
CREATE INDEX idx_tags_tag_time ON tags (tag, start_time DESC);
```

#### `productivity` - RescueTime Activity Data

Screen time and productivity tracking.

```sql
CREATE TABLE productivity (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source          VARCHAR(50) NOT NULL DEFAULT 'rescuetime',
    start_time      TIMESTAMPTZ NOT NULL,
    end_time        TIMESTAMPTZ NOT NULL,
    activity        VARCHAR(255) NOT NULL, -- App or website name
    category        VARCHAR(100),          -- Activity category
    productivity    SMALLINT,              -- -2 to 2 productivity score
    duration_sec    INTEGER NOT NULL,
    is_mobile       BOOLEAN DEFAULT FALSE,

    CONSTRAINT unique_productivity UNIQUE (source, start_time, activity)
);

CREATE INDEX idx_productivity_time ON productivity (start_time DESC);
CREATE INDEX idx_productivity_category ON productivity (category, start_time DESC);
```

#### `lab_results` - Blood Work and Medical Tests

Structured storage for lab test results with reference ranges.

```sql
CREATE TABLE lab_results (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    test_date       DATE NOT NULL,
    test_name       VARCHAR(100) NOT NULL,
    test_category   VARCHAR(50),           -- 'lipids', 'metabolic', 'thyroid', 'vitamins', etc.
    value           DOUBLE PRECISION NOT NULL,
    unit            VARCHAR(30) NOT NULL,
    reference_low   DOUBLE PRECISION,
    reference_high  DOUBLE PRECISION,
    flag            VARCHAR(10),           -- 'normal', 'high', 'low', 'critical'
    lab_name        VARCHAR(100),
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_lab_results_date ON lab_results (test_date DESC);
CREATE INDEX idx_lab_results_test ON lab_results (test_name, test_date DESC);
CREATE INDEX idx_lab_results_category ON lab_results (test_category, test_date DESC);
```

**Common test categories:**

- `lipids` - Cholesterol, triglycerides, HDL, LDL
- `metabolic` - Glucose, HbA1c, insulin
- `thyroid` - TSH, T3, T4
- `vitamins` - Vitamin D, B12, folate
- `minerals` - Iron, ferritin, magnesium
- `liver` - ALT, AST, bilirubin
- `kidney` - Creatinine, BUN, eGFR
- `inflammation` - CRP, ESR
- `hormones` - Testosterone, cortisol, estrogen

#### `notes` - Comments on Anything

Free-text comments with a polymorphic reference. One table carries all four
shapes, and `(entity_type, entity_id)` is what distinguishes them. See
[Comments](features/comments.md) for the feature-level description and
[Journal](features/journal.md) for the entries built on it.

```sql
CREATE TABLE notes (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_type     VARCHAR(50) NOT NULL,  -- 'activity' | 'productivity' | 'metric' | 'report' | 'meal' | 'person' | 'note' | 'time' | 'day'
    entity_id       TEXT,                  -- NULL only for entity_type = 'time' or 'day'
    content         TEXT NOT NULL,         -- may be '' only on 'time' and 'day' (enforced by the API)
    source          VARCHAR(50),           -- NULL for user-typed; set for synced comments ('health_connect', 'oura', …)
    start_time      TIMESTAMPTZ,
    end_time        TIMESTAMPTZ,
    date            DATE,                  -- the calendar date of a 'day' note, and of its replies
    title           TEXT,
    tags            TEXT[] NOT NULL DEFAULT '{}',  -- the tags set explicitly
    hashtags        TEXT[] NOT NULL DEFAULT '{}',  -- the #hashtags of the content, recomputed at every content write
    deleted_at      TIMESTAMPTZ,           -- soft deletion; purged 30 days later
    search          TSVECTOR GENERATED ALWAYS AS
                      (to_tsvector('simple', coalesce(title, '') || ' ' || content)) STORED,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notes_shape_check CHECK (
        (entity_type = 'time' AND entity_id IS NULL AND start_time IS NOT NULL AND date IS NULL)
        OR (entity_type = 'day' AND entity_id IS NULL AND start_time IS NULL AND end_time IS NULL
            AND date IS NOT NULL)
        OR (entity_type NOT IN ('time', 'day') AND entity_id IS NOT NULL
            AND (date IS NULL OR entity_type = 'note'))
    )
);

-- GIN on search and on (tags || hashtags); (date) WHERE date IS NOT NULL; (deleted_at) WHERE deleted_at IS NOT NULL

CREATE TABLE note_revisions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    note_id         UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    content         TEXT NOT NULL,
    title           TEXT,
    saved_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);  -- index (note_id, saved_at DESC)
```

**The four shapes:**

- **On an entity** -- `entity_type` names a real entity and `entity_id` points at
  it (a UUID, or for metrics the composite key `<iso_time>|<metric>|<source>`).
  `start_time`/`end_time` are a _cache_ of the parent's timing so comments can be
  queried by time range; they are rewritten whenever the parent moves and are not
  editable directly.
- **On a moment** -- `entity_type = 'time'`, `entity_id IS NULL`. `start_time` is
  required and `end_time` optional; both are user input and editable.
- **On a day** -- `entity_type = 'day'`, `entity_id IS NULL`, no times, `date`
  required. A date, not an instant: it does not move with the timezone. A `time`
  note and a `day` note can be switched into each other.
- **A reply** -- `entity_type = 'note'`, `entity_id` is the root comment's id. It
  inherits the root's times (and `date`), so the whole thread sits at one point in
  time, while its own `created_at` records when it was written. Threads are exactly
  one level deep: replying to a reply re-anchors to that reply's root.

Replies are never top-level -- `getNotesForTimeRange` and the Health Connect
notes join both filter `entity_type <> 'note'`.

**Soft deletion.** Deleting a comment sets `deleted_at` (on a root, also on its
live replies, with the same timestamp, so a restore can tell them from a reply
deleted on its own before). Every read filters `deleted_at IS NULL`; the system's
own timing cache (`updateNoteTimesForEntity`, `reanchorNotes`) keeps deleted rows in
step so a restore finds them right. The daily prune pass removes rows deleted more
than 30 days ago, and the replies of the roots it removes; a purge removes them at
once. The system's own hard deletes -- a meal or report removed for good
(`deleteNotesForEntitiesIn`), `replaceUserNotes`, a synced comment cleared upstream
-- remove soft-deleted rows too. The account export (`pg_dump`) carries
soft-deleted rows as they are. Revisions cascade with their note.

**Revisions.** An update that changes `content` or `title` first copies the old
ones into `note_revisions`, in the same transaction as the write and the
`expected_updated_at` check (`SELECT … FOR UPDATE`), unless the newest revision is
less than 10 minutes old; only the latest 50 per note are kept.

#### `note_attachments` - Pictures and Recordings on Journal Entries

```sql
CREATE TABLE note_attachments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    note_id         UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,         -- 'image' | 'audio'
    mime            TEXT NOT NULL,         -- image/webp, or the recording's container
    bytes           BYTEA NOT NULL,
    size            INTEGER NOT NULL,      -- stored bytes
    width           INTEGER,               -- pictures only
    height          INTEGER,
    position        INTEGER NOT NULL,      -- page order: one more than the note's highest
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at      TIMESTAMPTZ
);  -- index (note_id, position)
```

Only on `time` and `day` thread roots. The bytes live in the user's own database so
the account export (`pg_dump`) and its restore carry them; every query except the one
serving a file names its columns and leaves `bytes` out. An attachment is only read
through its live note, so a soft-deleted note hides them and a purged one takes them
along (`ON DELETE CASCADE`). A deleted attachment counts towards the account's 2 GB
until the daily prune removes it, 30 days after its deletion, in the same pass as the
notes (`pruneDeletedNotes`).

#### `note_templates` - Journal Entry Templates

```sql
CREATE TABLE note_templates (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            TEXT NOT NULL,
    content         TEXT NOT NULL,         -- markdown
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at      TIMESTAMPTZ
);
```

Deleting is recoverable for 30 days, pruned in the same pass as the notes.

`getNotesForTimeRange` also leaves out a comment whose parent is soft-deleted
(`activities`/`productivity` with `deleted_at` set) or missing (no row in
`activities`, `productivity`, `meals` or `reports`), by a primary-key lookup per
comment; search does the same. It returns the `day` notes on the window's local
dates as well. Deleting a meal deletes its comments in the same transaction.

#### `people`, `person_dates` and `activity_people` - Private Profiles

A [person](features/people.md) is a private profile of someone in the owner's life. It is
never federated or shared.

- `people`: `name`, `relationship`, `birth_year`/`birth_month`/`birth_day` (the year may be
  null), `birthday_notify_days_before`, `pronouns`, `archived`, `deleted_at` (soft delete,
  purged after 30 days by the prune pass), and the fediverse account as `actor_uri` with a
  small presentation cache (`actor_handle`, `actor_name`, `actor_icon`, `actor_cached_at`).
  A partial unique index allows one live profile per `actor_uri`.
- `person_dates`: a person's other dates (`label`, `kind`, `month`, `day`, optional
  `year`, optional `notify_days_before`), deleted with the person.
- `activity_people`: `(activity_id, person_id)` links saying who an activity was with,
  deleted with either side. Names are resolved when read, never copied.

#### `oauth_tokens` - API Credentials

Secure storage for third-party API tokens.

```sql
CREATE TABLE oauth_tokens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider        VARCHAR(50) NOT NULL,  -- 'oura', 'garmin', etc.
    access_token    TEXT NOT NULL,
    refresh_token   TEXT,
    expires_at      TIMESTAMPTZ,
    scopes          VARCHAR[],
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT unique_provider UNIQUE (provider)
);
```

#### `api_tokens` (central database) - Named API Tokens

The tokens a user creates under **Settings → API tokens** (`POST /auth/tokens`) live in the central
database (`CENTRAL_DB`), not in the user's own, since a request has to be resolved to its user before
that user's database is known. Only a hash of a token is stored: the secret is shown once, at
creation. Revoking a token deletes its row, and deleting the account deletes all of the user's. The hourly
[API token expiry](features/notifications.md#api-token-expiry) job deletes a row 30 days after its `expires_at`,
and never one without an expiry. A token cannot create a credential that outlives it (see
[MCP server](mcp-server.md#bearer-token-for-claude-desktop--api-clients)).

```sql
CREATE TABLE api_tokens (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username      VARCHAR(255) NOT NULL,
    name          VARCHAR(100) NOT NULL,
    token_hash    CHAR(64) NOT NULL UNIQUE,  -- a hash of the token, in one of two forms (below)
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at  TIMESTAMPTZ                -- updated at most every five minutes
);

ALTER TABLE api_tokens
    ADD COLUMN IF NOT EXISTS scopes            TEXT[],       -- NULL = full access
    ADD COLUMN IF NOT EXISTS expires_at        TIMESTAMPTZ,  -- NULL = never expires
    ADD COLUMN IF NOT EXISTS used_scopes       TEXT[],       -- what it was used for (below)
    ADD COLUMN IF NOT EXISTS used_scopes_since TIMESTAMPTZ;  -- from when used_scopes is complete
```

`scopes` is `NULL`, or a list of one or more of `source:owntracks`, `source:scrobbles`, `source:activitywatch`, `read`,
`write:<area>`, `account` and `admin`, each once and always in the same order (`tokenScopes` in
`packages/api-spec/src/token-scopes.ts`). A source scope and `account` stand alone. A scope that a version does not know
opens nothing there.

`token_hash` has two forms. A token with full access and no expiry is stored as the plain SHA-256 hex. One with scopes
or an expiry is stored as `v2:` followed by a base64url SHA-256 computed from that hex. A version from before scopes and
expiries can run against the same database, during a deploy or after a rollback: it looks for the plain form and gives
whatever it finds full access for good, so a token with either must not be there for it to find. It answers such a token
`401`. The second form is computed from the first, so an existing token can be limited without its secret; one that has
had scopes or an expiry keeps the second form when it loses them. A request looks for both.

`used_scopes` holds what the token's requests asked for: a source scope, `read`, `write:<area>`, `account`, `admin`, or
`unlisted` for an operation that no limited token may do; `full` comes from a version that did not tell them apart. The
first such request of a token that has `full` restarts the record: it replaces the list and sets `used_scopes_since` to
that moment, since what `full` stood for is not known. The record also starts over, empty, when a change of `scopes`
lets the token do more, or when an expired token gets a new expiry: until then it could not have used that. A limited
token that only lists the tools at `/mcp` adds nothing to it.

#### `oauth_clients`, `oauth_authorization_codes` and `oauth_tokens` (central database) - Connected Apps

The apps and MCP clients that sign in with an Aurboda account (not to be confused with the `oauth_tokens`
of a user's own database above). Two kinds of client share the tables: one with `scopes` is an app, with a
secret; one without is an MCP client. Only the SHA-256 of a client secret and of a token is stored (tokens
issued before that are stored raw until they expire).

| Column                                            | Holds                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `oauth_clients.client_secret_hash`                | SHA-256 hex of an app's secret; `NULL` for an MCP client                                   |
| `oauth_clients.scopes`                            | The scopes an app registered, space separated; `NULL` for MCP                              |
| `oauth_clients.website`                           | An app's website, or `NULL`                                                                |
| `oauth_authorization_codes.code`                  | SHA-256 hex of a code with a scope; one without, as issued                                 |
| `oauth_authorization_codes.scope`                 | As `oauth_tokens.scope`, for the token it gives                                            |
| `oauth_tokens.token`, `oauth_tokens.parent_token` | SHA-256 hex of the token, and of the access token a refresh token belongs to               |
| `oauth_tokens.scope`                              | The scopes an app's token opens. For an MCP client `read`, or `NULL` for the whole account |
| `oauth_tokens.expires_at`                         | When it stops working; `NULL` for until it is revoked                                      |

The tokens of an MCP client that may only read are stored as `read:` and the hash, in `token` and `parent_token`. A
version from before that choice looks a token up by the plain hash and refreshes what it finds to the whole account, so
while a deploy has both running, or after a rollback, it must not find these. To that version they do not exist, and the
client has to sign in again. Any other scope on an MCP client's token opens nothing.

Connecting a client again with other access revokes the user's tokens with the earlier access, and voids such codes, in the
transaction that stores the new tokens.

Refreshing revokes the old pair and stores the new one in one transaction, so of two refreshes with one
refresh token only the first succeeds, and one that races a disconnect leaves no live token.

The daily prune job deletes codes and tokens past their `expires_at`, except the oldest and the newest token of each
user and client: **Settings → Connected apps** reads "connected since" from the oldest, and the consent page what an MCP
client was given the last time from the newest. It also deletes clients registered more than 7 days ago that have no
token and no code. Since the oldest token stays, a client somebody signed in with stays too, however long ago that was,
until every account that did is deleted. Tokens without an expiry are never deleted by it.

See [MCP server](mcp-server.md#oauth-21-for-claudeai-custom-connectors) and
[Signing in with Aurboda](mastodon-api.md).

#### `health_bridge_invitations` and `health_bridge_devices` (central database) - Health Bridge Pairing

The pairing invitations and paired iPhones of [Health Bridge](health-bridge.md) live in the central
database for the same reason as `api_tokens`: a device's request has to be resolved to its user first.
Only hashes are stored (SHA-256 hex): of the invitation secret, of the credential the app generated,
and of the app's installation id (`health-bridge:installation:<lowercase uuid>`). An invitation expires
after 20 minutes and is single use; expired ones, and redeemed ones a day old, are dropped when the user
creates the next. Revoking a device deletes its row, and deleting the account deletes both tables' rows.
Neither table is part of the data export. `sleep_reset_epoch` is the newest sleep baseline reset the phone sent
that replaced its sleeps (see [Health Bridge](health-bridge.md#sleep-baseline)); added with
`ADD COLUMN IF NOT EXISTS`, so a device paired before it has none.

```sql
CREATE TABLE health_bridge_invitations (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username                    VARCHAR(255) NOT NULL,
    device_name                 VARCHAR(100) NOT NULL,  -- the name the device gets once paired
    label                       VARCHAR(300) NOT NULL,  -- what the app shows, "Aurboda (<host>)"
    receiver_url                VARCHAR(600) NOT NULL,  -- answered back to the app unchanged
    secret_hash                 CHAR(64) NOT NULL UNIQUE,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at                  TIMESTAMPTZ NOT NULL,
    redeemed_at                 TIMESTAMPTZ,
    redeemed_installation_hash  CHAR(64),               -- so the same device's retry is answered again
    redeemed_credential_hash    CHAR(64)
);

CREATE TABLE health_bridge_devices (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username           VARCHAR(255) NOT NULL,
    installation_hash  CHAR(64) NOT NULL,
    credential_hash    CHAR(64) NOT NULL UNIQUE,
    name               VARCHAR(100) NOT NULL,
    platform           VARCHAR(20) NOT NULL,
    paired_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),  -- pairing again replaces the credential
    last_used_at       TIMESTAMPTZ,                         -- updated at most every five minutes
    sleep_reset_epoch  BIGINT,                              -- the sleep baseline last replaced, or NULL
    UNIQUE (username, installation_hash)
);
```

#### `session_confirmations` (central database) - Confirmed Sessions

A session counts as confirmed for 30 minutes after its sign-in: with a password, a passkey or a sign-in provider, by
signing up, with a recovery link, or by changing or removing the password. `GET /auth/confirmation` tells until when, and
which ways the account has to confirm. Only the SHA-256 (hex) of the session token is stored.

Renewing the session, **Sign out everywhere**, and removing the password while the admin has password sign-in off copy
what is left to the new token, with the same end; a token from the deprecated `GET /auth/token` gets no row. Every sign-in
drops the rows that have ended, and deleting the account deletes the user's. A row that cannot be written is logged and the
sign-in goes on: that session is then not confirmed.

A session that [cannot confirm](account-recovery.md#logged-in-but-unable-to-confirm) can wait instead: its row starts three
days ahead and ends three days after that. It is told from a sign-in's row only by lasting longer than 30 minutes. It is
stored only once the notification about it is, is copied to a new token with the same times, and every sign-in to the account
deletes it, whether it still runs or not.

```sql
CREATE TABLE session_confirmations (
    token_hash       TEXT PRIMARY KEY,
    username         VARCHAR(255) NOT NULL,
    confirmed_from   TIMESTAMPTZ NOT NULL,
    confirmed_until  TIMESTAMPTZ NOT NULL
);
```

## Data Flow

### Ingestion

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  Health Connect │     │   Oura API      │     │  RescueTime API │
│  (Android sync) │     │  (OAuth)        │     │  (API key)      │
└────────┬────────┘     └────────┬────────┘     └────────┬────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌─────────────────────────────────────────────────────────────────┐
│                        POST /api/v2/sync                        │
└────────┬────────────────────────┬───────────────────────┬───────┘
         │                        │                       │
         ▼                        ▼                       ▼
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│  raw_records    │     │  raw_records    │     │  raw_records    │
│  (preserved)    │     │  (preserved)    │     │  (preserved)    │
└────────┬────────┘     └────────┬────────┘     └────────┬────────┘
         │                        │                       │
         ▼                        ▼                       ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Normalization Layer                          │
│  - Extract metrics → time_series                                │
│  - Extract activities → activities                              │
│  - Extract productivity → productivity                          │
└─────────────────────────────────────────────────────────────────┘
```

### Querying

#### Time-weighted averages

Instantaneous-sample metrics arrive at uneven rates: Garmin sends `heart_rate`
and `stress_level` (and `body_battery` and `respiratory_rate`) once a second
during a recorded activity and every 2–3 minutes otherwise, and a BLE strap on
the Live screen records 1 Hz. A plain `avg(value)` would weigh a recorded hour
100–200 times more than any other hour (on 90 days of real data: heart rate
80.6 pooled against 72.4 time-weighted, stress 38.4 against 31.0).

So every average Aurboda shows of the metrics in `timeWeightedMetrics`
(`packages/api-spec/src/schemas/common.ts`: `heart_rate`, `stress_level`,
`body_battery`, `respiratory_rate`, `spo2`) is taken per 5-minute bin first
(epoch-aligned, the bins the Analyze context analysis uses) and then across
bins. Stored samples are unchanged; the weighting happens at query time, in
`apps/backend/src/db/time-weighted.ts` (`sampleRowsSql`, used by
`getTimeSeriesStats`, `getDailyAggregates`, `getTimeSeriesBucketed`, the metric
trend and the chart buckets) and, for series already in memory, in
`sampleMean` (`apps/backend/src/services/time-weighted-mean.ts`). Where the
standard deviation is shown with the mean, it is weighted the same way. Min,
max, sum and count stay those of the samples. A bucket of 5 minutes or less is
its own bin, so its mean is the plain one. Daily values such as
`resting_heart_rate` or `sleep_score` are one sample a day and are averaged
plainly.

This covers the baseline cards (`get_baseline`), the period summary behind the
dashboard metric and sparkline cards (`query_period_summary`), the daily
summary's heart rate and `metrics_today`, metric trends (`get_trend`), the chart
buckets (`query_chart_data`, `query_metrics` with `bucket`), the daily values of
a correlation `metric` selector and the metric outcome of
`get_generic_correlation`. There the samples of each lag window and of the
baseline days are binned, the mean and standard deviation are taken across the
bins, `sample_count` stays the number of raw samples and `bin_count` (only
present for a time-weighted metric) counts the bins. Averages inside a single activity (a run's
average heart rate, a session's HR summary) are not reweighted: within an
activity the samples come at one rate.

For charting heart rate over a week (plain, sample-weighted SQL):

```sql
SELECT
    date_trunc('hour', time) AS hour,
    avg(value) AS avg_hr,
    min(value) AS min_hr,
    max(value) AS max_hr
FROM time_series
WHERE metric = 'heart_rate'
  AND time > NOW() - INTERVAL '7 days'
GROUP BY 1
ORDER BY 1;
```

For sleep analysis:

```sql
SELECT
    date(start_time) AS night,
    extract(epoch FROM (end_time - start_time)) / 3600 AS hours,
    data->'efficiency' AS efficiency,
    data->'stages' AS stages
FROM activities
WHERE activity_type = 'sleep'
  AND start_time > NOW() - INTERVAL '30 days'
ORDER BY start_time DESC;
```

For AI summary export:

```sql
SELECT json_build_object(
    'period', '2024-01',
    'metrics', (
        SELECT json_object_agg(metric, stats) FROM (
            SELECT metric, json_build_object(
                'avg', avg(value),
                'min', min(value),
                'max', max(value),
                'count', count(*)
            ) AS stats
            FROM time_series
            WHERE time BETWEEN '2024-01-01' AND '2024-02-01'
            GROUP BY metric
        ) t
    ),
    'sleep', (
        SELECT json_build_object(
            'avg_hours', avg(extract(epoch FROM (end_time - start_time)) / 3600),
            'sessions', count(*)
        )
        FROM activities
        WHERE activity_type = 'sleep'
          AND start_time BETWEEN '2024-01-01' AND '2024-02-01'
    )
);
```

## Source-Specific Handling

### Health Connect (Android)

Record types mapped to normalized tables:

| Health Connect Type             | Target Table | Metric/Type        |
| ------------------------------- | ------------ | ------------------ |
| HeartRateRecord                 | time_series  | heart_rate         |
| RestingHeartRateRecord          | time_series  | resting_heart_rate |
| HeartRateVariabilityRmssdRecord | time_series  | hrv_rmssd          |
| WeightRecord                    | time_series  | weight             |
| BodyFatRecord                   | time_series  | body_fat           |
| StepsRecord                     | time_series  | steps              |
| ActiveCaloriesBurnedRecord      | time_series  | calories_active    |
| TotalCaloriesBurnedRecord       | time_series  | calories_total     |
| BloodGlucoseRecord              | time_series  | blood_glucose      |
| BloodPressureRecord             | time_series  | blood*pressure*\*  |
| SleepSessionRecord              | activities   | sleep              |
| ExerciseSessionRecord           | activities   | exercise           |
| MindfulnessSessionRecord        | activities   | meditation         |

### Oura Ring

| Oura Endpoint            | Target Table | Details                                                       |
| ------------------------ | ------------ | ------------------------------------------------------------- |
| sleep                    | activities   | Sleep sessions with stages, HR and HRV                        |
| daily_sleep              | time_series  | sleep_score and contributors                                  |
| heartrate                | time_series  | heart_rate samples                                            |
| daily_readiness          | time_series  | readiness_score                                               |
| daily_resilience         | time_series  | resilience_score                                              |
| daily_cardiovascular_age | time_series  | cardiovascular_age                                            |
| daily_activity           | time_series  | activity_score, steps (cumulative, fills days without others) |
| daily_spo2               | time_series  | spo2                                                          |
| daily_stress             | time_series  | stress_high_sec, recovery_high_sec                            |
| workout                  | activities   | Workouts, merged with the same workout from other sources     |
| session                  | activities   | Meditation sessions                                           |
| enhanced_tag             | activities   | Activity tags, typed by tag mappings                          |

### RescueTime

| Data Type     | Target Table | Details                    |
| ------------- | ------------ | -------------------------- |
| Interval data | productivity | Per-activity time tracking |
| Daily summary | time_series  | productivity_score (daily) |

### OwnTracks

| Message Type | Target Table |
| ------------ | ------------ |
| location     | locations    |
| waypoint     | places       |

### Home Assistant

| Data                                      | Target Table                                               |
| ----------------------------------------- | ---------------------------------------------------------- |
| `device_tracker` / `person` state history | locations (`source = 'home_assistant'`, zone in `regions`) |

## Future Extensions

### Garmin Connect

When adding Garmin support, map to existing tables:

- Daily summaries → time_series
- Activities → activities
- Sleep → activities (type: sleep)
- Heart rate → time_series

### Blood Tests

Use `lab_results` table with appropriate `test_category` values.

### Manual Entry

Support manual data entry with `source = 'manual'` for:

- Weight measurements
- Blood pressure readings
- Lab results
- Activity logs

## When migrations run

Each user has their own database, so schema changes are applied per user. The
full `migrateSchema` sweep is roughly 130 statements including full-table
rewrites of `activities`, `tags`, `food_items` and `user_settings` — minutes on
a database with years of data — so it is gated by a schema fingerprint and runs
only when there is something to do (#1125).

- **At signup.** `makeNewUserDb` runs `initializeSchema`, which creates every
  table from `createTableStatements`.
- **Just after the server starts listening**, in the background: a
  `postListenCallbacks` task runs `migrateAllUsers`, which visits every
  `aurboda_*` database sequentially. This is where a deploy's migrations
  normally land, before any user asks for anything. One user's broken database
  is logged and skipped rather than stopping the sweep.
- **On a user's first authenticated request per server process.** The auth
  middleware awaits `migrateSchemaIfNeeded` once per user, so no request runs
  against stale schema. Gated by the fingerprint, so it is normally a single
  `SELECT` — and after a deploy the background sweep has usually already done
  the work.
- **On a schema error.** `query(user, …)` catches PostgreSQL schema errors
  (missing table or column, and NOT NULL violations from a column that has
  become nullable), runs a **forced** full sweep once per user via
  `_runMigrationOnce`, and retries the statement. A forced caller that finds a
  gated sweep already in flight rides it, and sweeps itself only when that run
  skipped on the fingerprint or failed. This is the correctness safety net.
- **Never at login.** `/login` only authenticates. It used to sweep the schema
  on every login, which grew with the data until it exceeded the reverse
  proxy's timeout and every login failed as "Unauthorized" with nothing in the
  logs (#1123).

### The schema fingerprint

`schemaFingerprint()` (in `apps/backend/src/schema.ts`) is a SHA-256 over every
DDL statement in `tableCreationOrder`, in order, plus `MIGRATION_REVISION`. A
successful sweep appends a `schema@<fingerprint>` row to the user's
`schema_migrations` table; `migrateSchema` returns immediately when that row is
already present. The rows are append-only, so what is left behind reads as the
database's migration history.

A new user's database records the fingerprint at signup: `initializeSchema`
runs every create statement on an empty database, which is exactly the schema
the fingerprint describes, so the first sweep is skipped. On a database that
already held tables (the legacy importer, `migrate.ts`) it records nothing,
because `IF NOT EXISTS` leaves those tables as they were.

Two halves, because migrations have two kinds of content:

- **DDL is covered automatically.** Any change to a statement in
  `createTableStatements`, or to the order they run in, changes the hash. It
  cannot be forgotten.
- **`MIGRATION_REVISION` covers the rest** — the imperative backfills and data
  fixes inside `migrateSchema` that are not expressed as DDL. Bump it when you
  add or change one, or the sweep will be skipped on databases that already
  record the current fingerprint.

A sweep that throws records nothing, so it is retried. And the lazy path
deliberately ignores the fingerprint: a schema error proves something is
missing, which means the recorded fingerprint is wrong and must not be trusted.

The one step allowed to fail without failing the sweep is the legacy
`tags` → `activities` migration: its error is logged and the sweep goes on,
because one row it cannot migrate would otherwise keep that user's fingerprint,
and every later schema change, from ever landing (#1489). It first creates an
`activity_type_definitions` row (category `other`) for every type a legacy tag
migrates to, and leaves out tags whose text keeps no letter or digit.

### One-offs outside the sweep

A data fix that must reach databases whose fingerprint is already current
cannot live in `migrateSchema`. After `migrateAllUsers`, the same post-listen
task runs `rematerializeSupersededOnce` for each user: it re-materializes
`superseded_by` for every day with activities, so marks from before #1490
changed which touching same-type sessions merge are cleared (#1491). It records
`rematerialize_superseded_v1` in `schema_migrations` only after a complete run,
so a user whose run failed is logged and tried again at the next start.

Then `rematerializeDayRowsOnce` re-materializes the day of every superseded row
lasting 20 hours or more, once per user (`rematerialize_day_rows_v2`; `v1` was the
first run, for #2422): whole-day rows from one source that only touch end to start,
such as the days of a Health Connect period, no longer supersede each other (#2422),
day rows outside a shorter period from another source are no longer superseded by it
(#2478), and the marks set before that are cleared.

Right after it, `rederiveHealthConnectEventsOnce` builds the `menstruation` and
`sexual_activity` activities of the Health Connect records stored before #1703
made them activities, and retypes stored breathing sessions from `meditation` to
`guided_breathing` (soft-deleting a `meditation` copy where a `guided_breathing`
row already holds the session). It records `health_connect_events_v1` the same
way, only after a complete run.

`splitSleepAsAndroidSleepsOnce` follows for each user: it moves stored Sleep as Android
sessions from `health_connect` to the source `sleep_as_android` and gives a copy that
another app wrote back at the same start a row of its own (see
[Sleep as Android](health-connect.md#sleep-as-android)). Each row is moved and refilled in
one statement. It records `sleep_as_android_source_v2` after a complete run, in which a
record that cannot be stored is logged and passed over; any other error stops the run,
and the next start tries again.

Supersession is materialized per window around a write (12 hours back, 24 ahead).
A window also reads, as context, the rows that started up to 31 days before it and
reach into it, so a long row such as a period keeps superseding the rows of its
later days; it never rewrites those context rows' own marks. A write or delete of a
row longer than a day materializes a window on each day it covers (up to the same
31 days). In a merged group made only of whole-day rows (20 hours or more), each row
is superseded by the highest-ranked member that overlaps it (source priority, then the
earlier and longer row), and stays live when none does. Consecutive day rows that only
touch end to start all stay live: they are consecutive days, not copies. A Garmin period
over some of a Health Connect run's days supersedes the day rows it covers and leaves
the rest live (#2478). The rule reads only a row's overlapping neighbours, so every
window that holds the same group gives a row the same mark. A group with a shorter row
is merged as before: one row wins and the rest are superseded.

Three edges of that rule, none likely for period data, whose rows are day-aligned:

- The rule is chosen per window, from the whole group that window merges. A window whose
  group also picks up a shorter row of the same type falls back to one winner for all of
  it, whole-day rows included, while a window without the shorter row keeps them apart.
- A row's mark is written only by a window it starts in, from the rows that window reads.
  A superseder that starts after such a window's end is not seen there, and the
  superseder's own windows hold a row that started more than 12 hours before it only as
  context, so that row's mark stays as it was until a later write lands in a window of
  its own.
- A whole-day row can be superseded while its id is also the id of the merged activity the
  timeline shows for the group: the merge picks one winner for the group, the rule one
  superseder per row. Duration sums over live rows are unaffected; code that reads
  `superseded_by` through a merged activity's own id would see a superseded row.

## Migration Notes

This schema replaces the previous ad-hoc table creation. Key changes:

1. **Unified raw storage** - All sources go through `raw_records` first
2. **Normalized metrics** - Single `time_series` table instead of per-type tables
3. **Proper indexing** - Time-based and spatial indexes for query performance
4. **RescueTime persistence** - Previously fetched on-demand, now stored
5. **Oura persistence** - Previously only tokens stored, now full data cached
6. **Structured lab results** - New table for blood work tracking
