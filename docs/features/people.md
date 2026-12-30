# People

A person is your own private profile of someone in your life: a partner, a child, a parent, a
friend. It holds their name, how they relate to you, their birthday, their pronouns, the other dates
that matter about them (an anniversary, the day someone passed away), your [notes](comments.md)
about them, and which activities you did with them. Most people in it have no account anywhere;
for those who do, a profile can also carry their fediverse handle.

## Privacy

A profile never leaves your account. Nothing about it is federated or public: there is no route
to it but the authenticated owner's own API, it is not in shared dashboards, and the people an
activity was with are dropped from every share of that activity (the feed post, its structured
payload and AS2 object, a shared dashboard's day overview, article exports). The account export
(`pg_dump`) carries the tables like every other.

One exception is a mention you switch on when sharing an activity: a person with a fediverse
handle who was with you can be mentioned, which publishes their account and handle ("with
@anna@example.social") and nothing else about them or anyone else. It is off every time, and an
auto-share rule never mentions anyone. See
[Mentioning people](sharing.md#mentioning-people-in-an-activity-share). The other is an article
you write with a correlation block of the time with one person: it shows readers that person's
name and the time you spent with them (with a warning, never a refusal; see
[Sharing warnings](feed.md#sharing-warnings)). A chart broken down by **With** on a shared board
shows the people's names unless that field is masked; masking it is the default when the chart is
saved to a board, and unticking it shows a warning (see [In charts](#in-charts)).

## On the web

**People** (`/people`, under **Log** in the menu and the app's More → Log) lists everyone by name with
their relationship, their next date and, with a handle, their avatar. **Upcoming dates** on top
are the next 60 days ("Anna's birthday", "Tuesday 3 December · in 12 days · turns 40"), each
opening the person. A filter box shows once there are more than ten people, **Show archived**
adds the archived ones, **Add person** opens the form, and **Recently deleted** at the bottom
restores a deleted person within its 30 days.

A person's page (`/people/<id>`) shows their details with **Edit** (name, relationship with the
suggestions, birthday as day and month with an optional year and "remind me N days before",
pronouns, fediverse handle, archived), their **Dates** (add, edit, delete), **Notes** (the
[comment](comments.md) thread on the person), the **Activities together** with how many there
are, type chips to narrow the list when there is more than one type, **Show more** to load the
next 50, and a link to the time with them in Analyze, and with a handle the account's name and a **Follow** button when
you do not follow it, and their **Recent posts** from your feed. The handle can be typed (a
handle that does not resolve shows the server's message) or picked from the accounts you
follow that no person has yet. **Delete** goes back to the list with "Deleted … Undo" for ten
seconds.

**Merge…**, between Edit and Delete, merges two profiles of the same person: pick the other one
(filter by name, archived people included), choose which profile to keep (each shows its
relationship, birthday, handle and activities together), and read what will happen: what moves,
which of the kept profile's empty fields are filled from the other, and which of the other's
details are dropped because the kept one has its own. **Merge** goes to the kept person with
"Merged … into … Undo" for ten seconds. **Recently deleted** shows a merged-away person as
"Merged into Anna" with **Undo merge**, and the merged-away person's old page leads to the kept one.

The activity forms (Add Data, and Edit on an activity's page; the Timeline's "Add activity"
opens Add Data) have a **With** picker: type a name, pick from your people, and remove a chip
to unlink. Matching ignores case and accents, so `the` finds Thérèse and `oberg` finds Öberg;
the journal's `@` menu and tag suggestions match the same way. Below your people it offers the followed accounts that have no profile yet
("@anna@example.social: add as a person"), which adds the person with that handle and picks
them, and a name nobody has yet can be added as a person from there too. An activity's page lists **With** Anna, Bo, each linking to the person.

Sharing an activity can mention the people with a handle, off every time: see
[Mentioning people](sharing.md#mentioning-people-in-an-activity-share). Their dates are
markers on the [Timeline](timeline.md).

The app's native Add tab has a With checklist of your people (see
[Android app](../android-app.md)); it cannot add a person, so add people on the web first, and edit
an activity's people on the web.

## In Analyze

Time with people is a correlation selector (with anyone, or with one person), and **With** is a
breakdown and filter of an activity's sessions, both private to you: see
[Time with people](correlations.md#time-with-people). In Explore it is the **time with
people** kind (with anyone, or a person by name), offered in both modes. The article editor
offers it too: a block of the time with one person names them to readers, and the editor warns
so under the block ([Sharing warnings](feed.md#sharing-warnings)).

In Explore's **Event onset** mode, **time with people** is a trigger as well: with anyone or a
person, and optionally "at least N minutes" that day, so "what happens on days I meet Anna" can be
asked there. The result reads "Trigger: Time with Anna" (or "Time with anyone"); see
[People triggers](../correlations.md#people-triggers).

## In charts

A bar or trend chart of an activity type can be broken down by **With** in the Chart Explorer
(offered once you have a person, or when the chart already uses it): one series per person by their
current name, an activity with several people counted in each of their series (so the series can add
up to more than the total), and `(none)` for an activity with no one. It combines with the data
fields (`Anna / happy`) and, with a measure, with a per-exercise or per-muscle-group breakdown. An
activity's people are those of every row linked to it through a merge or an override, however many
steps away, and each person counts once per activity; deleted people are left out and archived ones
kept, and two people with the same name get
separate series (`Anna`, `Anna (2)`, numbered by who was added first among all your people with that
name, so a person keeps the same label in every chart and period, even one the other Anna is not
in). Clicking a bar opens its activities filtered by the other fields only.

Saving such a chart to a board ticks **With** under "Mask on public boards", so a shared board shows
A, B, C… instead of names; unticking it warns "Names of the people will be visible to anyone who can
open a shared board with this chart." In the API and MCP the field is the reserved name `@people` in
`breakdown_fields` (and in `masked_breakdown_fields`); a data field named `people` stays a field.

## A person

| Field                         | What it is                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `name`                        | 1 to 120 characters, trimmed                                                                                           |
| `relationship`                | Free text up to 60 characters; the list answer suggests `partner`, `child`, `parent`, `sibling`, `friend`, `colleague` |
| `birth_date`                  | `YYYY-MM-DD`, or `--MM-DD` when the year is not known; a real date (29 February is allowed without a year)             |
| `birthday_notify_days_before` | 0 to 60: raise an `important_date` notification that many days before the birthday; null for none                      |
| `pronouns`                    | Up to 40 characters                                                                                                    |
| `archived`                    | Left out of the list (unless asked for) and of the important dates                                                     |
| `actor`                       | The fediverse account, when the person has a handle (see below)                                                        |

An empty `relationship` or `pronouns` is stored as none; `null` clears any of the optional fields.

## The fediverse handle

A body may carry `handle` (`@name@server` or `name@server`). It is resolved the way a
[follow](feed.md) resolves one (WebFinger and the actor document, through Fedify), and only the
actor's URI is stored: the handle is never what identifies the person, and `handle: null` clears
it. A handle that does not resolve is a `400` with the message a follow gives. At most one live
profile has a given account: a second one is a `409` naming the person who has it.

`actor` in an answer is `{ uri, handle, name, icon, following }`, read when the answer is built:
from your follow of that account when there is one (`following` is whether the follow was
accepted), else from the newest post by it in your timeline, else from a small cache written when
the handle was set and refreshed when a person's page is read and the other sources are newer. A
list never makes a network call.

With a handle, `GET /people/{id}/posts` lists the person's recent posts from your own timeline,
newest first (only what you already received from their account; nothing is fetched): `limit`
defaults to 20, at most 50, and each post has the timeline's own shape. Without a handle it is a
`404`.

## Deleting

Deleting a person is recoverable, by the rule that anything taking more than a few seconds to make
again can be brought back: `DELETE /people/{id}` sets `deleted_at`, and the person is gone from
everywhere (lists, important dates, the people of every activity, notifications) while their
dates, activity links and notes stay stored. `POST /people/{id}/restore` brings it all back; it is
refused with a `409` while another live profile has the same account. `GET /people?deleted=true`
lists what can still be restored, with `deleted_at` and `purge_at`. The daily prune pass removes a
person deleted more than 30 days ago for good, with their dates, links and notes;
`DELETE /people/{id}?purge=true` does that at once.

A single date is cheap to type again and is deleted outright.

## Merging

Two profiles of the same person are merged with `POST /people/{id}/merge` (`{id}` is the person
kept, the body's `source_id` the one merged away) or `merge_people`. Everything of the source that
points at a person moves to the kept one: its activity links (deleted activities' too), the
rule records of [Added by a rule](#added-by-a-rule), its place in every deduction rule's people,
its dates, the notes about it, and its [journal entry](#journal-entries) links and dismissed
suggestions. Where the kept person already has the same thing (the same activity, the same rule
record, a date of the same kind, day and label, a link from the same entry), the kept person's
stays and the source's copy stays with the source, out of sight while it is deleted and removed
with it.

The kept person's name and values win: only its empty fields are filled from the source, its
relationship, pronouns, birthday (or only the year, when both have the same day), the birthday
reminder (when the birthdays agree) and its fediverse handle. The source is then deleted, with
`merged_into` naming the kept person in `GET /people?deleted=true`, and the answer counts what
moved and lists the filled fields.

Restoring the merged-away person within the 30 days undoes the merge: what moved and is still on
the kept person moves back, and each filled field is cleared while it still holds what the merge
put there (a field changed since stays; a birthday reminder the merge filled goes with the birthday
it filled, even when changed since, so no reminder is left without a birthday). A chain is undone
newest first: when Bo was merged into Anna and Anna then into Cy, restoring Bo is refused with a
`409` until Anna is restored. Once the kept person is purged, the merged-away one restores without
anything to take back; once the merged-away one is purged, what moved stays on the kept person.

While a merge stands, reads follow it: the merged-away person's id, kept as plain data where the
merge cannot move it, reads as the kept person's. A people selector or trigger of a correlation
(an article's correlation block included, whose figure is named after the kept person), `person_id`
on `GET /activities` and `query_activities`, and `related_id` on the journal search and the journal
chart source all answer for the kept person, following a chain of merges to the person it ended
in. Writes do not: an activity's `people` or a rule's `output_people` still refuse the merged-away
id as any deleted person's. Undoing the merge makes the id read as itself again, and once the
merged-away person is purged, or the kept one deleted, the id is unknown, as any other.

## Linked to a contact

With a [connected Nextcloud](../nextcloud.md#contacts), a person can be linked to a contact in it, from **Add from
Nextcloud contacts** on the People page: as a new person, or one you have. The contact's birthday and dates are
added to the person, and later changes in Nextcloud follow; a date you change, clear or delete here is yours from
then on ([how that works](../nextcloud.md#what-you-change-in-aurboda-wins)). Nothing is written to Nextcloud.

The person's page shows the contact, the dates that no longer follow it, and **Unlink**, which keeps the person
and every date. `GET /people/{id}` carries it as `contact_link`: `source`, `addressbook_name`, `name`,
`linked_at`, `last_synced_at`, `missing` (the contact was not found at the last sync) and `kept`
(`{ label, contact_date, own_date }` for each date where yours stands against the contact's).

A deleted person keeps the link: the sync skips them, and a restore resumes it, unless the contact was linked to
someone else meanwhile. A purge removes the link. A merge leaves it on the person merged away, so the dates that
moved to the kept person no longer follow the contact; link the contact to the kept person to go on, or undo the
merge.

## Dates and notifications

A date has a `label`, a `kind` (`birthday`, `anniversary`, `remembrance`, `other`; default
`other`), a `month` and `day`, an optional `year`, and an optional `notify_days_before` (0 to 60).
A person's birthday is listed from their `birth_date`, with no date row of its own.

`GET /people/dates?from&to` lists every occurrence between `from` and `to` (`YYYY-MM-DD`, at most
400 days apart; default today to 60 days on, in your time zone) of the dates and birthdays of the
live, non-archived people, by date. Each has `person: { id, name }`, `date_id` (null for a
birthday), `label` ("Anna's birthday" for a birthday), `kind`, `date`, and `years` (the age, or
years since) when the year is known and the count is positive. 29 February falls on 28 February in
other years.

A date with `notify_days_before` (and a birthday with `birthday_notify_days_before`) raises an
[`important_date` notification](notifications.md) on the local day that many days before each
occurrence, from 08:00 in your time zone until the end of that day, from the five-minute reminder
tick (its own step next to the [reminders](reminders.md), so one failing leaves the other). The
title says what and when, "Anna's birthday is in 3 days (turns 40)", "Anna: Wedding anniversary
is tomorrow (12 years)", and the notification opens `/people/{id}`. Each occurrence is raised once:
the dedupe key is `important_date:<date id or birthday:<person id>>:<occurrence>`.

## Who an activity was with

`people` (person IDs, at most 20, unique) on `POST /activities` and `PATCH /activities/{id}` (MCP
`add_activity`, `update_activity`) says who an activity was with. On an update it replaces the set,
`[]` clears it, and leaving it out leaves it. An unknown, deleted or malformed ID is a `400` naming
it. Every REST route that refuses a person this way (activities, `person_id`, deduction rules, the
people mentioned in a share, the correlations) also answers `error_code: "unknown_people"` and the IDs
in `unknown_ids`, for a client to key on rather than the text. A change of only `people` on a synced
activity links them to it without creating an override.
The set replaces the people of every row shown as that one activity (a synced row and its override,
the members of a merge), whichever of their IDs the update names; a `merged:` ID is accepted.

Activity reads (`GET /activities`, `GET /activities/{id}`, `GET /activities/{id}/full`,
`query_activities`, `get_activity_detail`) carry `people: [{ id, name }]` of the live people,
resolved when read (a renamed person shows their new name), and leave it out when there is none. A
merged view is with everyone its sources were with. Merging activities gives the merged one the
union of the links; a soft-deleted activity keeps its links and gets them back when restored.
`GET /people/{id}` lists the 20 latest live activities the person was with, with `activity_count`
and `activity_types` (`{ activity_type, type_name, count }`, most frequent first; a type's `count`
includes its subtypes, matching what `types=<type>` lists, so the counts can sum to more than
`activity_count`).
`GET /people/{id}/activities` (MCP `list_person_activities`) lists all of them, newest first, a page
at a time: `limit` (default 50, at most 200), `before` (the previous page's `next_cursor`; a
malformed one is a `400`), `types` (comma separated, with subtypes), `start` and `end`. The answer
carries `data`, `next_cursor` (absent on the last page) and `total` (what matches the filter over
all pages). These lists are the merged view: a synced row and its override, or the members of a
cross-source merge, count once, under the id the activity's page takes, whichever of their rows
carries the link. The rows of an activity are every live row linked to it through a merge or an
override, however many steps away, the same group that editing an activity's people and a rule's
`output_people` use. `GET /activities` and
`query_activities` take `person_id` to keep the activities with that person, read through the same
group (a link on any of an activity's rows counts, so the list agrees with the person page), combinable with the
period, `types` and `data_filter`; an unknown or deleted person is a `400` naming it, and one
merged into another keeps the kept person's activities (see [Merging](#merging)).

### Added by a rule

A [deduction rule](deduction-rules.md#adding-people-output_people) can add people too: its
`output_people` are added to the With field of each activity it creates, enriches or retypes. A rule
never removes people, so taking a person off the rule leaves the activities it already touched as they
are. It adds each person to an activity once, so a person taken off by hand stays off, and it adds
nobody to an activity whose people were set by hand.

## Journal entries

A journal entry (or any thread root) can be related to a person without being a note about them:
`related` on `POST /notes` and `PATCH /notes/:id` (see [Journal → Related](journal.md#related)).
`GET /people/{id}` (MCP `get_person`) carries `journal_entries`: the related live entries newest
first, at most 50, each with `id`, `title`, `entity_type`, `date` or `start_time`, and an
`excerpt` of its first line. `GET /notes/search?related_type=person&related_id=…` lists them all.
A link to a deleted person is hidden until the person is restored, and removed when the person is
purged.

## Notes about a person

A comment can be about a person: `entity_type: person` with the person's ID (see
[Comments](comments.md)). It has no time, so it is not on the Timeline or in search; it is read
through the person (`GET /notes?entity_type=person&entity_id=…`). A note about an unknown or
deleted person is refused as not found, and reading the notes of one answers an empty list, as for
any unknown entity; the notes stay stored, and restoring the person brings them back. The reads
that check a comment's parent (the Timeline's range read, journal search, the related-entries lists)
treat a deleted person as they treat a deleted activity: the notes about them are left out until
the person is restored.

## API

| Route                                          | MCP tool                        | What it does                                                                                                           |
| ---------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /people`                                  | `list_people`                   | The people by name; `archived=true` includes archived, `deleted=true` lists deleted with `merged_into`                 |
| `POST /people`                                 | `add_person`                    | Add a person                                                                                                           |
| `GET /people/{id}`                             | `get_person`                    | The person with `dates`, `recent_activities`, `activity_count`, `activity_types`, `journal_entries` and `contact_link` |
| `GET /people/{id}/activities`                  | `list_person_activities`        | Every activity with the person, paged by cursor, with `total`                                                          |
| `PATCH /people/{id}`                           | `update_person`                 | Change the given fields                                                                                                |
| `DELETE /people/{id}`                          | `delete_person`                 | Delete, restorable for 30 days; `purge` removes it for good                                                            |
| `POST /people/{id}/restore`                    | `restore_person`                | Restore a deleted person; for a merged-away one, undo the merge                                                        |
| `POST /people/{id}/merge`                      | `merge_people`                  | Merge `source_id` into this person, which is kept; see [Merging](#merging)                                             |
| `GET /people/{id}/posts`                       | `list_posts` (`feed: "person"`) | The person's posts from your timeline                                                                                  |
| `GET /people/{id}/dates`                       | `get_person` (`dates`)          | The person's dates                                                                                                     |
| `POST /people/{id}/dates`                      | `add_person_date`               | Add a date                                                                                                             |
| `PATCH /people/{id}/dates/{date_id}`           | `update_person_date`            | Change a date; `year` and `notify_days_before` take null to clear                                                      |
| `DELETE /people/{id}/dates/{date_id}`          | `delete_person_date`            | Delete a date for good                                                                                                 |
| `POST /nextcloud/contacts/links`               | `link_nextcloud_contacts`       | Link [contacts](#linked-to-a-contact) to people                                                                        |
| `DELETE /nextcloud/contacts/links/{person_id}` | `unlink_nextcloud_contact`      | Unlink a person from their contact                                                                                     |
| `GET /people/dates`                            | `list_important_dates`          | Occurrences of every date and birthday in a window                                                                     |

Unknown or deleted people and dates are `404`s.
