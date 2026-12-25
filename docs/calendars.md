# Calendars (ICS)

Aurboda can sync events from any calendar that provides an ICS URL. Events are stored as tags, enabling correlation analysis between scheduled activities and health metrics.

## Data Synced

Calendar events are stored as **tags** with:

- Tag text: event summary (title)
- Start time and end time from the event
- Source: `calendar`

A **recurring event** becomes one event per occurrence, from the first one up to a year ahead (at most the latest 5,000 per event). An event whose rule cannot be expanded is skipped. Excluded dates are left out, and an occurrence that was moved, renamed or cancelled on its own is stored that way.

Events that are **cancelled or removed** from the calendar are removed from Aurboda at the next sync, and come back if the calendar has them again. The removal is a soft delete. A published calendar that only covers a recent window keeps its older events in Aurboda: an event the calendar no longer mentions is only removed when it ends within or after the period the calendar still covers, which begins where the earliest of its non-recurring events ends. A calendar with recurring events only removes just what it names: a cancelled or changed occurrence, never an event it no longer mentions. An event you deleted in Aurboda stays deleted. Give each calendar its own name: calendars that share a name do not remove events.

A calendar may expand to at most 50,000 events, and may take at most about 5 seconds to expand. Past either limit its sync fails, and nothing is stored or removed.

This means calendar events appear on the timeline alongside other tags and can be used in trend analysis and correlations (e.g., "does my HRV drop on days with many meetings?").

## Admin Setup

No server-side configuration is needed on a public server.

The server fetches each ICS URL a user enters, so by default a URL may only lead to **public** addresses: a URL whose host resolves to a private, loopback or link-local address is refused, and so is a redirect to one. A server on a private network, whose users are trusted with that network, can lift this:

| Variable                           | Description                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `CALENDAR_ALLOW_PRIVATE_ADDRESSES` | `true` lets calendar URLs point at private / loopback addresses, e.g. a Nextcloud or Radicale on the same LAN (`http://nextcloud.lan/…`). |

Leave it unset on a server that is open to people you would not let onto your network.

## User Setup

1. Go to **Settings > Data Sources > Calendars**
2. Add one or more calendars by providing:
   - **Name** -- A display name for the calendar
   - **ICS URL** -- The calendar's ICS feed URL

### Finding Your ICS URL

Most calendar providers offer ICS export URLs:

- **Google Calendar:** Calendar Settings > "Secret address in iCal format"
- **Outlook/Office 365:** Calendar Settings > Shared calendars > Publish a calendar
- **Apple iCloud:** Calendar sharing > Public Calendar link (a `webcal://` link)
- **Nextcloud:** Calendar > sharing icon > copy link with `.ics` extension

## Sync

### Manual Sync

- **REST:** `POST /api/sync/calendars`
- **MCP:** `sync_calendars()`

Options:

- `full_resync: true` -- Re-fetch and reprocess all events

### Auto-Sync

Calendar data is automatically refreshed before tag-related queries if the last sync was more than 30 minutes ago.

### Sync Process

1. Fetch ICS data from each configured URL (http or https, with a `webcal://` or `webcals://` link read as https; following up to 5 redirects, each checked like the URL itself)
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

| Message                                           | Meaning                                                                                                                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The calendar address is private …`               | The URL, or a redirect from it, leads to a private or loopback address. Use a public URL, or ask the admin to set `CALENDAR_ALLOW_PRIVATE_ADDRESSES`.       |
| `The calendar URL must use http or https`         | The URL, or a redirect from it, uses another scheme. `webcal://` links are fine: they are fetched over https.                                               |
| `Failed to fetch ICS: 404 Not Found` (or other)   | The calendar host answered with that status. Check the URL; a secret address may have been reset.                                                           |
| `Failed to fetch ICS (ECONNREFUSED)` (or other)   | The host could not be reached from the Aurboda server.                                                                                                      |
| `The URL did not return a calendar …`             | The host answered with something else, such as a login page. Nothing is removed. Check that the URL is the ICS address and needs no sign-in.                |
| `The calendar expands to more than 50,000 events` | The calendar, with every occurrence of its recurring events, is too large. Nothing is stored or removed. Use a calendar with fewer or less frequent events. |
| `The calendar takes too long to expand`           | Its recurring events take more than about 5 seconds to work out. Nothing is stored or removed. Look for events with unusually dense repeat rules.           |
