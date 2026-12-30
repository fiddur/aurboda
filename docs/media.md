# Media plays (MPRIS)

A small logger on a Linux desktop watches every [MPRIS](https://specifications.freedesktop.org/mpris-spec/latest/)
media player (Firefox, mpv, Spotify, Jellyfin, a Navidrome web player…) and pushes each finished play to Aurboda.
Plays are stored as they were observed — Aurboda's [deduction rules](features/deduction-rules.md) decide what they
mean, for example copying the title of a yoga video onto the Garmin yoga activity it overlaps.

Unlike Last.fm, this carries video (Firefox reports a video with a title and no artist, which Last.fm rejects) and
reports how much was actually played, so a rule can tell a completed session from a skim.

```
MPRIS players  →  mpris-media-logger (spool)  →  media-to-aurboda (timer)  →  POST /api/sync/media
```

## Data synced

Each play is stored as a raw record (`source: "mpris"`, `record_type: "media_play"`, `external_id` = play `id`,
`recorded_at` = `started_at`). No activities are created; plays are queried by time range.

| Field               | Description                                                                     |
| ------------------- | ------------------------------------------------------------------------------- |
| `id`                | Stable client id (1–64 chars); re-posting the same id updates the play          |
| `device`            | Device the play happened on                                                     |
| `player`            | MPRIS player, e.g. `firefox`, `mpv`                                             |
| `url`               | `xesam:url`, empty when the player reports none                                 |
| `title`             | `xesam:title`                                                                   |
| `artist`, `album`   | Empty strings when the player reports nothing — the client never invents values |
| `started_at`        | ISO 8601 start                                                                  |
| `ended_at`          | ISO 8601 end                                                                    |
| `played_secs`       | Content seconds actually played (paused time and seeks excluded)                |
| `track_secs`        | Track length in seconds, **`null` when unknown** (mpv omits it for some files)  |
| `max_position_secs` | Furthest position reached — the fallback signal when `track_secs` is null       |
| `seek_count`        | Number of seeks                                                                 |

The request's `device_name` is stored alongside as `device_name`.

## Pushing plays

`POST /api/sync/media` with a bearer token:

```json
{
  "device_name": "spanda",
  "plays": [
    {
      "id": "3c0f64c474b1ba4fb908e04462da58f0",
      "device": "spanda",
      "player": "firefox",
      "url": "https://truenakedyoga.com/...",
      "title": "Yin Yoga for Healthy Hips with Meagan — True Naked Yoga",
      "artist": "",
      "album": "",
      "started_at": "2026-09-24T15:33:54Z",
      "ended_at": "2026-09-24T16:03:20Z",
      "played_secs": 1782.0,
      "track_secs": 1800.0,
      "max_position_secs": 1800.0,
      "seek_count": 0
    }
  ]
}
```

Up to 1000 plays per request. The response reports `plays_received` and `plays_stored` (after collapsing duplicate
ids within the batch). Because `id` is the dedup key, a failed batch can simply be retried.

After storing, deduction rules are evaluated over the plays' time span, so a rule whose activity already exists
picks the play up immediately.

## Deduplication against Last.fm

Music played through a browser can arrive twice: from this pusher and from the [Last.fm](lastfm.md) pull. When
media plays are read, a Last.fm scrobble is dropped if an MPRIS play has the same title and artist (trimmed,
case-insensitive; only when the MPRIS artist is non-empty) and started within five minutes of it. The MPRIS record
wins — it carries the URL, true played seconds, player and seeks. This is computed at read time, so the order the
two arrive in does not matter and nothing stored changes.

## Derived fields

Computed at read time, never sent or stored:

- `kind` — see [Kinds](#kinds).
- `played_ratio` — `played_secs / track_secs`, `null` when either is unknown.

## Kinds

Every play has a `kind`: `music`, `spoken` (podcasts, audiobooks, talks), `video`, or `null` (unsorted). It is
decided at read time, so changing a setting changes every play of the artist, past ones included:

1. the kind the user set for the play's artist, when the artist is not blank and has one;
2. else `music` for a Last.fm play, and for an MPRIS play with both an artist and an album;
3. else `null`. Other MPRIS plays are not guessed from their fields (Firefox reports YouTube channels as
   artists); classify them with a rule's `url_host`.

A kind is set once per artist and applies to plays from both sources. Artists are matched on the trimmed name,
case- and accent-insensitively, so `Bjork` and `Björk` share one setting; the name is shown as last given.

- REST: `GET /api/media/artist-kinds` — `{ data: [{ artist, kind, updated_at }] }`, every setting, ordered by
  artist.
- REST: `PUT /api/media/artist-kinds` with `{ "artist": "Radiolab", "kind": "spoken" }` — sets the kind;
  `"kind": null` removes it, back to the default. Answers `{ data: { artist, kind } }`. The artist is in the body,
  not the path, because names hold `/` and other reserved characters.
- MCP: `list_media_artist_kinds` and `set_media_artist_kind` (`artist`, `kind`).

## Summary

`GET /api/media/summary?start=<iso>&end=<iso>` (MCP `get_media_summary`, with `tz` for the times in the answer)
summarizes the plays that **start** in the window (an MPRIS play that only overlaps `start` belongs to the window
before it). Parameters:

| Parameter      | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `start`, `end` | The window, start inclusive, end exclusive; `end` must be after `start`                                    |
| `kinds`        | Comma-separated `music`, `spoken`, `video`, `unsorted` (no kind): the plays counted; all when absent       |
| `artist`       | Only this artist's plays (matched like the artist kinds); a name that is blank once folded matches nothing |
| `bucket`       | `day`, `week`, `month` or `year`; when absent, see below                                                   |
| `limit`        | Length of each top list, 1–1000, default 10                                                                |

The answer:

- `total_plays`, and `previous_total_plays` for the window of equal length just before `start`;
- `kind_counts` (`music`, `spoken`, `video`, `unsorted`): the plays in the window per kind, narrowed by `artist`
  but not by `kinds`;
- `days_with_plays` (local dates in the user's time zone), distinct `artists`, `albums` and `tracks`,
  `first_played` and `last_played`;
- `bucket` and `buckets` (`start` local date, a Monday for weeks, and `plays`), from the first bucket with a play
  to the last, empty ones included. Without `bucket` it is chosen from the local days of the first and the last
  play counted (from the window when there is none): up to 31 days `day`, up to 183 days `week`, up to 5 years
  `month`, else `year`, so All time for plays that lie within one year still gets months or weeks;
- `top_artists` (`artist`, `kind`, `plays`, `tracks`, `last_played`), `top_albums` (`artist`, `album`, `plays`,
  `tracks`, `last_played`) and `top_tracks` (`artist`, `title`, `plays`, `last_played`), most plays first, then
  the most recently played, then by name.

Names are trimmed and grouped case- and accent-insensitively (albums and tracks within their artist), shown under
the spelling with the most plays. A play without an artist, album or title is left out of that list (an album or
track without an artist is listed with artist `""`). An artist's `kind` is the kind of most of their plays in the
window.

## Media page

The web page **Media** (`/media`, in the menu under Explore; the Android app embeds it) shows the summary
above for a period: the plays of the chosen kinds with the change against the period before, the distinct
artists and tracks, the days with a play, the plays over time (by the summary's bucket), and the top
artists, albums and tracks.

Each top list shows 10 at first. **Show more** goes on, to 50, to 100, then 100 at a time up to the top 1,000,
fetching a longer list when the one loaded runs out; beside it the list says how many there are in all
(`Showing 50 of 1,234`). Changing the period or the kinds starts the lists at 10 again.

Its state is in the URL, so a view can be linked and the back button steps through it:

| Parameter    | Meaning                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `period`     | `7d`, `30d`, `90d` (the last N local days including today), `12m` (from the same date a year ago through today) or `all`; `12m` when absent |
| `from`, `to` | A custom range of local dates (`yyyy-MM-dd`), both inclusive; they win over `period`                                                        |
| `kinds`      | Comma-separated kinds to show (`music`, `spoken`, `video`, `unsorted`); `music` when absent, none when empty                                |

The earlier and later arrows step the window by its own length and turn a preset into `from` and `to`; a
later window never runs past today.

The days are those of the time zone in the user's settings (UTC when none is set), the zone the summary counts
its buckets and `days_with_plays` in, whatever zone the browser is in.

An artist's name in the top lists, and the artist line under an album or a track, links to the artist's page.
Under the lists, **Kinds** links to the page that sorts artists by kind and says how many plays in the period
are not sorted.

The links between the media pages carry `period`, `from` and `to` (and `embed` for the Android app), not
`kinds`.

### Artist page

`/media/artist/<name>`, the name URL-encoded (it may hold `/`, `?`, `%` and the like), shows one artist over the
period chosen as on the Media page, counting plays of every kind:

- the name as the plays spell it most, when it was first played, and a **Kind** select: Automatic (naming what
  the plays count as now) or one of the kinds, which sets the artist's kind as `PUT /api/media/artist-kinds`
  does;
- the plays in the period with the change against the period before, the different tracks, the plays of all
  time (unless the period is All time) and when it was last played;
- the plays per year of all time, whatever the period;
- the top tracks and albums of the period, with **Show more** and the count as on the Media page;
- the latest ten plays of all time, each linking to the Timeline at its time.

### Sort artists by kind

`/media/kinds` lists the 100 most played artists of the period, of every kind (with the count of all of them
and a **Show more** that goes on to 500 and to 1,000), each with a kind select like the
artist page's; under it, **Set by you** lists the artists with a kind set that are not in that list. A setting
applies to every play of the artist, old and new. Plays with no kind that cannot be sorted by artist are counted
under the list.

## Querying

- REST: `GET /api/media/plays?start=<iso>&end=<iso>` — plays overlapping the window, sorted by `started_at`.
  Optional: `artist` keeps one artist's plays (matched like the artist kinds; a name that is blank once folded
  matches nothing), `order=asc|desc` (by `started_at`, `asc` when absent) and `limit` (1–500) keeps the first
  plays in that order, so `order=desc&limit=10` gives the newest ten. A newest-first read with a `limit` reads
  back from `end` in spans that double from 30 days, and stops once enough plays have been found, so the newest
  plays of an artist do not read the whole history.
- REST: `GET /api/media/play?id=<id>` — one play by id (an MPRIS play id, else a Last.fm scrobble external id); 404
  when there is none. The id is a query parameter, not a path segment, because Last.fm ids (`<timestamp>-<track>-<artist>`)
  can contain `/` (e.g. `AC/DC`), which nginx decodes before proxying. A play whose id would be longer than 255
  characters is stored under a shortened one: its first 190 characters, `-` and the SHA-256 of the whole id.
- REST: `GET /api/media/plays/top?by=artist|album|track&start=<iso>&end=<iso>&limit=<1-50, default 10>` — the
  plays in the window grouped by artist, album (`artist — album`) or track (`artist — title`): `total_plays`,
  `distinct` (artists, albums or tracks) and `items` (`name`, `plays`), most played first. Plays without the
  grouping key (an MPRIS play with no album, say) count towards `total_plays` only. Optional
  `source=lastfm|mpris` counts only that source's plays: `lastfm` counts every Last.fm scrobble, including the
  ones an MPRIS play would otherwise hide as duplicates, and `mpris` only the logger's plays; without it both
  are counted as in `GET /api/media/plays`. Behind the dashboard's
  [top list card](features/dashboard.md#top-list-card).
- REST: `GET /api/media/summary` — see [Summary](#summary).
- MCP: `query_media_plays` (`start`, `end`, `artist`, `order`, `limit`, `tz`, or `id` and `tz` for one play) and
  `get_media_summary`, which with `view: "top"` (`by`, `start`, `end`, `limit`, `source`, `tz`) gives the most played.
- Web: the Data page's **Media** rows list the same plays, with played time, ratio and player for MPRIS plays.
  Clicking a row opens the play's detail page (`/detail/media/:id`): its fields, the source URL as an external
  link, the activities that overlap it (e.g. the yoga activity a rule enriched), and the places visited meanwhile.
- Web: the [Data sources page](data-sources.md#data-sources-page) lists **Media players (MPRIS)** as a music source,
  active when a play arrived in the last 7 days (any play counts, whatever its kind).

## Rules

Deduction rules have a `media` condition (host, title, artist, player, `min_played_secs`, `min_played_ratio`) and,
in enrich mode, `output_media_field`, which copies the title of the longest matching play into a data field of the
overlapping activity. See [Deduction Rules](features/deduction-rules.md#media-plays).

Setting `session_name` on Garmin yoga activities from True Naked Yoga videos:

```json
{
  "name": "Yoga session name",
  "mode": "enrich",
  "output_activity_type": "yoga",
  "conditions": [
    { "kind": "activity", "activity_type": "yoga" },
    {
      "kind": "media",
      "url_host": ["truenakedyoga.com"],
      "min_played_ratio": 0.8,
      "min_played_secs": 600
    }
  ],
  "output_media_field": { "field": "session_name", "strip_pattern": "\\s*—\\s*True Naked Yoga$" }
}
```

`Yin Yoga for Healthy Hips with Meagan — True Naked Yoga` becomes `session_name = "Yin Yoga for Healthy Hips with
Meagan"`. A 40-second skim of an 1800-second video fails both thresholds and is left alone (but stays in the play
history).

### Ordering and idempotency

The play usually arrives hours before Garmin syncs the activity. Both orders work:

- **Play first:** when the activity syncs, every enabled rule is evaluated over the synced window, which looks back
  at the stored plays.
- **Activity first:** `POST /sync/media` triggers the same evaluation over the plays' span.

Enrichment is idempotent: re-syncs write nothing when the value is unchanged. After editing the rule (say, a new
`strip_pattern`, a JavaScript regular expression of at most 200 characters), re-evaluation overwrites values the rule wrote
itself (`data._enriched_by` is the rule id and `data._enriched_values` records what it wrote), but never a value
set by someone else or edited by hand after the rule wrote it: a hand-edited value no longer matches
`_enriched_values`, so it is kept.

`_enriched_by` records only the last rule that enriched an activity. If another enrich rule touches the same
activity afterwards, the media rule falls back to fill-only for it: it never overwrites a value it cannot tell it
wrote. To refresh such a value, clear the field on the activity and re-evaluate.

## Client

The client is two user units on the desktop: `mpris-media-logger`, a daemon that observes MPRIS and spools finished
plays to `~/.local/state/mpris-media/plays.jsonl`, and `media-to-aurboda`, a timer-driven script that posts the
spool and drops only the lines it shipped. It shares `~/.config/aurboda/config` (`AURBODA_BASE_URL`,
`AURBODA_TOKEN`, optional `DEVICE_NAME`) with the [ActivityWatch](activitywatch.md) pusher. The scripts and systemd
units are in [issue #1155](https://github.com/fiddur/aurboda/issues/1155).

## Admin setup

None.
