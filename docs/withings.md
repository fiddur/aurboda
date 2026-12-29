# Withings

[Withings](https://www.withings.com/) makes smart scales, blood pressure monitors, thermometers and watches.
Aurboda reads their measurements through the [Withings public API](https://developer.withings.com/), and
Withings notifies Aurboda when a new measurement arrives so it shows up within seconds. The
[data export import](./data-import.md#withings) remains the way to bring in sleep, steps and raw heart rate, and
works without connecting.

## Data Synced

Measurements (`getmeas`, category 1: real measurements, not user objectives) are stored as time series points
with source `withings`, at the time of the measurement.

| Withings measure type        | Stored as                  | Unit      |
| ---------------------------- | -------------------------- | --------- |
| 1 Weight                     | `weight`                   | kg        |
| 4 Height                     | `height`                   | m         |
| 5 Fat free mass              | `lean_body_mass`           | kg        |
| 6 Fat ratio                  | `body_fat`                 | %         |
| 77 Hydration                 | `body_water_mass`          | kg        |
| 88 Bone mass                 | `bone_mass`                | kg        |
| 9 Diastolic blood pressure   | `blood_pressure_diastolic` | mmHg      |
| 10 Systolic blood pressure   | `blood_pressure_systolic`  | mmHg      |
| 11 Heart pulse               | `heart_rate`               | bpm       |
| 12 Temperature, 71 Body temp | `body_temperature`         | °C        |
| 54 SpO2                      | `spo2`                     | %         |
| 123 VO2 max                  | `vo2_max`                  | mL/kg/min |

Withings sends each value as `value × 10^unit`; Aurboda stores the decoded number, which is already in the
units above, so nothing is converted. A value of 0 or less is no reading, and a body fat ratio of 100 % or more
or an SpO2 above 100 % is left out, as in the export import. Other measure types are not read.

The API and the export import both write source `withings`. The API's value wins: a measurement edited in
Withings after it was synced is updated in Aurboda at the next sync, and a point equal to the stored one is left
alone. A point deleted in Aurboda is not brought back. The export import adds only points Aurboda does not hold
yet.

The API also offers fat mass (type 8), muscle mass (76), skin temperature (73), pulse wave velocity (91), sleep,
activity, workouts, ECG and HRV. Aurboda does not read these.

New weight feeds the basal metabolic rate, so calories are recomputed for the days a sync wrote (at most the last
30 days). The activity deductions and FFMI follow over the span of measurement times the sync wrote.

## Admin Setup

1. Create an application in the [Withings developer dashboard](https://developer.withings.com/dashboard/)
   (the public API integration).
2. Set its callback URL to `https://<your-api-host>/auth/withingscb`, shown in **Admin Settings → Withings
   API**.
3. Enter the client ID and client secret there.

Aurboda subscribes each connected user to notifications at `https://<your-api-host>/webhooks/withings`, also
shown in Admin Settings. Withings calls that address when the subscription is made, so the API host must be
reachable from the internet; without that the connection still works and new measurements arrive with the
regular sync. When a reverse proxy guards the API, the path must be open (see [docs/proxy](./proxy/)).

## User Setup

Go to **Data Sources → Withings** and click **Connect Withings**. Grant access on Withings (scopes
`user.metrics` and `user.info`) and you are sent back to Aurboda, which finishes the connection, subscribes to
notifications and starts syncing. The page shows whether notifications are subscribed and offers **Retry push
subscription** when they are not.

## Pull-Based Sync

The background scheduler pulls new measurements every 60 minutes by default. The interval can be changed on the
Withings page (or in `sync_intervals.withings`) but is never shorter than 10 minutes.

- **First sync and full re-sync** fetch the last 365 days (or from the given `start_date`).
- **Incremental syncs** ask for everything Withings changed since the last sync, less a day of overlap
  (`lastupdate`), so measurements entered or uploaded late are caught too.
- A rate limit answer (Withings status 601) holds the sync for ten minutes.
- A refused or revoked authorization marks the sync failed and raises the reconnect alert.
- A call to Withings may take 30 seconds and answer 20 MB, redirects are not followed, and a sync reads at most
  500 pages; past any of these the sync fails and the next one tries again.
- A measure whose scale is not a whole power of ten from −10 to 10, whose value is not a finite number, or that is
  dated 1970 or earlier, or 2100 or later, is left out.

### History

After the first sync, the older history is walked a year at a time, back to 2009, one window per background tick
and at most one every ten minutes. A full re-sync starts the walk again.
A window that fails is tried again after the same ten minutes.

## Push Notifications

Aurboda subscribes for weight and body composition (appli 1), temperature (2), blood pressure and SpO2 (4) and
account changes (46). A notification names the Withings user and the time span that changed; Aurboda answers 200
at once, finds the Aurboda user by the Withings user id, and syncs that span (at most 30 days back) about five
seconds later, merging the notifications that arrive in the meantime. A steady stream of notifications delays
the sync by at most a minute, and a notification less than a minute after the last sync a notification started
waits until that minute is up. A notification that the user unlinked the application triggers a check of the
authorization instead, which marks the connection failed when Withings refuses it.

Withings does not sign its notifications, so each user is subscribed with a callback URL of their own, whose
`token` parameter only this server can make. A notification without the right token for the user it names is
answered 200 and ignored. The token is derived from the client secret, so changing the secret in Admin Settings
makes the daily check replace the subscriptions; until then notifications are ignored and the regular sync
brings the measurements. The token shows in the access log of a reverse proxy. All it allows is starting a sync
of that user at most once a minute and, with an unlink notice, a check of the authorization.

The body is never trusted for data either: it only decides when to sync, and the data always comes from the API
with the user's own token. Deductions run over the times of the measurements the sync wrote, never over the span
a notification names. Each sync a notification starts is recorded in the user's audit log.

Subscriptions are checked once a day and made again when one is missing. Their state is kept as the sync state
of provider `withings_push` and shown on the Withings page and in `GET /sync/withings/status`.
`POST /auth/withings/subscribe` (MCP `run_source_task` with `task: "subscribe_withings_push"`) subscribes again on demand.

When two Aurboda users connect the same Withings account, notifications reach the one who connected last, whose
daily check also cancels the other's subscriptions. The other account keeps syncing on the schedule. From its next
daily check its Withings page says that another Aurboda account receives the notifications, and **Retry push
subscription** answers the same. Reconnecting Withings on that account moves the notifications to it. That is also
how it gets them after the account that had them disconnected.

## Disconnecting

**Disconnect** on the Withings page revokes the notification subscriptions, forgets the authorization and the
Withings user id, and stops syncing. Data already synced is kept. Deleting the account does the same.
