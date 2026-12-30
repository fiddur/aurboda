# Dropbox

Aurboda can watch one folder in your Dropbox and import every activity file that lands in it. Apps that
upload their rides or runs to Dropbox — [Wahoo](#wahoo) most of all — then reach Aurboda with no upload by
hand. Each file goes through the [activity files import](./data-import.md#activity-files), exactly as if you
had chosen it on the Import history tab.

## What is synced

| Dropbox data                                                      | Stored as                                                                     | Notes                                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| FIT, GPX and TCX files, gzipped or not, in the folder or below it | An activity with its time series, locations and GPS track (`source: aurboda`) | As in [activity files → What is imported](./data-import.md#what-is-imported) |

- Only files whose names end in `.fit`, `.gpx` or `.tcx` (optionally `.gz`) are read; everything else in the
  folder is ignored. ZIP files are not opened.
- A file larger than 64 MB is skipped with an audit log entry. A download that goes on past the size Dropbox
  listed is cut off and recorded as failed.
- A file already imported, by Dropbox or by hand, is recognised by its content and not stored twice;
  so is a session Aurboda already has from another source, such as Strava or Garmin.
- Aurboda only reads. It never writes, moves or deletes anything in your Dropbox.

## Admin setup

The server needs a Dropbox app. One app serves every user of the server.

1. Open the [Dropbox App Console](https://www.dropbox.com/developers/apps) and choose **Create app**.
2. Choose **Scoped access** and **Full Dropbox**. An _App folder_ app cannot see the folders other apps
   write to, such as Wahoo's `/Apps/WahooFitness`, and Dropbox has no permission for one folder of another
   app. So every token the server holds can read that user's whole Dropbox; keep the server and its backups
   secured accordingly.
3. On the **Permissions** tab, tick exactly `account_info.read`, `files.metadata.read` and
   `files.content.read`, and press **Submit**. All three only read; tick nothing that writes.
4. On the **Settings** tab, add the redirect URI `{API_BASE_URL}/auth/dropboxcb`, for example
   `https://aurboda.example.com/api/auth/dropboxcb`. The admin settings page shows the exact value.
5. Copy the **App key** and **App secret** into **Admin settings → Dropbox** (or `PATCH /api/admin/settings`
   with `dropbox_app_key` and `dropbox_app_secret`; it needs a signed-in session, not an API token).

## User setup

1. Open **Data sources → Dropbox** and press **Connect Dropbox**. Dropbox asks you to allow read access.
   Dropbox has no permission for a single folder of another app, so **what you grant is read access to your
   whole Dropbox**. Aurboda reads only the folder you choose and its subfolders, only FIT, GPX and TCX files.
2. Set the folder to watch. It defaults to `/Apps/WahooFitness`; any folder path starting with `/` works, and
   `/` is the whole Dropbox.
3. Press **Sync now**, or wait for the next background sync.

**Disconnect** revokes Aurboda's access at Dropbox and forgets the token. The folder setting is kept;
activities already imported stay.

## How sync works

- **Polling.** The background scheduler syncs Dropbox like the other
  [pull-based sources](./data-sources.md#sync-behavior), at the `dropbox` key of `sync_intervals` (30 minutes by
  default). **Sync now** starts a pass straight away.
- **Only what changed.** The first pass lists the whole folder, sub-folders included. Aurboda then keeps
  Dropbox's cursor and later passes list only what was added or changed since. The cursor moves only once
  every file of a page is handled, so a pass cut short sees those files again.
- **One import run per pass.** A pass that finds files opens one run of the activity files import, so each
  pass shows in the [import history](./data-import.md) with an outcome per file. A file Dropbox refused
  (gone, for example) is recorded there as failed.
- **Downloads that fail for a while.** A 5xx answer, a network error or a request that times out (after 30
  seconds, a download after 5 minutes) ends the pass before that page's cursor is stored, so the next pass
  lists the page again; files already imported are recognised by their content.
- **Rate limit.** A 429 ends the pass the same way and stores the wait Dropbox names in `Retry-After` (five
  minutes when it names none, at most 24 hours) as the sync state's `retry_after`, with the state
  `rate_limited`; the scheduler starts no pass before it.
- **Connecting again.** Unless the account is known to be the one connected before (by its email), the next
  pass lists the folder from the start.
- **Changing the folder** forgets the cursor, so the next pass lists the new folder from the start. A pass
  running while the folder changes stops at its current page.
- **Reset** (`DELETE /api/sync/dropbox/state`, MCP `reset_sync_state` with `provider: "dropbox"`) forgets
  the sync state and the cursor; the next pass lists everything again and the importer skips what it has.
- **A refused connection.** When Dropbox turns down the refresh token, for example after you removed the app
  under Dropbox's _Connected apps_, the [`sync_auth_failed` alert](./data-sources.md#sync-alerts) is raised;
  connect again on the page. Dropbox never raises a quiet-source alert: rides are irregular.
- **Runs of their own.** Each run records what opened it: a manual upload, a Dropbox pass, a [Nextcloud](./nextcloud.md)
  pass, a Wahoo pass or a Wahoo webhook event. Starting a run abandons only an open run of the same kind, so a manual activity files
  import and a Dropbox pass never close each other's.

### REST and MCP

| What                    | REST                                                                | MCP                                                |
| ----------------------- | ------------------------------------------------------------------- | -------------------------------------------------- |
| Read the folder setting | `GET /api/dropbox/folder` (also the connected account email)        | `get_source_connection` with `provider: "dropbox"` |
| Set the folder          | `PUT /api/dropbox/folder` `{ "folder_path": "/Apps/WahooFitness" }` | `set_import_folder` with `provider: "dropbox"`     |
| Sync now                | `POST /api/sync/dropbox`                                            | `sync_source` with `provider: "dropbox"`           |
| Sync status             | `GET /api/sync/dropbox/status`                                      | `get_sync_status` with `provider: "dropbox"`       |

Connecting and disconnecting go through the browser (`/auth/dropbox/connect`, `/auth/dropbox/disconnect`).

## Wahoo

The Wahoo app uploads each finished workout as a FIT file to Dropbox: in the app, open
**Settings → Connected apps → Dropbox** and sign in. Files land in `/Apps/WahooFitness`, the folder Aurboda
watches by default. Workouts that never reached Dropbox can be brought in with the
[activity files import](./data-import.md#activity-files).

To give Aurboda access to your Wahoo workouts only, rather than to your whole Dropbox, connect
[Wahoo](./wahoo.md) directly instead.
