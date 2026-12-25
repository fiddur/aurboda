# Nextcloud

Connect your Nextcloud account and choose which of its calendars Aurboda imports. You sign in at your own
Nextcloud, which gives Aurboda an app password of its own: Aurboda never sees your password, and there are no
calendar links to copy. To add one calendar by its address instead, see
[Calendars (ICS)](./calendars.md#nextcloud-private-calendar).

## What is synced

| Nextcloud data                         | Stored as                                    | Notes                                                                                                         |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The events of the calendars you choose | Tags with start and end (`source: calendar`) | As in [Calendars → Data Synced](./calendars.md#data-synced), recurring, cancelled and removed events included |

- Your own calendars and those shared with you can be chosen. Task lists, subscriptions to other calendars and
  calendars in Nextcloud's trash are not listed.
- Aurboda only reads. It never changes anything in your calendars.

## Admin setup

None on a public server. There is no app to register: each user signs in at their own Nextcloud.

By default the Nextcloud address must use `https` and lead to a public address. On a private network whose
users are trusted with it, `CALENDAR_ALLOW_PRIVATE_ADDRESSES=true` ([docker.md](./docker.md)) also allows
private and loopback addresses, and plain `http`. It is the same setting as for ICS calendars.

## User setup

1. Open **Data sources → Nextcloud**, enter the address of your Nextcloud, such as
   `https://cloud.example.org`, and press **Connect**.
2. Follow **Sign in at Nextcloud**, sign in there and grant access. Aurboda notices by itself. You have 20
   minutes; after that, start again.
3. Tick the calendars to import and press **Save**, which also starts a sync.

A calendar you untick is no longer synced. Its events stay in Aurboda, under its name: a calendar chosen
later that gets the same name (another account's `Personal` after a disconnect, say) takes them over, and
removes the ones it does not have within the period it covers.

A calendar that is also added [with a link](./calendars.md) is read twice: both write the same events, which
carry the name of whichever synced last. Remove the link once the calendar is chosen here.

**Sign in again** makes a new connection without losing your choice of calendars, as long as it is the same
user at the same address. Signing in as another user or at another address starts with none chosen.

### Disconnecting

**Disconnect** withdraws the app password at Nextcloud and deletes the connection and the choice of calendars.
Events already imported stay. When Nextcloud cannot be reached, the page asks you to remove the app password
yourself: it is named Aurboda, under **Settings → Security → Devices & sessions** in Nextcloud.

## How sync works

- **Polling.** The background scheduler syncs Nextcloud like the other
  [pull-based sources](./data-sources.md#sync-behavior), at the `nextcloud` key of `sync_intervals` (30 minutes
  by default). **Sync now** starts a pass straight away.
- **Only what changed.** A pass lists the calendars once and reads those whose change tag (`ctag`) is new. Every
  chosen calendar is read at least once a day all the same, since recurring events are stored up to a year ahead
  and that year moves with the date. A calendar whose last read failed is read again at the next pass.
- **Names.** Events are told apart by the name of their calendar, so no two calendars share one. A chosen
  calendar is called what it is called in Nextcloud, with `(Nextcloud)` added when another calendar in Aurboda
  has that name, and keeps that name when you rename it in Nextcloud. The settings refuse an ICS calendar with
  the name of a chosen Nextcloud calendar.
- **One failing calendar** does not stop the others. Its error shows beside it, and the sync status names it.
- **Reset** (`DELETE /api/sync/nextcloud/state`, MCP `reset_sync_state` with `provider: "nextcloud"`) forgets
  the sync state and the change tags; the next pass reads every chosen calendar.
- **A refused sign-in.** When Nextcloud answers `401`, for example after you removed the app password there, the
  [`sync_auth_failed` alert](./data-sources.md#sync-alerts) is raised and the automatic sync
  stops until you use **Sign in again** (or a **Sync now** succeeds): Nextcloud slows down every request from
  an address that keeps failing to sign in. Nextcloud never raises a quiet-source alert.

The app password is stored on the server and never shown by the API.

### REST and MCP

| What                                  | REST                                                                                   | MCP                                            |
| ------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Read the connection                   | `GET /api/nextcloud`                                                                   | `get_nextcloud_connection`                     |
| Start signing in                      | `POST /api/nextcloud/login` `{ "server_url": "https://cloud.example.org" }`            | `start_nextcloud_login`                        |
| Ask whether the sign-in is finished   | `POST /api/nextcloud/login/poll`                                                       | `poll_nextcloud_login`                         |
| Disconnect, or drop a waiting sign-in | `DELETE /api/nextcloud`                                                                | `disconnect_nextcloud`                         |
| List the calendars                    | `GET /api/nextcloud/calendars`                                                         | `list_nextcloud_calendars`                     |
| Choose the calendars                  | `PUT /api/nextcloud/calendars` `{ "hrefs": ["/remote.php/dav/calendars/anna/work/"] }` | `set_nextcloud_calendars`                      |
| Sync now                              | `POST /api/sync/nextcloud`                                                             | `sync_nextcloud`                               |
| Sync status                           | `GET /api/sync/nextcloud/status`                                                       | `get_sync_status` with `provider: "nextcloud"` |

Choosing calendars replaces the whole selection and does not start a sync by itself.

## Troubleshooting

| Message                                                                                   | Meaning                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `The Nextcloud address must use https`                                                    | Only a server with `CALENDAR_ALLOW_PRIVATE_ADDRESSES=true` connects over `http`.                                                                                                                                                                                   |
| `The Nextcloud address is private …`                                                      | The address leads to a private or loopback address. Use a public one, or ask the admin to set `CALENDAR_ALLOW_PRIVATE_ADDRESSES`.                                                                                                                                  |
| `Could not resolve the Nextcloud host`                                                    | The host name does not exist, or the Aurboda server cannot look it up.                                                                                                                                                                                             |
| `Could not reach Nextcloud (ECONNREFUSED)` (or other)                                     | The host did not answer the Aurboda server.                                                                                                                                                                                                                        |
| `That address does not answer like a Nextcloud server`                                    | Something else answers there. Enter the address you open Nextcloud at, with its path if it has one (`https://example.org/nextcloud`).                                                                                                                              |
| `Nextcloud answered 404: check the address` or `… (a redirect): check the address`        | As above. Redirects are not followed: enter the address your browser ends up at.                                                                                                                                                                                   |
| `Nextcloud answered with a sign-in address on another host`                               | Nextcloud's own idea of its address differs from the one you entered, in scheme, host or port. Enter that address. Behind a proxy that handles https, Nextcloud answers with `http` addresses until its admin sets `overwriteprotocol` to `https` in `config.php`. |
| `Nextcloud refused the sign-in (401): sign in again`                                      | The app password was removed or no longer works. Use **Sign in again**.                                                                                                                                                                                            |
| `The calendar is no longer on Nextcloud`                                                  | A chosen calendar was deleted, or is no longer shared with you. Press **Save** to take it off the list.                                                                                                                                                            |
| Messages about the calendar itself (`Failed to fetch ICS …`, `The calendar expands to …`) | See [Calendars → Troubleshooting](./calendars.md#troubleshooting).                                                                                                                                                                                                 |
