# Last.fm

Aurboda stores your music listening history ("scrobbles") and can automatically create tags based on configurable
rules, enabling correlation analysis between music and health metrics.

## Two ways in

1. **[Scrobble straight to Aurboda](#scrobble-straight-to-aurboda)** (recommended): point your scrobbler app at
   Aurboda, instead of or as well as Last.fm. No Last.fm account or API key is needed.
2. **[Pull from Last.fm](#pull-from-lastfm)**: Aurboda fetches your scrobbles from [Last.fm](https://www.last.fm/)
   by username. This needs a Last.fm API key on the server, and since 1 December 2026 Last.fm requires the key's
   owner to have Last.fm Pro for reading a user's scrobbles: on a key without it every pull fails with
   "Pro Required".

Both store a play the same way, so everything below (tag rules, deduction rules, the music lane on the timeline,
charts, media plays) works whichever way it came in.

The history from before either can be [imported from a CSV export](data-import.md#lastfm) (Data sources → Import history →
Last.fm), which stores each play the same way again, so an imported play and a pulled or pushed one are one row.

## Data stored

Each scrobble is stored twice, in the same shape for both ways in:

- a raw record (source `lastfm`, record type `scrobble`): track, artist, album, the MusicBrainz ids when the app
  or Last.fm sends them, and the time it was played. A pushed one also keeps how it arrived (`received_via`:
  `listenbrainz` or `audioscrobbler`) and, when the app says, which app sent it (`client`).
- a `music_scrobble` activity (source `lastfm`) with the artist, album and track.

Both are keyed by the play's time (to the millisecond), track and artist, so a play that arrives twice, by push
and by pull or from two apps, is stored once. A later copy adds to the stored raw record rather than replacing it:
a field it has replaces the stored one, and a field it lacks (an album, a MusicBrainz id, `received_via`, `client`)
keeps the stored value. A play whose key would be longer than 255 characters is stored under
a shortened one: its first 190 characters, `-` and the SHA-256 of the whole key. The limit: Last.fm may correct a name (its spelling of an artist,
say), and a pulled copy with a corrected name has another key, so then both copies are kept.

Scrobbles can be queried directly via API or MCP. The **auto-tagging rules** system creates tags from matching
scrobbles, which appear on the timeline and can be used in correlations.

## Scrobble straight to Aurboda

Aurboda answers the two protocols scrobbler apps let you point at your own server, the way
[Maloja](https://github.com/krateng/maloja), Koito and Libre.fm do. Both authenticate with a named
[API token](mcp-server.md#authentication); revoking the token in **Settings → API tokens** stops the app.
The button below makes a token that can only send scrobbles and read them back (`source:scrobbles`); it is refused
everywhere else. A token with full access works too, and keeps working. To limit one your app already uses, press
**Edit** on it under **Settings → API tokens** and choose **One data source**, Scrobbler apps. The token itself stays the
same, so there is nothing to change in the app.

### Setup

1. Go to **Setup → Data sources → Last.fm** and press **Create a token for scrobbling**. Copy the token: it is
   shown once.
2. In your scrobbler app, add a custom ListenBrainz server or a GNU FM (Libre.fm-style) server with the URL shown
   on that page, for this installation:
   - **ListenBrainz**, with the token as the user token: most apps (Pano Scrobbler, multi-scrobbler, the Jellyfin
     plugin) add `1/` themselves and take the server `https://<your server>/api/listenbrainz/`; given `…/1/` they
     call `…/1/1/…` and fail. Navidrome takes the API URL with the version, `https://<your server>/api/listenbrainz/1/`.
     Web Scrobbler takes the full submit URL, `https://<your server>/api/listenbrainz/1/submit-listens`.
   - **Last.fm / GNU FM**: API root `https://<your server>/api/audioscrobbler/2.0/`, any username, and the token as
     the password.

The ListenBrainz protocol is the simpler one and the one most apps offer; use the GNU FM one for apps that only
speak Last.fm's.

### Apps

| App                                                                                      | How                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Web Scrobbler](https://web-scrobbler.com/) (browser extension)                          | Accounts → ListenBrainz (custom): API URL `…/api/listenbrainz/1/submit-listens`, the token as user token                                                                |
| [Pano Scrobbler](https://github.com/kawaiiDango/pano-scrobbler)                          | Add a custom ListenBrainz account (`…/api/listenbrainz/` and the token), or a GNU FM account (`…/api/audioscrobbler/2.0/`, any username, the token as password)         |
| [Navidrome](https://www.navidrome.org/)                                                  | `ND_LISTENBRAINZ_ENABLED=true` and `ND_LISTENBRAINZ_BASEURL=https://<your server>/api/listenbrainz/1/`, then link ListenBrainz in your Navidrome profile with the token |
| [Jellyfin ListenBrainz plugin](https://github.com/lyarenei/jellyfin-plugin-listenbrainz) | Set the plugin's ListenBrainz API URL to `…/api/listenbrainz/` and the token as the user token                                                                          |
| [multi-scrobbler](https://github.com/FoxxMD/multi-scrobbler)                             | A ListenBrainz client with `url` `…/api/listenbrainz/` and the token                                                                                                    |

Apps with Last.fm built in and no server setting (Spotify's own Last.fm link, Last.fm's official apps) cannot be
pointed elsewhere; for those the pull is the only way in.

### Endpoints

Under `/api` behind the bundled nginx. They answer the apps' own protocols, not Aurboda's `{ success, … }` envelope.

| Endpoint                                       | Authentication                                               | Purpose                                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `POST /listenbrainz/1/submit-listens`          | `Authorization: Token <API token>` (or `Bearer`)             | Submit listens: `single`, `import` (up to 1000) stored; `playing_now` accepted, not stored |
| `GET /listenbrainz/1/validate-token`           | the token in `Authorization` or `?token=`                    | `{ code: 200, message: "Token valid.", valid: true, user_name }` (200 when invalid too)    |
| `GET /listenbrainz/1/user/<user>/listens`      | `Authorization: Token <API token>`; `<user>` the token's own | Stored scrobbles, newest first: `count` (default 25, at most 1000), `max_ts`, `min_ts`     |
| `GET /listenbrainz/1/user/<user>/playing-now`  | as above                                                     | Always nothing playing: now-playing is not stored                                          |
| `GET /listenbrainz/1/user/<user>/listen-count` | as above                                                     | `{ payload: { count } }`: how many scrobbles are stored                                    |
| `POST /audioscrobbler/2.0/`                    | `auth.getMobileSession`: the token as `password`; then `sk`  | Last.fm 2.0 calls, form-encoded; `format=json` for JSON, XML otherwise                     |
| `GET /audioscrobbler/2.0/`                     | as above, in the query                                       | The same over GET                                                                          |

The three `user/<user>` endpoints list the scrobbles Aurboda has stored, however they arrived (pushed or pulled
from Last.fm; media plays are not included), and only the token's own user's: `<user>` is the username
`validate-token` answers, and any other is a `404`. So Pano Scrobbler's history and scrobble count show Aurboda's
data. `listens` takes `max_ts` and `min_ts` in Unix seconds, both exclusive; with `min_ts` alone it answers the
`count` listens right after it, newest first, and every answer carries `oldest_listen_ts` and `latest_listen_ts`
of all the user's listens.

The Last.fm 2.0 endpoint answers three methods:

- `auth.getMobileSession` (`username`, `password`, `api_key`, `api_sig`): the username is ignored; a `password`
  that is an API token gets a session whose key is the token itself. Otherwise error 4.
- `track.scrobble` (`sk`, and `artist[i]`, `track[i]`, `timestamp[i]` in Unix seconds, optional `album[i]`,
  `mbid[i]`, … for i = 0…49, or one un-indexed `artist`, `track`, `timestamp`): stores the plays. One without an
  artist, track or valid timestamp, or more than a day in the future, is answered as ignored and not stored. No
  plays at all, or more than 50, is error 6.
- `track.updateNowPlaying` (`sk`, `artist`, `track`, …): accepted and not stored.

`api_key` and `api_sig` are accepted and not checked: each app signs its requests with its own Last.fm secret,
which no other server can know (GNU FM does the same). A bad `sk` is error 9, an unknown method error 3. A
ListenBrainz error is `{ code, error }`.

An API token that has expired, or that is limited to something other than scrobbles, is refused with a message that
says which: ListenBrainz answers `401` for an expired one and `403` for the other, the Last.fm endpoint `403` with
error 4 (`auth.getMobileSession`) or 9 (`sk`) for both. `validate-token` answers `200` with `valid: false` and the
same text as `message`.

After storing, the plays go through the same [deduction rules](features/deduction-rules.md) and tag rules as
pulled ones. An account whose plan has expired past the grace period stores nothing: ListenBrainz gets a `402`,
Last.fm error 16 with HTTP `402`, and the app keeps the plays to send again.

A proxy that lets only some paths through (see [API endpoints](api-endpoints.md)) matches `/api/audioscrobbler/2.0`
without the trailing slash; allow the slash too if your apps use it.

## Pull from Last.fm

### Admin Setup

The server administrator must configure a Last.fm API key:

1. Register for an API key at [Last.fm API](https://www.last.fm/api/account/create)
2. Go to **Admin Settings > Integrations > Last.fm API Key**
3. Enter the key (saves automatically on blur)

This is a server-wide key shared by all users. Since December 2026 Last.fm only answers `user.getRecentTracks`,
the method the pull uses, for a key whose owner has Last.fm Pro.

### User Setup

1. Go to **Settings > Data Sources > Last.fm**
2. Enter your Last.fm username
3. Set up auto-tagging rules (see below)

## Auto-Tagging Rules

Rules define how scrobbles become tags. Each rule specifies what to match and what tag to create.

### Match Types

| Type           | Description                    | Example                                        |
| -------------- | ------------------------------ | ---------------------------------------------- |
| `track`        | Match by track name            | Track "Breathe" creates tag "meditation-music" |
| `artist`       | Match by artist name           | Artist "Nils Frahm" creates tag "ambient"      |
| `track_artist` | Match by both track and artist | Specific track by specific artist              |

### Match Modes

| Mode       | Description                            |
| ---------- | -------------------------------------- |
| `exact`    | Case-insensitive exact match (default) |
| `contains` | Substring match                        |

### Multiple Artists

Rules can match multiple artists at once using the `artist_names` field. This is useful for grouping several artists under one tag.

### Session Merging

When `merge_gap_seconds` is set, consecutive matching scrobbles within the specified gap are merged into a single span tag (with start and end time) instead of creating individual point tags. This is useful for treating a listening session as a single activity.

For example, with a 10-minute merge gap: if you listen to 5 tracks by the same artist over 20 minutes, they become one tag spanning the full session rather than 5 separate tags.

### Retroactive Tagging

When a new rule is created, it is automatically applied to all existing scrobbles in the database. This means you don't need to re-sync to pick up historical matches.

When a rule is deleted, all auto-generated tags from that rule are also removed.

### Re-Tagging

If rules have been changed and tags are out of sync, you can do a full re-tag to delete all auto-generated Last.fm tags and reapply all rules from scratch:

- **REST:** `POST /api/lastfm/retag`
- **MCP:** `retag_lastfm_scrobbles()`

### Managing Rules

Rules can be managed in **Settings > Last.fm Tag Rules** or via MCP tools:

- `get_lastfm_tag_rules()` -- List all rules
- `add_lastfm_tag_rule(...)` -- Create a rule (also applies retroactively)
- `delete_lastfm_tag_rule(rule_id)` -- Delete a rule (also removes its auto-tags)

## Querying Scrobbles

Raw scrobbles can be queried by time range:

- **REST:** `GET /api/lastfm/scrobbles?start=...&end=...`
- **MCP:** `query_scrobbles(start, end)`

Returns track name, artist, album, and timestamp for each scrobble in the time range.

## MPRIS Plays

When the same track also arrives as an [MPRIS media play](media.md) (e.g. a Navidrome web player in Firefox), the
MPRIS play supersedes the scrobble in media queries (`GET /media/plays`, `query_media_plays`) and in `media`
deduction-rule conditions: a scrobble with the same title and artist within five minutes of an MPRIS play is
dropped there. The scrobble itself stays stored, and `scrobble` conditions and auto-tagging are unaffected.

## Pull sync

### Auto-Sync

Last.fm scrobbles are automatically synced when querying tags or the daily summary, if the last sync was more than 30 minutes ago. This ensures scrobble data stays current without manual intervention.

Every sync path — automatic background sync, the `POST /api/sync/lastfm` REST route, and the `sync_source` MCP tool with `provider: "lastfm"` — triggers evaluation of [deduction rules](features/deduction-rules.md) with `scrobble` conditions over the just-synced window. This means scrobble-based rules (e.g. a "Vocal Training" rule that matches vocal-exercise tracks) are applied automatically, without a separate manual step.

### Manual Sync

- **REST:** `POST /api/sync/lastfm`
- **MCP:** `sync_source(provider: "lastfm")`

Options:

- `full_resync: true` -- Re-fetch historical data (default: last 30 days)
- `start_date: "YYYY-MM-DD"` -- Start date for full resync

### Sync Process

1. Fetch recent scrobbles from Last.fm API (paginated, 200 per page)
2. Store each scrobble as a raw record and as a `music_scrobble` activity
3. Evaluate [deduction rules](features/deduction-rules.md) with `scrobble` conditions over the synced window, creating or enriching activities from matching scrobbles

Currently-playing tracks are skipped (no timestamp yet).

A `401` or `403` from Last.fm with its error code 17 (the profile is private) is recorded as a refused sync and
raises a `sync_auth_failed` notification ([sync alerts](./data-sources.md#sync-alerts)). Every other code, such as
10 or 26 (the key is invalid or suspended) or "Pro Required", is about the server's own API key, an admin matter:
the user is not asked to reconnect, and the sync status shows Last.fm's own message.
