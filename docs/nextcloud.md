# Nextcloud

Connect your Nextcloud account, choose which of its calendars Aurboda imports, pick the contacts whose
birthdays and anniversaries go into [People](./features/people.md), and choose a folder whose activity files are
imported. You sign in at your own
Nextcloud, which gives Aurboda an app password of its own: Aurboda never sees your password, and there are no
calendar links to copy. To add one calendar by its address instead, see
[Calendars (ICS)](./calendars.md#nextcloud-private-calendar).

## What is synced

| Nextcloud data                                                               | Stored as                                                                     | Notes                                                                                                         |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The events of the calendars you choose                                       | Tags with start and end (`source: calendar`)                                  | As in [Calendars → Data Synced](./calendars.md#data-synced), recurring, cancelled and removed events included |
| The birthday of the contacts you pick                                        | The person's birthday                                                         | With or without a year                                                                                        |
| Their anniversaries and labelled dates                                       | The person's dates                                                            | An anniversary gets the kind `anniversary`, any other date (`First met`) the kind `other`                     |
| FIT, GPX and TCX files, gzipped or not, in the folder you choose or below it | An activity with its time series, locations and GPS track (`source: aurboda`) | As in [activity files → What is imported](./data-import.md#what-is-imported)                                  |

- Your own calendars and those shared with you can be chosen. Task lists, subscriptions to other calendars and
  calendars in Nextcloud's trash are not listed.
- No contact is imported by itself. Of a contact, only the name and dates are kept: photos, addresses, phone
  numbers and emails are not even asked for.
- A contact date that is not a whole date (a month without a day, or text such as `circa 1800`) is left out.
- Only files whose names end in `.fit`, `.gpx` or `.tcx` (optionally `.gz`) are read; everything else in the
  folder is ignored. ZIP files are not opened. A file larger than 64 MB is skipped with an audit log entry.
- A file already imported, from Nextcloud, from Dropbox or by hand, is recognised by its content and not stored
  twice; so is a session Aurboda already has from another source, such as Strava or Garmin.
- Aurboda only reads. It never changes anything in your calendars or contacts, and never writes, moves or
  deletes a file.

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
removes the ones it does not have.

A calendar that is also added [with a link](./calendars.md) is read twice: both write the same events, which
carry the name of whichever synced last. Remove the link once the calendar is chosen here.

**Sign in again** makes a new connection without losing your choice of calendars, as long as it is the same
user at the same address. Signing in as another user or at another address starts with none chosen, no
contact linked and no folder. The folder is kept with the calendars when it is the same account.

### Contacts

1. Under **Contacts** on the same page, press **Choose contacts**. The list has every address book; it shows
   the contacts with dates until you switch off **Only contacts with dates**.
2. Tick the contacts to bring in. Each says what will happen: **New person**, or **Link to …** when exactly one
   of your people without a contact has the same name (ignoring case and accents). **Change** picks another.
3. Set **Remind me … days before** if you want a reminder on what is added. Dates a person already has keep
   their own, and a date the contact gets later comes without one.
4. Press **Add … to People**. The dates are there right away. A contact that could not be linked is listed with
   the reason; the others are done all the same.

A person has at most one contact, and a contact at most one person. **Unlink** on the person's page ends it: the
person and all their dates stay, and no longer change with the contact.

### Activity files

1. Under **Activity files** on the same page, press **Choose folder** and go down to the folder with your files,
   such as `/Sport/Rides`. The folders below it are read too; **All files** reads everything.
2. Press **Use this folder**, which also starts a sync. The first one imports everything already in the folder.

One folder can be chosen. Choosing another reads that one from the start. **Stop importing** forgets the choice.
Either way the activities already imported stay, and so do those whose file you later delete in Nextcloud.

### Disconnecting

**Disconnect** withdraws the app password at Nextcloud and deletes the connection, the choice of calendars,
the links between people and contacts, and the choice of folder. Events and activities already imported stay, and
so do the people and their dates. When Nextcloud cannot be reached, the page asks you to remove the app password
yourself: it is named Aurboda, under **Settings → Security → Devices & sessions** in Nextcloud.

## How sync works

- **Polling.** The background scheduler syncs Nextcloud like the other
  [pull-based sources](./data-sources.md#sync-behavior), at the `nextcloud` key of `sync_intervals` (30 minutes
  by default). **Sync now** starts a pass straight away.
- **Only what changed.** A pass lists the calendars once and reads those whose change tag (`ctag`) is new. Every
  chosen calendar is read at least once a day all the same, since recurring events are stored up to a year ahead
  and that year moves with the date. A calendar whose last read failed or was cut short is read again at the next pass.
- **Names.** Events are told apart by the name of their calendar, so no two calendars share one. A chosen
  calendar is called what it is called in Nextcloud, with `(Nextcloud)` added when another calendar in Aurboda
  has that name, and keeps that name when you rename it in Nextcloud. The settings refuse an ICS calendar with
  the name of a chosen Nextcloud calendar.
- **One failing calendar** does not stop the others. Its error shows beside it, and the sync status names it.
- **Contacts** are read after the calendars. An address book that people are linked to contacts in is read when
  its change tag is new; the others are not read. They have a sync state of their own (`contacts`, beside
  `calendars`), and one failing address book does not stop the others.
- **Activity files** are read last, with a sync state of their own (`files`): a failure there does not stop the
  calendars or contacts, nor the other way round. [How the folder is read](#how-the-folder-is-read) has the rules.
- **An event deleted in Nextcloud** is removed from Aurboda at the next read, however old it is: Nextcloud sends the
  whole calendar, not the recent window a [published calendar](./calendars.md#data-synced) may have. A calendar that
  comes back without any event removes nothing, so the last event of a calendar you emptied stays.
- **Reset** (`DELETE /api/sync/nextcloud/state`, MCP `reset_sync_state` with `provider: "nextcloud"`) forgets
  the sync state and the change tags; the next pass reads every chosen calendar and every address book with
  linked contacts, and lists the whole folder of activity files again; the importer skips the files it has.
- **A refused sign-in.** When Nextcloud answers `401`, for example after you removed the app password there, the
  [`sync_auth_failed` alert](./data-sources.md#sync-alerts) is raised and the automatic sync
  stops until you use **Sign in again** (or a **Sync now** succeeds): Nextcloud slows down every request from
  an address that keeps failing to sign in. Nextcloud never raises a quiet-source alert.

### What you change in Aurboda wins

Changes go one way, from Nextcloud to Aurboda, date by date. For each date of a linked contact Aurboda records
what the contact holds (`contact_value`) and what the person held when the two last agreed (`synced_value`):

- While the person's date is still the one last agreed on, it follows the contact: it changes with it, and is
  cleared or deleted when the contact has it no more.
- A date you changed, cleared or deleted in Aurboda is left alone, whatever the contact says later. The person's
  page lists it with what the contact says. Set it to the contact's value and it follows the contact again.
- When a contact is linked, a birthday the person already has is kept. A date the person already has on the same
  day is taken as the contact's, not added twice; if only one of the two has the year, yours stays as it is.
- The sync writes the day, month and year, and a label you have not changed follows a rename in the contact. A
  kind, a reminder, a label you gave the date and the person's name are yours.

A contact that is no longer in its address book is marked on the person's page (`missing`), and nothing else
changes; the sync goes on when it is back. A contact date without a label is called `Date`. Two dates with the
same label are told apart by their order in time. A date whose label is renamed in the contact, or that changes
place among the dates under its label, is still the same date here and keeps its reminder; one that gets a new
label and a new day at once is taken as one date gone and another added.

### How the folder is read

- **Only what changed.** Nextcloud gives each file and folder a tag (`ETag`), and a folder's changes when
  anything below it does. A file with the tag of the last time is not downloaded, and a subfolder with the tag of
  the last time is not opened. Every subfolder is opened at least once a day all the same, for storage mounted into
  Nextcloud that changes without a new tag.
- **One import run per pass.** A pass that finds new or changed files sends them through one run of the
  [activity files import](./data-import.md#activity-files), which shows in the import history with an outcome per
  file. A file is tried once, whatever the outcome, and again only when it changes.
- **A file that cannot be downloaded** (deleted meanwhile, no permission, or longer than Nextcloud listed) is
  recorded there as failed. One that is locked, because something is writing it, is left for the next pass.
- **When Nextcloud fails on one file or subfolder** (a `5xx`, a network error, a download that takes more than 5
  minutes, a subfolder you may not read), that one is left for the next pass and the rest is read; the sync state
  names what was left. After three in a row without an answer, the folder they are in is listed once more: when
  that is answered the pass goes on, so a few files that always fail do not keep the ones after them from being
  read, and when it is not, Nextcloud is taken to be down and the pass ends. A pass goes on this way at most ten
  times; after the tenth such row of three the rest waits for the next one. A `429` or a refused sign-in ends the
  pass too, and the next one goes on from there.
- **Bounds.** A pass lists at most 2,000 folders and the next goes on with the others. Folders more than 32 levels
  below the chosen one are not read, which the audit log says once per pass.
- **Changing the folder** while a pass is running stops it before the next subfolder.

The app password is stored on the server and never shown by the API.

### REST and MCP

| What                                  | REST                                                                                   | MCP                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Read the connection                   | `GET /api/nextcloud`                                                                   | `get_source_connection` with `provider: "nextcloud"` |
| Start signing in                      | `POST /api/nextcloud/login` `{ "server_url": "https://cloud.example.org" }`            | `start_nextcloud_login`                              |
| Ask whether the sign-in is finished   | `POST /api/nextcloud/login/poll`                                                       | `poll_nextcloud_login`                               |
| Disconnect, or drop a waiting sign-in | `DELETE /api/nextcloud`                                                                | `disconnect_nextcloud`                               |
| List the calendars                    | `GET /api/nextcloud/calendars`                                                         | `list_nextcloud` with `kind: "calendars"`            |
| Choose the calendars                  | `PUT /api/nextcloud/calendars` `{ "hrefs": ["/remote.php/dav/calendars/anna/work/"] }` | `set_nextcloud_calendars`                            |
| List the contacts                     | `GET /api/nextcloud/contacts`                                                          | `list_nextcloud` with `kind: "contacts"`             |
| Link contacts to people               | `POST /api/nextcloud/contacts/links`                                                   | `link_nextcloud_contacts`                            |
| Unlink a person                       | `DELETE /api/nextcloud/contacts/links/{person_id}`                                     | `unlink_nextcloud_contact`                           |
| Read the folder of activity files     | `GET /api/nextcloud/files/folder`                                                      | `get_nextcloud_files_folder`                         |
| Choose it, or none (`null`)           | `PUT /api/nextcloud/files/folder` `{ "folder_path": "/Sport/Rides" }`                  | `set_import_folder` with `provider: "nextcloud"`     |
| List the folders in a folder          | `GET /api/nextcloud/files/folders?path=/Sport`                                         | `list_nextcloud` with `kind: "folders"`              |
| Sync now                              | `POST /api/sync/nextcloud`                                                             | `sync_source` with `provider: "nextcloud"`           |
| Sync status                           | `GET /api/sync/nextcloud/status`                                                       | `get_sync_status` with `provider: "nextcloud"`       |

Choosing calendars replaces the whole selection and does not start a sync by itself; neither does choosing a
folder. A `folder_path` starts with `/`, which alone is all files, and must be a folder in Nextcloud.

Linking takes up to 200 contacts, by the `addressbook_href` and `uid` of the list, each with the `person_id` to
link it to or without one for a new person, and an optional `notify_days_before` for them all:

```json
{
  "contacts": [{ "addressbook_href": "/remote.php/dav/addressbooks/users/anna/contacts/", "uid": "5d0c…" }],
  "notify_days_before": 3
}
```

The answer is `200` with `data` (the linked contacts, `created` telling a new person) and `failed` (the others,
each with an `error`). `GET /api/people/{id}` (MCP `get_person`) carries the link as `contact_link`.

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
| `… Nextcloud address books failed: …`                                                     | An address book could not be read; it is tried again at the next pass. The other address books are up to date.                                                                                                                                                     |
| `The contact is already linked to …` or `… is already linked to the contact …`            | A contact goes to one person, and a person has one contact. **Unlink** the person named on their page first.                                                                                                                                                       |
| `The contact is not in the address book`                                                  | It was deleted or moved to another address book in Nextcloud since the list was loaded. Reload the page.                                                                                                                                                           |
| A person's page says the contact was `not found at the last sync`                         | The contact, or its address book, is gone from Nextcloud. The dates stay as they are; **Unlink** if it is gone for good.                                                                                                                                           |
| `Folder … not found in Nextcloud`                                                         | The chosen folder was moved, renamed or deleted, or is no longer shared with you. Choose it again under **Activity files**.                                                                                                                                        |
| `No folder … in your Nextcloud files`                                                     | The path given is not there, or is a file.                                                                                                                                                                                                                         |
| A file is missing among the activities                                                    | Look for it in the [activity files import history](./data-import.md#activity-files), with the reason it failed. It is tried again when it changes; **Reset** tries every file again.                                                                               |
| Messages about the calendar itself (`Failed to fetch ICS …`, `The calendar expands to …`) | See [Calendars → Troubleshooting](./calendars.md#troubleshooting).                                                                                                                                                                                                 |
