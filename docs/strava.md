# Strava

[Strava](https://www.strava.com/) tracks running, cycling, swimming, and many other activities. Aurboda syncs your full activity history including per-second heart rate, GPS routes, and detailed metrics. New activities are synced automatically via webhooks.

## Data Synced

| Strava Data | Stored As       | Details                                                                                                                 |
| ----------- | --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Activities  | activity        | Type, distance, duration, calories, elevation, average/max HR                                                           |
| Heart Rate  | time_series     | Per-second `heart_rate` from activity streams                                                                           |
| Cadence     | time_series     | Per-second `cadence` from activity streams                                                                              |
| Power       | time_series     | Per-second `power` (watts) from activity streams                                                                        |
| Altitude    | time_series     | Per-second `elevation` from activity streams                                                                            |
| Speed       | time_series     | Per-second `speed` (m/s) from the `velocity_smooth` stream                                                              |
| GPS Routes  | locations       | Latitude/longitude from activity streams, downsampled to 60-second intervals                                            |
| GPS Track   | activity_tracks | Every `latlng`/`altitude` sample as the activity's line -- see [Routes and segments](./features/routes-and-segments.md) |

All data is also preserved as raw JSON in the `raw_records` table.

An activity's GPS track supersedes coarser tracking from other sources (e.g. OwnTracks phone positions) for the activity's whole span -- see [GPS Precedence](./data-sources.md#gps-precedence).

### Activity Type Mapping

Strava's ~30 sport types (Run, TrailRun, Ride, MountainBikeRide, Swim, Walk, Hike, Yoga, WeightTraining, etc.) are automatically mapped to Aurboda activity types. Unknown sport types are auto-created as new activity types.

## Admin Setup

The server administrator must register a Strava API application:

1. Go to [Strava API Settings](https://www.strava.com/settings/api)
2. Create an application to get a Client ID and Client Secret
3. Set the **Authorization Callback Domain** to your server domain (e.g., `aurboda.net`)

Then configure the server settings via the Admin API:

| Server Setting         | Description                     |
| ---------------------- | ------------------------------- |
| `strava_client_id`     | OAuth client ID from Strava     |
| `strava_client_secret` | OAuth client secret from Strava |

These are stored as server settings in the central database (set via admin settings page).

**Note:** Strava also shows an access_token and refresh_token when you register the app -- these are your personal tokens as the app owner and are **not needed** for server configuration. Each user gets their own tokens through the OAuth flow.

The OAuth callback URL is: `{API_BASE_URL}/auth/stravacb` (e.g., `https://aurboda.net/api/auth/stravacb`)

If these are not set, the "Connect Strava" button will be disabled with a message asking the admin to configure them.

## User Setup

1. Go to **Data Sources > Strava**
2. Click **Connect Strava**
3. Authorize Aurboda on the Strava website
4. You'll be redirected back, and the page finishes the connection. It shows "Connected" when successful.

This uses a standard OAuth 2.0 authorization code flow. Access tokens (6-hour expiry) are automatically refreshed using the stored refresh token.
The `state` parameter is signed with the Strava client secret and expires after ten minutes, so a connect started more than ten minutes ago must be restarted.

**Two-step finish.** Strava's redirect carries no Aurboda login, so the sign-in finishes the way [Connect with Garmin's round trip](garmin.md#connect-with-garmin) does, and for the same reason:

1. **Hand-over.** Strava redirects to `GET /api/auth/stravacb`, which links nothing and sends nothing to Strava. It checks that the state verifies and redirects to `/data-sources/strava?strava_code=<code>&strava_state=<state>`, or to `/data-sources/strava?error=<code>` with `auth_failed` (Strava answered an error, or no code or state, or one of them repeated), `not_configured` or `invalid_state`.
2. **Completion by the signed-in page.** The Strava page removes the two parameters from the address and sends them to `POST /api/auth/strava/complete` (`{ code, state }`, behind the login). A sign-in started from another Aurboda account answers `403` before anything is sent to Strava, and is audited on the signed-in user only. Otherwise it exchanges the code, stores the grant and maps the Strava athlete id for webhooks and answers `{ success: true }`. An expired or tampered state, a server without credentials and a failed exchange answer `400` with a message the page shows. When storing the grant or the athlete mapping fails after the exchange, the new grant is deauthorized at Strava (best effort) and a grant already stored is cleared, so none is left behind; the outcome of that is audited, and the page still shows the original failure.

A sign-in started in the Android app consents in the phone's browser, so it finishes in that browser, which must be signed in to the same Aurboda account. Without a login there the page offers **Log in to finish connecting Strava**, which comes back to the page after the login.

## Archive import

Without the API connection, or for history the API sync has not reached, the Strava account archive
(Settings → My Account → Download or Delete Your Account on strava.com) can be imported from **Data
sources → Import history → Strava**, or from the Strava page's link to it. Activities are stored exactly as the
API sync stores them (`strava-activity-<id>`), so ones already synced are skipped and a later API sync
does not duplicate them. An activity synced with only the coarse `map.polyline` route (see GPS
downsampling below) gets its full-resolution route from the archive's file instead, and one stored
without its samples (synced without streams, or imported from the archive's list because its file did not
arrive) gets them from the file. See [Data import](./data-import.md#strava).

## Sync

Manually trigger a sync:

- **REST:** `POST /api/sync/strava` (returns 202 -- fire-and-forget)
- **MCP:** `sync_source(provider: "strava")`

Options:

- `full_resync: true` -- Re-fetch all historical activities

Reset: `DELETE /api/sync/strava/state` (optionally `?data_type=activities` or `activity_details`) or
`reset_sync_state(provider: "strava", data_type?)`. Both set the state idle, clearing an error and a
rate-limit wait, and keep the last sync time, so the next sync continues from it.

When Strava turns the refresh token down (an error naming `RefreshToken` or `refresh_token`), the grant is marked
refused and Aurboda raises a `sync_auth_failed` notification ([sync alerts](./data-sources.md#sync-alerts)).

### How Sync Works

Sync uses a **fire-and-forget** pattern (like Garmin):

1. A sync request enqueues jobs into the pg-boss `strava-sync` queue
2. The API responds immediately with 202
3. Jobs are processed in the background, one at a time

For each sync:

1. A `list_activities` job fetches the activity list from Strava
2. For each activity, a `fetch_activity` job is enqueued to get detailed data + streams
3. Each `fetch_activity` makes 2 API calls: activity detail and activity streams

### Rate Limiting

Strava rate limits are **per-application** (shared across all users):

- **100 reads per 15 minutes** (short-term window)
- **1,000 reads per day** (long-term window)

The queue handles this with:

- **Single-threaded processing** (`batchSize: 1`) -- one API call at a time across all users
- **Adaptive delay** between jobs based on remaining budget from `X-ReadRateLimit-Usage` headers
- **429 handling** -- on rate limit exceeded, retries with exponential backoff
- **Priority scheduling** -- webhook events (priority 1) are processed before incremental sync (priority 5) and historical backfill (priority 10)

With 2 API calls per activity, a full day's budget processes ~500 activities.

## Webhooks

Strava webhooks provide near-real-time notifications when activities are created, updated, or deleted.

### How It Works

1. On server startup, the webhook subscription is automatically created/verified
2. Strava sends a POST to `{API_BASE_URL}/webhooks/strava/<secret>` when an activity changes
3. The server responds within 2 seconds (Strava requirement) and processes asynchronously
4. Activity creates/updates enqueue a high-priority fetch job
5. Activity deletes soft-delete the activity and related data
6. Athlete deauthorizations clean up tokens and mappings

### The callback URL

Strava does not sign its events, so the callback path ends in a secret derived from `SESSION_SECRET`;
any other path under `/webhooks/strava` answers `404`. An event naming another subscription than the
server's own is acknowledged and ignored.

Strava allows one subscription per application. When the callback URL has changed (after an upgrade
from a version without the secret, a new `API_BASE_URL` or a new `SESSION_SECRET`), the server replaces
the subscription by itself at startup; there is nothing to do at Strava. It first requests the new URL
until it answers (every 30 seconds, up to 10 times), so that the old subscription keeps delivering while
an overlapping deploy still sends traffic to the previous version, and then replaces the subscription
whether or not it answered, since a server may not be able to reach its own public URL. A registration
that fails is tried again once a minute for up to five minutes.

A forward-auth proxy in front of Aurboda must let `/api/webhooks/strava/<secret>` through: fetch the
[proxy path patterns](./api-endpoints.md#proxy-path-patterns) again after the upgrade.

### Requirements

- `API_BASE_URL` must be publicly accessible
- `strava_client_id` and `strava_client_secret` must be configured
- A verify token for the webhook validation is derived from `SESSION_SECRET`

## Identifiers

From 2027-06-01 Strava activity and athlete ids can be 64-bit integers, past what a JavaScript number holds exactly. Aurboda handles them as exact decimal strings end to end:

- Strava API responses and webhook events are parsed without rounding: an integer too large for a safe JavaScript number keeps its exact digits as a string
- `id_str` is preferred where Strava sends it; webhook events have no string variant, so their `object_id` and `owner_id` rely on the lossless parse
- `strava_athlete_mappings.strava_athlete_id` (central database) is `BIGINT`
- `activities.data.strava_activity_id` is a string, and `external_id` is `strava-activity-<id>`

## Disconnecting

To disconnect Strava:

- **Settings:** Click "Disconnect" in the Strava data source page
- **REST:** `POST /api/auth/strava/disconnect`

This removes OAuth tokens and the athlete mapping. Webhook events for the disconnected user will be ignored.

## Limitations

- **Shared rate limits:** All users share the same API budget. Large historical backfills from multiple users may take days to complete.
- **Stream availability:** Not all activities have stream data (HR, GPS). Older or manually-entered activities may lack streams.
- **GPS downsampling:** `locations` holds GPS at 60-second intervals; the full-resolution track is in `activity_tracks`. Activities synced before tracks existed have no stored streams, so their backfilled track comes from the activity's `map.polyline`: the shape only, with times spread evenly over the elapsed time (`full_resolution = false`). Importing the [Strava archive](./data-import.md#coarse-routes) replaces it with the original file's route.
- **Distance stream:** The cumulative `distance` stream is fetched but not stored in `time_series`.
