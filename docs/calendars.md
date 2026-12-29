# Calendars (ICS)

Aurboda can sync events from any calendar that provides an ICS URL. Events are stored as tags, enabling correlation analysis between scheduled activities and health metrics.

## Data Synced

Calendar events are stored as **tags** with:

- Tag text: event summary (title)
- Start time and end time from the event
- Source: `calendar`

A **recurring event** becomes one event per occurrence, from the first one up to a year ahead (at most the latest 5,000 per event). An event whose rule cannot be expanded, or that cannot be read at all, is skipped, and what is stored of it stays. Excluded dates are left out, and an occurrence that was moved, renamed or cancelled on its own is stored that way.

Events that are **cancelled or removed** from the calendar are removed from Aurboda at the next sync, and come back if the calendar has them again. The removal is a soft delete. A published calendar that only covers a recent window keeps its older events in Aurboda: an event the calendar no longer mentions is only removed when it ends within or after the period the calendar still covers, which begins where the earliest of its non-recurring events ends. A calendar that has no non-recurring event at all removes just what it names: a cancelled or changed occurrence, never an event it no longer mentions. An event you deleted in Aurboda stays deleted. Calendar names must differ: settings refuse a repeated name, also that of a calendar chosen from a connected [Nextcloud](./nextcloud.md), and two calendars that already share one do not remove events until only one of them is left: **Remove** one on the settings page, and add it again under another name if you want both. [Through the API](#through-the-api), send the one to keep with its `ref`.

A calendar may expand to at most 50,000 events, and may take at most about 10 seconds to read. Past either limit, or with titles and ids that add up to more than 25 million characters over all occurrences, its sync fails, and nothing is stored or removed. An answer that is cut short stores what it has and removes nothing. Calendars are read in a thread of their own, one at a time for the whole server, so a slow one does not hold up anything else.

An address that answers with several calendars in one file gives the events of them all.

This means calendar events appear on the timeline alongside other tags and can be used in trend analysis and correlations (e.g., "does my HRV drop on days with many meetings?").

## Admin Setup

No server-side configuration is needed on a public server.

The server fetches each ICS URL a user enters, so by default a URL may only lead to **public** addresses: a URL whose host resolves to a private, loopback or link-local address is refused, and so is a redirect to one. A server on a private network, whose users are trusted with that network, can lift this:

| Variable                           | Description                                                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CALENDAR_ALLOW_PRIVATE_ADDRESSES` | `true` lets calendar URLs point at private / loopback addresses, e.g. a Nextcloud or Radicale on the same LAN (`http://nextcloud.lan/…`). It also lets a calendar's user name and password be sent over plain `http://`, to any host. |

Leave it unset on a server that is open to people you would not let onto your network.

While it is unset, the address is checked again when the connection is made, so calendar requests connect directly and bypass an egress proxy set in `HTTP_PROXY` / `HTTPS_PROXY`: a server that can reach the internet only through such a proxy cannot fetch calendars unless it sets the variable.

## User Setup

1. Go to **Settings > Data Sources > Calendars**
2. Add one or more calendars by providing:
   - **Name** -- A display name for the calendar
   - **ICS URL** -- The calendar's ICS feed URL
   - **User name** and **Password** (optional) -- Only for a calendar that asks for a sign-in (HTTP Basic Auth), such as a private Nextcloud calendar

The ICS URL and the password are stored on the server and never shown again, since a private calendar address is enough to read the calendar: the settings page and the API only show the URL's host and say whether a password is saved. To change a calendar's address, **Remove** it and add it again with the new one. A URL pasted as `https://user:pass@host/…` is split into the fields. Changing the URL or the user name without entering the password again removes the saved one. **Sign-in** on a listed calendar changes or removes its user name and password.

### Through the API

`GET /api/user/settings` and the MCP tool `get_user_settings` list each calendar as `name`, `ref`, `host`, `username` (when it has one) and `password_set`. `PATCH /api/user/settings` and `update_user_settings` take `calendars` as the **whole list**: a calendar left out is removed, and `null` removes them all. For each calendar in it:

- **`url`** left out keeps the stored URL of the calendar with the same `ref` and `name`, or the same `name` when no `ref` is sent. When no stored calendar matches, or several with different URLs share the name and no `ref` is sent, the whole update is refused, so a new or renamed calendar needs its URL. A given `url` replaces the stored one.
- **`ref`** is the one the calendar was listed with. It is derived from the URL without revealing it, so it changes only when the URL does, and it is ignored when a `url` is given.
- **`username`** left out, empty or `null` means no sign-in, and drops the stored password.
- **`password`** left out or empty keeps the stored password while the URL and the user name are the same; `null` removes it.

So the list as it was read can be sent back, with a calendar added or removed, without knowing any address.

### Finding Your ICS URL

Most calendar providers offer ICS export URLs:

- **Google Calendar:** Calendar Settings > "Secret address in iCal format"
- **Outlook/Office 365:** Calendar Settings > Shared calendars > Publish a calendar
- **Apple iCloud:** Calendar sharing > Public Calendar link (a `webcal://` link)
- **Nextcloud:** [connect your account](./nextcloud.md) and pick calendars, or copy a link: Calendar > sharing icon > copy link with `.ics` extension, or without sharing it as below

### Nextcloud (private calendar)

The easy way is to [connect Nextcloud](./nextcloud.md) under **Data sources → Nextcloud**: you sign in at your Nextcloud and tick the calendars, with no links or app passwords to copy.

To add a single calendar by its address instead, one that is not shared with a public link is fetched with a user name and an app password:

1. In Nextcloud, go to **Settings > Security > Devices & sessions** and choose **Create new app password**
2. In Aurboda, add the calendar with the export URL `https://<host>/remote.php/dav/calendars/<user>/<calendar>/?export`, your Nextcloud user name and the app password

The same works for Radicale, Baïkal, SOGo and Synology Calendar, with their own ICS URLs.

## Sync

### Manual Sync

- **REST:** `POST /api/sync/calendars`
- **MCP:** `sync_source(provider: "calendar")`

Options:

- `full_resync: true` -- Re-fetch and reprocess all events

### Auto-Sync

Calendar data is refreshed in the background, and before tag-related queries, when a calendar's last sync was more than 30 minutes ago (or its `sync_intervals.calendar`, see [Sync Behavior](./data-sources.md#sync-behavior)). Each calendar is judged on its own:

- One that **failed** is tried again after the same interval, or after an hour when the interval is longer.
- One whose **sign-in was refused** (`401` or `403` with a user name saved) is not tried again until its URL, user name or password changes, since servers slow down or block an address that keeps failing to sign in. A manual sync still tries it. A refused calendar without a sign-in is tried again like any other failure.

### Sync Process

1. Fetch ICS data from each configured URL (http or https, with a `webcal://` or `webcals://` link read as https; following up to 5 redirects, each checked like the URL itself). A calendar's user name and password are sent only over https (or over http when the admin set `CALENDAR_ALLOW_PRIVATE_ADDRESSES=true`), and not to another origin a redirect leads to: an `http://` address that redirects to `https://` on the same host is another origin, so enter the https address
2. Parse events from the ICS feed, expanding recurring events into their occurrences
3. Store events as tags with the calendar source, updating the ones already stored
4. Remove this calendar's stored events that were cancelled or are gone from the feed
5. Each calendar tracks its own sync state independently

A calendar whose server answers `401` or `403` is recorded as a refused sync and raises a `sync_auth_failed`
notification ([sync alerts](./data-sources.md#sync-alerts)).

Results show events processed (each occurrence of a recurring event counts) and removed per calendar:

```json
{
  "results": [
    { "calendar": "Work", "status": "success", "events_processed": 42, "events_removed": 1 },
    { "calendar": "Personal", "status": "success", "events_processed": 15, "events_removed": 0 }
  ]
}
```

## Troubleshooting

| Message                                                     | Meaning                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The calendar address is private …`                         | The URL, or a redirect from it, leads to a private or loopback address. Use a public URL, or ask the admin to set `CALENDAR_ALLOW_PRIVATE_ADDRESSES`.                                                                                                                                  |
| `The calendar URL must use http or https`                   | The URL, or a redirect from it, uses another scheme. `webcal://` links are fine: they are fetched over https.                                                                                                                                                                          |
| `The calendar refused the request (401 …)` or `(403 …)`     | The calendar host wants a sign-in or did not accept it. With a user name and password saved, check them (Nextcloud wants an app password), and use the https address if the server redirects to it. Without, the calendar needs them, or its secret address was reset.                 |
| `The calendar has a sign-in, which is only sent over https` | The URL starts with `http://` and the calendar has a user name. Use the https address, or on a private network ask the admin to set `CALENDAR_ALLOW_PRIVATE_ADDRESSES`. Settings refuse to save such a calendar, naming it: `The calendar … has a sign-in, so its URL must use https`. |
| `Failed to fetch ICS: 404 Not Found` (or other)             | The calendar host answered with that status. Check the URL; a secret address may have been reset.                                                                                                                                                                                      |
| `Failed to fetch ICS (ECONNREFUSED)` (or other)             | The host could not be reached from the Aurboda server.                                                                                                                                                                                                                                 |
| `The URL did not return a calendar …`                       | The host answered with something else, such as a login page. Nothing is removed. Check that the URL is the ICS address, and that a private calendar has its user name and password.                                                                                                    |
| `The calendar expands to more than 50,000 events`           | The calendar, with every occurrence of its recurring events, is too large. Nothing is stored or removed. Use a calendar with fewer or less frequent events.                                                                                                                            |
| `The titles and ids of the expanded calendar are too long`  | The titles and ids of its events, counted once for every occurrence, add up to more than 25 million characters. Nothing is stored or removed. Look for a recurring event with an unusually long title.                                                                                 |
| `The calendar takes too long to expand`                     | Its events take more than about 10 seconds to read. Nothing is stored or removed. Look for events with unusually dense repeat rules.                                                                                                                                                   |
| `The calendar takes too long or too much memory to read`    | The same, met while reading a single event or a part of the calendar.                                                                                                                                                                                                                  |
