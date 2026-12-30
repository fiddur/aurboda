# ActivityWatch

[ActivityWatch](https://activitywatch.net/) is an open-source, privacy-preserving activity tracker that runs locally on your machine. It tracks which windows and applications you use, making it an alternative to RescueTime that keeps your data on your own device.

## Why ActivityWatch?

- **Open source and free** — no API key subscription required
- **Runs locally** — data stays on your device until you push it
- **More accurate** — tracks terminal emulators (Alacritty, etc.) and editors correctly
- **Multi-device** — one Aurboda account can receive pushes from multiple computers
- **Android support** — via the [aw-android](https://github.com/ActivityWatch/aw-android) app

## Architecture

ActivityWatch runs as a **local daemon** on your desktop or phone. Aurboda's backend runs on a server. Unlike RescueTime (cloud pull), the backend cannot query ActivityWatch directly.

**Solution:** A lightweight push agent runs on each device, periodically querying ActivityWatch's local REST API and forwarding events to Aurboda via `POST /api/sync/activitywatch`.

```
ActivityWatch (local)  →  Push Agent (cron/systemd)  →  Aurboda API
```

## Data Synced

Each record contains:

| Field                     | Description                                              |
| ------------------------- | -------------------------------------------------------- |
| `activity`                | Application name (e.g., "firefox", "emacs", "alacritty") |
| `duration_sec`            | Time spent in seconds                                    |
| `start_time` / `end_time` | Precise timestamps                                       |
| `device_name`             | Hostname or configured device name                       |
| `source`                  | Always `activitywatch`                                   |

The agent sends each foreground window's title as ActivityWatch reported it.

An event whose app name is longer than 255 characters is stored with the name cut to 255, and
NUL characters are removed from app names and titles, so such an event cannot block the upload.

### Browser tabs

Browser tab capture is **off by default and switched on per device**. With it on, each
foreground browser event also carries the active tab: its hostname and path, tab title, tab
group and whether it played sound. Open a productivity record in Aurboda to see its sites and
paths.

- URL credentials, queries and fragments are stripped on the device; only hostname and path
  leave it. The desktop agents (Linux, macOS, Windows) send a tab title or browser window title
  that looks like an address blank, and other apps' window titles unchanged. The Android app
  keeps the title and replaces an address inside it, in any app's title, with its host and path,
  dropping credentials, query and fragment.
- A private tab clears the title and tab details of its foreground event, and they stay cleared
  when the event is uploaded again.
- Background tabs add no time: only the foreground window counts.
- On desktop, install the ActivityWatch browser extension for tab changes, tab groups and sound.
  A window watcher that reports the URL itself also works without the extension.

To switch it on:

- **Linux and macOS:** end the [install command](#quick-install) with `bash -s -- --browser`.
- **Windows:** put `$env:AURBODA_BROWSER='1'; ` before the PowerShell install command.
- **Data Sources page:** tick **Include browser tabs** before copying the command; it adds either.
- **Manual setup:** add `AW_BROWSER=1` to `~/.config/aw-aurboda/env`.
- **Android:** turn on **Include browser tabs** under **ActivityWatch Sync** in the app,
  under **Sync** (a tab, or under More).

Running the install command again without the option turns it off.

Time in one browser event is split by tab for screen-time categories: each tab's time counts under
the category its site, path or tab title matches, and the rest of the event under the browser's own
category (see [Browser time by site](features/screentime-categories.md#browser-time-by-site)). Top
Apps and the category charts leave out the tabs in excluded categories.

### History and progress

Each run uploads recent events first (desktop: the last hour; Android: the last 30 minutes),
then catches up on older events from each foreground bucket page by page. Progress is saved
only after Aurboda accepted a page: if an upload fails, the next run retries from the last
saved checkpoint. Desktop logs report the time covered. When ActivityWatch is not running,
the desktop agent says so and exits without an error.

- A **new** install uploads each foreground bucket from its beginning, which can take many runs.
- A desktop install **upgraded** from the earlier agent (by running the install command again)
  also uploads each bucket from its beginning. The earlier agent stored an event that crossed one
  of its five-minute reads as several pieces; when the whole event arrives, Aurboda replaces the
  first piece and removes the others, so the time is not counted twice. If you had deleted that
  first piece in Aurboda, the whole event is not stored again (the deletion blocks it) and the
  other pieces are still removed, so the rest of that event's time disappears too.
- Desktop checkpoints belong to the ActivityWatch URL, Aurboda API URL, device name and token.
  An agent upgraded from unscoped checkpoints adopts them for the configuration it runs with.
  Changing any of those settings starts a full backfill once for the new configuration;
  returning to a previous configuration resumes its checkpoints. Rotating the API token counts
  as a new configuration, so the next runs read the history once more: Aurboda replaces events
  it already stored, it does not duplicate them. A checkpoint file that cannot be read is reported
  and ignored: that run reads the history again, and its first saved page replaces the file.
  To replay older events deliberately, set `AW_SYNC_FROM` for one run to a UTC time earlier than
  the saved checkpoint, for example `2026-10-01T00:00:00Z`. Once the agent saves the first replay
  page, subsequent runs resume the backfill. If the run ends before then, retry with
  `AW_SYNC_FROM` set. Remove it afterwards: left in `~/.config/aw-aurboda/env`, a crontab line or
  a persistent environment variable, it makes every run read again from that time, which is
  harmless (Aurboda replaces the events) but wasteful.
- The Android app ignores its earlier checkpoint and uploads each bucket from its beginning
  once after the upgrade: the earlier reader kept only the newest 500 events of its first sync,
  so older history never reached Aurboda. Events already uploaded are replaced, not duplicated.
- On Android, a caught-up checkpoint rests on the newest event seen, because ActivityWatch for
  Android can add events with older timestamps later. The newest app-only event is uploaded again
  once it has grown. Events with browser details can also be replayed to pick up tab changes.
  **History checked through** can advance across periods with no events, and **Last upload** is the
  last time Aurboda accepted a batch.
  Android keeps history checkpoints separately for each Aurboda server and account.
- Turning [browser tab capture](#browser-tabs) on starts a separate checkpoint, so the device
  reads its history once more to add the tab details ActivityWatch still has; turning it off
  resumes the earlier checkpoint.

### AFK Filtering

The push agent automatically filters out screentime events that fall entirely within an AFK (away from keyboard) period, as reported by `aw-watcher-afk`. This prevents idle time (e.g. overnight screen-on) from inflating screentime totals.

Events that only partially overlap with an AFK period are kept (conservative approach). If `aw-watcher-afk` is not running, no filtering is applied.

## Admin Setup

No server-side configuration is needed. Each user sets up their own push agent with their own API token.

## User Setup

### Quick install

1. Install [ActivityWatch](https://activitywatch.net/) and start it.
2. In Aurboda, open **Data Sources → ActivityWatch (Desktop)** (new accounts also find it in the
   dashboard's **Get started** guide, unless they left Screen time out of the menu), pick your operating system and press **Show my command**.
   That creates your API key, which can only send app usage, and shows a one-line command; **Copy**
   copies it with the key.
3. Paste it into a terminal (Linux, macOS) or PowerShell (Windows) on the computer to track.

Linux and macOS:

```bash
curl -fsSL https://aurboda.net/api/agents/activitywatch.sh | AURBODA_TOKEN='<TOKEN>' bash
```

Windows (PowerShell 5.1 or later):

```powershell
$env:AURBODA_TOKEN='<TOKEN>'; irm https://aurboda.net/api/agents/activitywatch.ps1 | iex
```

The command contains your personal key: don't share it. Running it again replaces the installed
files and keeps a single schedule.

On Linux and macOS the older `bash -s -- --token '<TOKEN>'` still works, but an argument is visible
to other users of the computer in the process list while the installer runs; the environment is not.

An `http://` server URL works, but your API key and activity data are then sent unencrypted, on
every run. The installers warn about it unless the server is this computer; use `https://` unless
the server is on your own network.

**Linux and macOS** (`activitywatch.sh`, bash, no `sudo`):

- checks for `curl` and `python3` (on macOS without it, it tells you to run
  `xcode-select --install`) and warns, without failing, when ActivityWatch is not answering at
  `http://localhost:5600` yet;
- uploads with that `python3`, so it needs a CA bundle: a `python3` installed from python.org
  on macOS has none until its **Install Certificates** command has been run, and the upload
  fails with a certificate error until then;
- installs the [push agent](#create-the-script) as `~/.local/bin/aw-to-aurboda.sh` and its
  settings (`AURBODA_URL`, `AURBODA_TOKEN`, `DEVICE_NAME`) in `~/.config/aw-aurboda/env`, mode 600 —
  the key is never written into a unit file or crontab; the agent keeps its progress in
  `~/.local/state/aw-aurboda/coverage-v2-<scope>.json` (`coverage-browser-v1-<scope>.json` with
  browser tab capture on);
- runs it every 5 minutes: on Linux a systemd user timer (`aw-aurboda.timer`), or a crontab
  entry marked `# aw-aurboda` where `systemctl --user` is unavailable; on macOS a launch agent,
  `~/Library/LaunchAgents/net.aurboda.aw-push.plist` (`StartInterval` 300, logging to
  `~/.local/state/aw-aurboda/push.log`);
- runs the agent once and prints the result.

Options go after `bash -s --`, in place of the plain `bash`: `--device <name>` (default: the
hostname), `--url <api url>` (another Aurboda server), `--browser` (adds `AW_BROWSER="1"` to the settings file, switching on
[browser tab capture](#browser-tabs)), and `--uninstall`, which removes the agent, its schedule and its settings:

```bash
curl -fsSL https://aurboda.net/api/agents/activitywatch.sh | bash -s -- --uninstall
```

**Windows** (`activitywatch.ps1`, no administrator rights): installs a PowerShell port of the
agent (same bucket discovery, AFK filtering, paging and payload; progress in
`coverage-v2-<scope>.json` beside its settings, `coverage-browser-v1-<scope>.json` with browser
tab capture on) as
`%LOCALAPPDATA%\aw-aurboda\aw-to-aurboda.ps1` with its settings in `config.json` beside it, and
registers the scheduled task **Aurboda ActivityWatch push** for the current user, every 5 minutes
in a hidden window. Set `$env:AURBODA_DEVICE` to name the computer (default: its computer name)
or `$env:AURBODA_URL` for another server before running it, and `$env:AURBODA_BROWSER='1'` to
switch on [browser tab capture](#browser-tabs) (saved as `"browser": true` in `config.json`). To
uninstall:

```powershell
$env:AURBODA_UNINSTALL='1'; irm https://aurboda.net/api/agents/activitywatch.ps1 | iex
```

If ActivityWatch requires authentication, add `--aw-key-file /path/to/private/key`
when running the shell installer. Windows users can set
`$env:AURBODA_CONFIGURE_AW_KEY='1'` before running the PowerShell installer and
enter the key at its hidden prompt. The key is saved in a user-only file on
Unix or protected by the current Windows account's DPAPI credentials. The agent
sends this key only to the local ActivityWatch API over loopback. It sends the
separate Aurboda API token to the configured Aurboda upload endpoint.

Reinstalling without supplying a local key keeps the saved key. To clear it while
keeping the agent installed, remove `~/.config/aw-aurboda/aw-api-key` on Linux or
macOS, or run
`Remove-Item -LiteralPath (Join-Path $env:LOCALAPPDATA 'aw-aurboda/aw-key.xml')`
in PowerShell on Windows. The next run tries the local API without a key.

The scripts are served without authentication by `GET /api/agents/activitywatch.sh` and
`GET /api/agents/activitywatch.ps1`, with the server's `API_BASE_URL` filled in. They have no MCP
twin: they are scripts for a shell, like the OpenAPI document.

### Manual setup

For an ActivityWatch server that requires a local API key, the runner reads the key from
`~/.config/aw-aurboda/aw-api-key` (or the file `AW_API_KEY_FILE` names) and sends it only to a
loopback ActivityWatch URL. It keeps its progress in `$XDG_STATE_HOME/aw-aurboda/coverage-v2-<scope>.json`
(default `~/.local/state/aw-aurboda/`; `coverage-browser-v1-<scope>.json` when `AW_BROWSER=1`
switches on [browser tab capture](#browser-tabs)). The runner no longer reads a `last_sync` left there by
an earlier agent; that file can be deleted.
To set up an agent by hand:

#### 1. Install ActivityWatch

Download and install ActivityWatch from [activitywatch.net](https://activitywatch.net/). Start the daemon — it runs on `http://localhost:5600` by default.

#### 2. Get your Aurboda API token

1. Log into Aurboda and open **Data Sources → ActivityWatch (Desktop)**
2. Click **Generate API Token** and copy the token

The token is a named API token, called `ActivityWatch`. It can only send app usage (`source:activitywatch`)
and is refused everywhere else, reading data included. It is shown once, so copy it then. It is listed
under **Settings → API tokens**, with when it was last used, and can be revoked there; a revoked token
stops working at once.

> Keep this token to yourself: anyone who has it can send app usage to your account.

An agent set up earlier may hold a token with full access, which reads and changes all your data. It keeps working.
To limit it, press **Edit** on it under **Settings → API tokens** and choose **One data source**, ActivityWatch. The
token itself stays the same, so nothing has to change on the computer and the agent goes on where it was. Do not
replace it with a new token for this: a new one makes the agent
[read its whole history again](#history-and-progress). See
[API tokens](mcp-server.md#bearer-token-for-claude-desktop--api-clients).

#### 3. Set up the push agent

The push agent is a shell script that reads from ActivityWatch's local API and sends events to Aurboda.

##### Create the script

Download the shell installer from your Aurboda server at `/api/agents/activitywatch.sh`.
For manual setup, save the runner between the two `AGENT_EOF` markers as
`~/.local/bin/aw-to-aurboda.sh` and make it executable.

##### Configure the script

The agent takes your server URL (`AURBODA_URL`), your token (`AURBODA_TOKEN`) and a friendly name for this
device (`DEVICE_NAME`) from the settings file you create in [step 4](#4-schedule-the-push-agent).
A variable set for a single run overrides the file.

With a saved configuration, setting only `AURBODA_TOKEN` uses the installed
server URL and device name. To switch servers, supply both `AURBODA_URL` and `AURBODA_TOKEN`.
Without a saved configuration, `AURBODA_URL` defaults to `https://aurboda.net/api`.

##### Test it manually

For a one-off run before the settings file exists, pass the settings inline:

```bash
AURBODA_URL=https://aurboda.net/api \
AURBODA_TOKEN=your-token \
DEVICE_NAME=laptop \
~/.local/bin/aw-to-aurboda.sh
```

#### 4. Schedule the push agent

Save the settings in `~/.config/aw-aurboda/env`, which the agent reads on every run, so the key is in
neither the crontab nor a unit file, nor on a command line. Create the directories first:

```bash
mkdir -p ~/.config/aw-aurboda ~/.local/state/aw-aurboda
```

Then save the file:

```ini
AURBODA_URL=https://aurboda.net/api
AURBODA_TOKEN=your-token-here
DEVICE_NAME=laptop
```

```bash
chmod 600 ~/.config/aw-aurboda/env   # protect the token
```

##### Option A: cron

```bash
crontab -e
```

Add:

```
*/5 * * * * ~/.local/bin/aw-to-aurboda.sh >> ~/.local/state/aw-aurboda/push.log 2>&1
```

##### Option B: systemd user timer (Linux, recommended)

Create `~/.config/systemd/user/aw-aurboda.service`:

```ini
[Unit]
Description=ActivityWatch → Aurboda push agent
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=%h/.config/aw-aurboda/env
ExecStart=%h/.local/bin/aw-to-aurboda.sh
StandardOutput=journal
StandardError=journal
```

Create `~/.config/systemd/user/aw-aurboda.timer`:

```ini
[Unit]
Description=Run ActivityWatch → Aurboda push every 5 minutes

[Timer]
OnCalendar=*:0/5
Persistent=true

[Install]
WantedBy=timers.target
```

Enable and start:

```bash
systemctl --user daemon-reload
systemctl --user enable --now aw-aurboda.timer
systemctl --user status aw-aurboda.timer
```

## Multiple Computers

Each computer runs its own ActivityWatch daemon and its own push agent. Set a different `DEVICE_NAME` on each machine (e.g. `laptop`, `workstation`). All devices use the same `AURBODA_TOKEN`.

Aurboda stores a separate `device_name` with each productivity record. Existing RescueTime records have an empty device name. The unique deduplication key is `(source, start_time, activity, device_name)`, so data from different devices never conflicts.

## Android

The [ActivityWatch Android app](https://github.com/ActivityWatch/aw-android) runs `aw-server-rust` as a native library, exposing the standard ActivityWatch REST API at `localhost:5600` on the device. The Aurboda Android app queries it directly — no Tasker or Termux needed.

### Setup

Starting with the stable v0.14.0 release (13 September 2026 UTC), ActivityWatch for Android requires an API key for its local API by default. See the [ActivityWatch Android v0.14.0 release notes](https://github.com/ActivityWatch/aw-android/releases/tag/v0.14.0).

1. Install [ActivityWatch for Android](https://github.com/ActivityWatch/aw-android) and ensure it is running.
2. In ActivityWatch, open its side menu by swiping right from the very left edge of the screen. There is no button for it: the menu icon at the top opens the dashboard's own menu (Activity, Timeline, Stopwatch, Tools, Raw Data, Settings), which has no key. With gesture navigation, a quick edge swipe counts as Back, so hold your finger on the edge for a moment before dragging right.
3. Under **Misc**, tap **API Authentication**, then tap **Copy Key**. (Turning off **Require API Authentication** there also works, after restarting ActivityWatch, but leaves its local data open to every app on the phone.)
4. In the Aurboda app, open **Sync** (a tab, or under More) and enable **ActivityWatch Sync**.
5. Paste the key into **Local ActivityWatch API key** and tap **Save key**.

Aurboda syncs app-usage events during foreground **Sync Now** and every 15 minutes when background sync is enabled. The app stores the local key in encrypted preferences on the phone and excludes it from backups and device transfers. To clear it, leave the field empty and tap **Remove saved key**.

### How it works

- Aurboda checks `http://localhost:5600` with a 2-second connection timeout. It skips an unreachable service ("Not detected") and reports HTTP 401 or 403 as a missing or rejected local key.
- It fetches app-usage buckets (`currentwindow` type or `aw-android-appevents-*` buckets).
- Events are mapped to the `ActivityWatchEvent` format and POSTed to the backend with `is_mobile: true`.
- The `device_name` is set to the Android device model name automatically.
- Each bucket has its own history checkpoint, so an initial backfill can take multiple sync runs.
- With **Include browser tabs** switched on (it is off by default) and a web bucket recorded by ActivityWatch on this device, the uploader matches tab observations to the foreground browser package and time interval. An app-only observation is still uploaded when no tab matches. With the switch off, no tab details are read or sent.
- Open a productivity record in Aurboda to see its sites and paths. URL credentials, queries and fragments are stripped on the device.

## Upload acknowledgement

Aurboda returns HTTP 200 with `success: true` and `result.status: "success"` after the
import commits. If the import fails, Aurboda returns HTTP 500 and rolls back the
batch. The uploader keeps its checkpoint and retries the batch.

A stored ActivityWatch record that lies inside a newly uploaded event of the same app, title and
device is treated as a piece of that event and removed.

`records_stored` counts raw observations that the batch added or extended. An unchanged replay can be acknowledged with `records_stored: 0`. Deduction rules are notified over the submitted events’ time range whenever the batch adds or extends records, widened to every screen-time span the import created, moved or removed — a late batch that joins two spans changes them beyond its own range.

### Screen-time spans

- Each import rebuilds the device's screen-time span activities from the stored
  observations, not from the uploaded batch alone, so batches that arrive late or out of
  order still join into one span. Each device has its own spans.
- A span you delete stays deleted: later imports do not bring it back, and new spans of
  the same category stop at its edges.
- A span with a note or an override keeps its start and end while the observations still
  produce a span of its category over it. Time added next to it becomes a separate span.
  Once the observations no longer produce it, for example after the app moves to another
  category, it is removed so its time is not counted twice; it comes back, with its note,
  when they produce it again, even if it now starts earlier or later.
- Spans from before this change have no device. They are adopted once, in the background,
  after the first upload that finds them, and deduction rules are notified over the spans
  the adoption changed. A span deleted before that adoption comes back once.

## Sync Status

Check when each device last pushed:

- **REST:** `GET /api/sync/activitywatch/status`
- **MCP:** `get_sync_status(provider="activitywatch")`

## Transition from RescueTime

ActivityWatch data coexists with RescueTime data — both sources are stored under `source = 'rescuetime'` and `source = 'activitywatch'` respectively in the `productivity` table. All productivity queries return both sources transparently.

To switch completely, simply stop the RescueTime sync and keep only the ActivityWatch push agent running.
