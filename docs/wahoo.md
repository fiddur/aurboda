# Wahoo

Aurboda can connect to your Wahoo account and import every workout recorded with a Wahoo device or app
(ELEMNT bike computers, the Wahoo app, KICKR sessions). Each workout's FIT file goes through the
[activity files import](./data-import.md#activity-files), exactly as if you had chosen it on the Import history tab.

Aurboda asks Wahoo for your profile and your workouts and nothing else. For a route that needs no Wahoo app
on the server, the Wahoo app can also save rides to a [Dropbox](./dropbox.md) folder.

## What is synced

| Wahoo data           | Stored as                                                                     | Notes                                                                        |
| -------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| A workout's FIT file | An activity with its time series, locations and GPS track (`source: aurboda`) | As in [activity files → What is imported](./data-import.md#what-is-imported) |

- A workout Wahoo has no file for (yet) is tried again on every sync for three days, since Wahoo may still be
  processing the ride.
- A workout whose file fails to download or import is tried again on the next two syncs, three times in
  all, wherever it is in the list.
- A file already imported, through Wahoo, Dropbox or by hand, is recognised by its content and not stored
  twice; so is a session Aurboda already has from another source, such as Strava or Garmin.
- Wahoo does not share workouts that came into Wahoo from another app, so those never reach Aurboda this way.
- Aurboda only reads. It never writes anything to your Wahoo account, and Wahoo routes, plans and power
  zones are not imported.

## Admin setup

The server needs a Wahoo API app. One app serves every user of the server.

1. Sign in at the [Wahoo developer portal](https://developers.wahooligan.com/) and create an application.
2. Give it the scopes `user_read`, `workouts_read` and `offline_data` (the last one lets Aurboda keep the
   connection without asking again every two hours).
3. Add the redirect URI `{API_BASE_URL}/auth/wahoocb`, for example
   `https://aurboda.example.com/api/auth/wahoocb`. The admin settings page shows the exact value.
4. Copy the **Client ID** and **Client secret** into **Admin settings → Wahoo API** (or
   `PATCH /api/admin/settings` with `wahoo_client_id` and `wahoo_client_secret`; it needs a
   signed-in session, not an API token).
5. For [webhooks](#webhooks), enter the webhook URL `{API_BASE_URL}/webhooks/wahoo` (for example
   `https://aurboda.example.com/api/webhooks/wahoo`; the admin settings page shows it) in the app's settings,
   choose a webhook token there, and save the same token as **Webhook token** in **Admin settings → Wahoo
   API** (`wahoo_webhook_token`). It must have at least 24 characters; `openssl rand -hex 24` makes a good
   one. It is stored like a secret: the settings only say whether one is set.

### Sandbox and production

Wahoo counts calls per app, shared by every user of the server. A new app starts in the sandbox, which allows
25 calls per 5 minutes, 100 per hour and 250 per day; production allows 200, 1000 and 5000, and an app gets it
only after Wahoo has reviewed and approved it ([Wahoo's
limits](https://cloud-api.wahooligan.com/#rate-limiting)). Listing 30 workouts is one call and each workout's
details are one more (the file download itself is not counted), so in the sandbox a long history fills in over
several syncs, each going on where the last one stopped (see [How sync works](#how-sync-works)). Ask Wahoo for
production access when more than a handful of people use the server.

## User setup

1. Open **Data sources → Wahoo** and press **Connect Wahoo**. Wahoo asks you to allow access.
2. Press **Sync now**, or wait for the next background sync.

While the first syncs still go through your history, the page says how many pages of 30 workouts are done.

**Disconnect** revokes Aurboda's access at Wahoo, forgets the token, the sync state, how far the history was
listed and which Wahoo user the account is (so webhook events for it are ignored). Activities already
imported stay, and so does the record of which workouts were imported, so connecting again does not fetch
them again.

## How sync works

- **Polling.** The background scheduler syncs Wahoo like the other
  [pull-based sources](./data-sources.md#sync-behavior), at the `wahoo` key of `sync_intervals` (30 minutes by
  default). **Sync now** starts a pass straight away. With [webhooks](#webhooks) set up, new workouts
  arrive by themselves and polling is the safety net that catches what an event missed.
- **Only what is new.** A pass lists your workouts newest first, 30 to a page. For each page it fetches the
  workouts that need work, oldest first within the page, and imports their files, then reads the next page;
  it stops at the first page whose workouts are all settled. Each workout's outcome (`imported`, `no_file`
  or `failed` with its attempt count) is kept, so later passes skip it.
- **History, page by page.** Until the whole list has been read once, a pass goes on after that settled page
  from the page the last pass stopped on (kept per user in `wahoo_history`), to the end of the list, storing
  the next page after each one it finishes. New workouts only push older ones to later pages, so going on
  from a stored page may read a workout again but never skips one. Reaching the last page marks the history
  complete; from then on a pass reads only until the first settled page. While a workout past the first
  page has failed and has attempts left, the stored page stays on its page (and a complete history is
  opened again there), so the next pass reads that page and tries the workout again.
- **One import run per pass.** A pass that imports files opens one run of the activity files import, so each
  pass shows in the [import history](./data-import.md) with an outcome per file, under the path
  `wahoo/<workout id> <name>.fit`. A run abandons only an open run of its own kind (a pass, a webhook event,
  a manual upload, a Dropbox or a Nextcloud pass), so they never close each other's.
- **Rate limit.** Every Wahoo answer says how many calls are left in the day, the hour and the five minutes;
  the lowest of the three counts. When two or fewer are left, or Wahoo answers 429, the pass stops, keeps
  what it settled, and stores Wahoo's reset time as the sync state's `retry_after`, with the state
  `rate_limited`. The limit is per app, so the server also holds every user's pass until then (in memory;
  after a restart the first call finds the limit again). The next pass goes on from the page the stop
  happened on. A stop past the first page also marks the history incomplete again, so the next pass reads on
  from there past the settled pages before it; a stop on the first page leaves its unsettled workouts first
  in the list, where the next pass finds them anyway. A pass that fails on a page past the first, for example
  because Wahoo answers 500, leaves that page for the next pass in the same way.
- **Bounds.** A pass lists at most 2000 pages (60,000 workouts); the next one goes on from the page it stopped
  on. A call to Wahoo is given up after 30 seconds, which ends the pass, and a file download after 5 minutes
  or once it passes the 64 MB an activity file may have, which fails that workout.
- **Tokens.** Wahoo allows ten live tokens per user and app, so Aurboda uses the stored access token until it
  expires and only then refreshes it, keeping the new refresh token Wahoo hands out each time.
- **Reset** (`DELETE /api/sync/wahoo/state`, MCP `reset_sync_state` with `provider: "wahoo"`) forgets the
  sync state, a rate-limit hold included. Which workouts were imported and how far the history was listed
  are kept.
- **A refused connection.** When Wahoo turns down the refresh token or the access token, for example after
  you removed Aurboda from your Wahoo account, the [`sync_auth_failed` alert](./data-sources.md#sync-alerts)
  is raised; connect again on the page. Wahoo never raises a quiet-source alert: rides are irregular.

## Webhooks

Wahoo can tell the server about each new workout as soon as it is processed, so it arrives within moments
instead of at the next poll.

- **URL and token.** Wahoo posts JSON events to `https://<host>/api/webhooks/wahoo` (the webhook URL in the
  Wahoo app's settings). Each event carries the webhook token chosen in the Wahoo developer portal, and the
  server compares it with `wahoo_webhook_token`. Without a token set on the server, or with another, the
  event is answered 401 and logged on the server without the token. Since Wahoo retries a failed delivery
  after 30 minutes, 4 hours, 24 hours and 72 hours, set the token on both sides together.
- **Keep the token long and secret.** It is one secret for the whole server, not one per user, and the only
  proof that an event comes from Wahoo. Whoever holds it can make the server import a file from Wahoo's file
  server into the account of any connected user.
- **What an event does.** A `workout_summary` event (the type may also arrive as `event_type`) names the
  Wahoo user and the workout and links its FIT file. The server answers 200 at once, then imports the file
  in an activity files import run of its own, under the same path a pass uses (`wahoo/<workout id>
<name>.fit`, the name when the event carries one), and records the outcome as a sync pass would. One
  user's events are imported one at a time. A workout already imported is skipped; one without a file yet
  is recorded as `no_file`, which the scheduled pass tries again. An event costs no Wahoo API call: the file
  comes from Wahoo's CDN.
- **Only Wahoo's CDN.** The event is authenticated by the shared token only, so its file link is fetched
  only over https from `wahooligan.com` or a host under it, without a username, password or port in the link
  and without following a redirect. Any other link is not fetched: the workout is recorded as `no_file`, the
  host is written to the user's audit log, and the scheduled pass imports the workout with the link the API
  names.
- **Which user.** The server keeps which Wahoo user id belongs to which account (`wahoo_user_mappings` in
  the central database), written when the connection completes by asking Wahoo for the user (`GET
/v1/user`); a connection whose user cannot be read fails and is revoked. Accounts connected before
  webhooks get their mapping on the next scheduled pass, which spends that one call. Events for an unknown
  user, other event types and events without a workout are answered 200 and ignored, so Wahoo does not send
  them again. Events for a read-only account are acknowledged but not imported.
- **One Wahoo account, two Aurboda users.** Events reach the user who connected last; the other one's
  workouts arrive with the scheduled sync. Reconnecting Wahoo on that account moves the events to it.
- **Polling stays.** The scheduled pass still runs; with webhooks it mostly finds nothing new.
- **Reaching the server.** Wahoo must reach `/api/webhooks/wahoo` over HTTPS. A deployment that limits
  `/api/webhooks/` to known sender addresses must let Wahoo's through. When a reverse proxy guards the API,
  the path must be open (see [docs/proxy](./proxy/)).

### REST and MCP

| What        | REST                           | MCP                                         |
| ----------- | ------------------------------ | ------------------------------------------- |
| Sync now    | `POST /api/sync/wahoo`         | `sync_wahoo`                                |
| Sync status | `GET /api/sync/wahoo/status`   | `get_sync_status` with `provider: "wahoo"`  |
| Reset       | `DELETE /api/sync/wahoo/state` | `reset_sync_state` with `provider: "wahoo"` |

Both statuses tell how far the history has been listed (`history_complete`, `history_next_page`); over MCP, and
in `GET /api/sync/status`, the two are under `wahoo_history` (left out of a status for all sources when Wahoo
has never synced).

Connecting and disconnecting go through the browser (`/auth/wahoo/connect`, `/auth/wahoo/disconnect`).
